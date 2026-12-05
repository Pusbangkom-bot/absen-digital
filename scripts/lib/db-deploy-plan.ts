/**
 * TD-M8-30 (M8 Final Closure) — Jalur migrasi TERKENDALI (`npm run db:deploy`). Bukan reset.
 *
 * - Status selalu READ-ONLY (sesi `default_transaction_read_only`), tanpa proses anak.
 * - Tidak ada migrasi tertunda → selesai tanpa menulis apa pun.
 * - Ada migrasi tertunda:
 *     · DB sintetis sekali pakai (allowlist eksak) → boleh langsung;
 *     · `absen_dev` / DB UAT → WAJIB berkas persetujuan lengkap yang diverifikasi mesin (DEC-225, docs/operasional/PANDUAN_OPERASIONAL.md §5):
 *       otorisasi PO (nomor DEC), jendela pemeliharaan yang sedang berlangsung (≤ 6 jam), backup `var/backup/*.dump`
 *       ber-SHA-256 cocok & lebih baru dari migrasi terakhir (≤ 24 jam), uji pulih pada DB salinan yang riwayat
 *       migrasinya sama dengan target, rencana pemulihan (berkas dok), server aplikasi target tidak berjalan;
 *     · salinan data aktual & nama lain → selalu ditolak.
 * - Sesudah deploy: identitas & status migrasi diverifikasi ulang (tertunda = 0, riwayat lama tetap).
 * Tidak ada opsi bypass. Semua dependensi I/O dapat diinjeksi untuk pengujian tanpa menyentuh DB aktual.
 */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import {
  APPROVAL_DEPLOY_DATABASES,
  assertIdentity,
  childEnvFor,
  type ConnectionIdentity,
  DbGuardError,
  type DbTarget,
  DISPOSABLE_RESET_DATABASES,
  type EnvMap,
  IDENTITY_SQL,
  parseLocalTarget,
  PROTECTED_DATABASES,
  prismaArgs,
} from "./db-guard";

export const MAX_WINDOW_MS = 6 * 3600_000;
export const MAX_EVIDENCE_AGE_MS = 24 * 3600_000;
/** Port server aplikasi yang memakai DB tersebut (harus berhenti selama jendela pemeliharaan). */
export const APP_PORT_BY_DATABASE: Readonly<Record<string, number>> = Object.freeze({ absen_dev: 3100, absen_m8uat_test: 3101 });

export interface MigrationRow {
  migration_name: string;
  finished_at: Date | null;
  rolled_back_at: Date | null;
}

export interface MigrationState {
  applied: string[];
  failed: string[];
  unknown: string[];
  pending: string[];
  lastFinishedAt: Date | null;
}

export function computeMigrationState(onDisk: readonly string[], rows: readonly MigrationRow[]): MigrationState {
  const disk = [...onDisk].sort();
  const applied = rows.filter((r) => r.finished_at && !r.rolled_back_at).map((r) => r.migration_name).sort();
  const failed = rows.filter((r) => !r.finished_at && !r.rolled_back_at).map((r) => r.migration_name).sort();
  const unknown = applied.filter((n) => !disk.includes(n));
  const pending = disk.filter((n) => !applied.includes(n));
  const times = rows.filter((r) => r.finished_at && !r.rolled_back_at).map((r) => (r.finished_at as Date).getTime());
  return { applied, failed, unknown, pending, lastFinishedAt: times.length ? new Date(Math.max(...times)) : null };
}

export type DeployKind = "DISPOSABLE" | "APPROVAL";

export function classifyDeployTarget(database: string): DeployKind {
  if (DISPOSABLE_RESET_DATABASES.includes(database)) return "DISPOSABLE";
  if (APPROVAL_DEPLOY_DATABASES.includes(database)) return "APPROVAL";
  if (PROTECTED_DATABASES.includes(database)) throw new DbGuardError("TARGET_PROTECTED", `Menolak: "${database}" adalah salinan data aktual/DB sistem; migrasi lewat tooling tidak diizinkan.`);
  throw new DbGuardError("TARGET_NOT_ALLOWLISTED", `Menolak: database "${database}" tidak dikenal untuk migrasi.`);
}

export interface FileInfo {
  exists: boolean;
  mtime: Date | null;
  sha256: string | null;
}

export interface ApprovalContext {
  root: string;
  now: Date;
  database: string;
  pending: readonly string[];
  liveApplied: readonly string[];
  lastFinishedAt: Date | null;
  fileInfo: (absPath: string) => FileInfo;
  /** Riwayat migrasi selesai pada DB uji pulih (read-only, identitas diverifikasi); null bila DB tidak ada. */
  restoreApplied: (database: string) => Promise<string[] | null>;
}

export interface ApprovalSummary {
  poAuthorization: string;
  backupFile: string;
  restoreDatabase: string;
  windowEnd: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const ISO_TZ = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const parseIso = (v: unknown): Date | null => (typeof v === "string" && ISO_TZ.test(v) && !Number.isNaN(Date.parse(v)) ? new Date(v) : null);
const fail = (code: string, msg: string) => new DbGuardError(code, `Menolak deploy: ${msg}`);

/** Jalur relatif repositori yang tetap di dalam `base` (tanpa `..`, tanpa absolut). */
function insideRoot(root: string, base: string, rel: unknown): string | null {
  if (typeof rel !== "string" || rel === "" || path.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel)) return null;
  const abs = path.resolve(root, rel);
  const baseAbs = path.resolve(root, base);
  return abs === baseAbs || abs.startsWith(baseAbs + path.sep) ? abs : null;
}

export async function validateApproval(raw: unknown, ctx: ApprovalContext): Promise<ApprovalSummary> {
  if (!isObj(raw)) throw fail("APPROVAL_INVALID", "berkas persetujuan bukan objek JSON.");
  if (raw.database !== ctx.database) throw fail("APPROVAL_DB_MISMATCH", `persetujuan bukan untuk database "${ctx.database}".`);

  const migs = raw.migrations;
  if (!Array.isArray(migs) || migs.length !== ctx.pending.length || migs.some((m, i) => m !== ctx.pending[i])) {
    throw fail("APPROVAL_MIGRATIONS_MISMATCH", `daftar migrasi pada persetujuan harus sama persis dengan migrasi tertunda (${ctx.pending.length}).`);
  }

  const po = raw.otorisasiPO;
  if (typeof po !== "string" || !/\bDEC-\d{3,}\b/.test(po)) throw fail("APPROVAL_PO_MISSING", "otorisasiPO wajib menyebut nomor keputusan PO (DEC-xxx).");

  const win = raw.jendelaPemeliharaan;
  const start = isObj(win) ? parseIso(win.mulai) : null;
  const end = isObj(win) ? parseIso(win.selesai) : null;
  if (!start || !end || end <= start || end.getTime() - start.getTime() > MAX_WINDOW_MS) {
    throw fail("APPROVAL_WINDOW", "jendelaPemeliharaan {mulai, selesai} wajib ISO-8601 berzona waktu, berurutan, maksimal 6 jam.");
  }
  if (ctx.now < start || ctx.now > end) throw fail("APPROVAL_WINDOW", "di luar jendela pemeliharaan yang disetujui.");

  const backup = raw.cadangan;
  const backupAbs = isObj(backup) ? insideRoot(ctx.root, path.join("var", "backup"), backup.berkas) : null;
  if (!isObj(backup) || !backupAbs || !backupAbs.endsWith(".dump")) throw fail("APPROVAL_BACKUP", "cadangan.berkas wajib berkas .dump di var/backup/.");
  const sha = typeof backup.sha256 === "string" ? backup.sha256.toLowerCase() : "";
  if (!/^[0-9a-f]{64}$/.test(sha)) throw fail("APPROVAL_BACKUP", "cadangan.sha256 wajib 64 heksadesimal.");
  const info = ctx.fileInfo(backupAbs);
  if (!info.exists || !info.mtime) throw fail("APPROVAL_BACKUP", "berkas cadangan tidak ditemukan.");
  if (info.sha256 !== sha) throw fail("APPROVAL_BACKUP", "SHA-256 berkas cadangan tidak cocok.");
  if (info.mtime > ctx.now || ctx.now.getTime() - info.mtime.getTime() > MAX_EVIDENCE_AGE_MS) throw fail("APPROVAL_BACKUP", "cadangan harus dibuat dalam 24 jam terakhir.");
  if (ctx.lastFinishedAt && info.mtime < ctx.lastFinishedAt) throw fail("APPROVAL_BACKUP", "cadangan lebih lama dari migrasi terakhir yang diterapkan.");

  const restore = raw.ujiPulih;
  const restoreDb = isObj(restore) ? restore.database : undefined;
  const verifiedAt = isObj(restore) ? parseIso(restore.diverifikasiPada) : null;
  if (typeof restoreDb !== "string" || !/^[a-z0-9_]{1,63}$/.test(restoreDb) || restoreDb === ctx.database) {
    throw fail("APPROVAL_RESTORE", "ujiPulih.database wajib nama DB salinan yang berbeda dari target.");
  }
  if (!verifiedAt || verifiedAt < info.mtime || verifiedAt > ctx.now) throw fail("APPROVAL_RESTORE", "ujiPulih.diverifikasiPada wajib setelah cadangan dibuat dan tidak di masa depan.");
  const restoredApplied = await ctx.restoreApplied(restoreDb);
  if (!restoredApplied) throw fail("APPROVAL_RESTORE", `DB uji pulih "${restoreDb}" tidak ditemukan.`);
  const live = [...ctx.liveApplied].sort();
  const restored = [...restoredApplied].sort();
  if (live.length !== restored.length || live.some((n, i) => n !== restored[i])) {
    throw fail("APPROVAL_RESTORE", `riwayat migrasi DB uji pulih "${restoreDb}" berbeda dari target (cadangan tidak mewakili kondisi saat ini).`);
  }

  const planAbs = insideRoot(ctx.root, "docs", raw.rencanaPemulihan);
  if (!planAbs || !planAbs.endsWith(".md") || !ctx.fileInfo(planAbs).exists) throw fail("APPROVAL_RECOVERY", "rencanaPemulihan wajib berkas .md di docs/ yang ada.");

  return { poAuthorization: po, backupFile: path.relative(ctx.root, backupAbs), restoreDatabase: restoreDb, windowEnd: end.toISOString() };
}

export interface PlanClient {
  query(sql: string): Promise<{ rows: Record<string, unknown>[] }>;
  end(): Promise<void>;
}

export interface DeployDeps {
  root: string;
  env: EnvMap;
  now: () => Date;
  clusterId: () => string;
  connect: (target: DbTarget) => Promise<PlanClient>;
  migrationDirs: (root: string) => string[];
  fileInfo: (absPath: string) => FileInfo;
  readApproval: (absPath: string) => unknown;
  portInUse: (port: number) => Promise<boolean>;
  runPrisma: (args: readonly string[], env: Readonly<Record<string, string>>, cwd: string) => void;
  log: (line: string) => void;
}

const MIGRATIONS_SQL =
  "select migration_name, finished_at, rolled_back_at from public._prisma_migrations order by migration_name";

/** Buka koneksi READ-ONLY terverifikasi, baca riwayat migrasi, tutup. */
async function readState(deps: DeployDeps, target: DbTarget, clusterId: string): Promise<MigrationRow[]> {
  const c = await deps.connect(target);
  try {
    await c.query("SET default_transaction_read_only = on");
    assertIdentity((await c.query(IDENTITY_SQL)).rows[0] as ConnectionIdentity | undefined, target, clusterId);
    const has = (await c.query("select to_regclass('public._prisma_migrations') is not null as ok")).rows[0]?.ok === true;
    return has ? ((await c.query(MIGRATIONS_SQL)).rows as unknown as MigrationRow[]) : [];
  } finally {
    await c.end();
  }
}

/** Target lain di cluster & kredensial yang sama (hanya untuk membaca DB uji pulih). */
function sibling(target: DbTarget, database: string): DbTarget {
  const u = new URL(target.url);
  u.pathname = `/${database}`;
  return parseLocalTarget(u.toString(), `ujiPulih.database`);
}

export interface DeployArgs {
  statusOnly: boolean;
  approvalPath: string | null;
}

export function parseDeployArgs(argv: readonly string[]): DeployArgs {
  if (argv.length === 0) return { statusOnly: false, approvalPath: null };
  if (argv.length === 1 && argv[0] === "--status") return { statusOnly: true, approvalPath: null };
  if (argv.length === 2 && argv[0] === "--persetujuan" && argv[1] && !argv[1].startsWith("-")) return { statusOnly: false, approvalPath: argv[1] };
  throw new DbGuardError("ARG_INVALID", "Menolak: argumen tidak sah. Gunakan tanpa argumen, `--status`, atau `--persetujuan <berkas.json>`.");
}

/** Mengembalikan kode keluar 0 bila berhasil; galat dilempar sebagai DbGuardError. */
export async function runDeploy(argv: readonly string[], deps: DeployDeps): Promise<0> {
  const args = parseDeployArgs(argv);
  const target = parseLocalTarget(deps.env.DATABASE_URL, "DATABASE_URL");
  const clusterId = deps.clusterId();
  const before = computeMigrationState(deps.migrationDirs(deps.root), await readState(deps, target, clusterId));
  deps.log(`Target: ${target.database} (127.0.0.1:${target.port}, schema ${target.schema}) — identitas koneksi terverifikasi.`);
  deps.log(`Migrasi: ${before.applied.length} diterapkan, ${before.pending.length} tertunda, ${before.failed.length} gagal, ${before.unknown.length} tidak dikenal.`);
  if (before.failed.length) throw new DbGuardError("MIGRATION_FAILED_STATE", `Menolak: terdapat migrasi gagal tercatat (${before.failed.join(", ")}). Tangani manual sesuai runbook; tidak ada perbaikan otomatis.`);
  if (before.unknown.length) throw new DbGuardError("MIGRATION_UNKNOWN", `Menolak: database memuat migrasi yang tidak ada di repositori (${before.unknown.join(", ")}) — versi kode lebih lama dari skema.`);
  for (const p of before.pending) deps.log(`  tertunda: ${p}`);
  if (args.statusOnly || before.pending.length === 0) {
    deps.log(before.pending.length === 0 ? "Tidak ada migrasi tertunda — tidak ada perubahan." : "Mode status (hanya baca) — tidak ada perubahan.");
    return 0;
  }

  const kind = classifyDeployTarget(target.database);
  if (kind === "APPROVAL") {
    if (!args.approvalPath) throw new DbGuardError("APPROVAL_REQUIRED", `Menolak deploy ke "${target.database}": wajib --persetujuan <berkas.json> (docs/operasional/PANDUAN_OPERASIONAL.md §5, DEC-225).`);
    const port = APP_PORT_BY_DATABASE[target.database];
    if (port && (await deps.portInUse(port))) throw new DbGuardError("SERVER_RUNNING", `Menolak deploy: server aplikasi pada port ${port} masih berjalan. Hentikan terkoordinasi sesuai runbook.`);
    const approvalAbs = path.resolve(deps.root, args.approvalPath);
    let raw: unknown;
    try {
      raw = deps.readApproval(approvalAbs);
    } catch {
      throw new DbGuardError("APPROVAL_INVALID", "Menolak deploy: berkas persetujuan tidak dapat dibaca sebagai JSON.");
    }
    const summary = await validateApproval(raw, {
      root: deps.root,
      now: deps.now(),
      database: target.database,
      pending: before.pending,
      liveApplied: before.applied,
      lastFinishedAt: before.lastFinishedAt,
      fileInfo: deps.fileInfo,
      restoreApplied: async (db) => {
        const t = sibling(target, db);
        try {
          const rows = await readState(deps, t, clusterId);
          return computeMigrationState(deps.migrationDirs(deps.root), rows).applied;
        } catch (e) {
          if (e instanceof DbGuardError) throw e;
          return null;
        }
      },
    });
    deps.log(`Persetujuan terverifikasi: ${summary.poAuthorization}; cadangan ${summary.backupFile}; uji pulih ${summary.restoreDatabase}; jendela s.d. ${summary.windowEnd}.`);
  }

  deps.runPrisma(prismaArgs(deps.root, "deploy"), childEnvFor(target, deps.env), deps.root);

  const after = computeMigrationState(deps.migrationDirs(deps.root), await readState(deps, target, clusterId));
  const lost = before.applied.filter((n) => !after.applied.includes(n));
  if (after.pending.length || after.failed.length || lost.length) {
    throw new DbGuardError("POSTCHECK_FAILED", `Verifikasi pascadeploy GAGAL pada "${target.database}" (tertunda ${after.pending.length}, gagal ${after.failed.length}). Jalankan rencana pemulihan; jangan mengulang otomatis.`);
  }
  deps.log(`✔ Deploy selesai: ${after.applied.length} migrasi diterapkan pada "${target.database}". Lanjutkan verifikasi preflight & smoke sesuai runbook.`);
  return 0;
}

/** Dependensi nyata (dipakai CLI). */
export function realDeployDeps(root: string, connect: DeployDeps["connect"], runPrisma: DeployDeps["runPrisma"], clusterId: () => string): DeployDeps {
  return {
    root,
    env: process.env,
    now: () => new Date(),
    clusterId,
    connect,
    migrationDirs: (r) =>
      readdirSync(path.join(r, "prisma", "migrations"), { withFileTypes: true })
        .filter((d) => d.isDirectory() && existsSync(path.join(r, "prisma", "migrations", d.name, "migration.sql")))
        .map((d) => d.name),
    fileInfo: (p) => {
      try {
        const st = statSync(p);
        if (!st.isFile()) return { exists: false, mtime: null, sha256: null };
        return { exists: true, mtime: st.mtime, sha256: createHash("sha256").update(readFileSync(p)).digest("hex") };
      } catch {
        return { exists: false, mtime: null, sha256: null };
      }
    },
    readApproval: (p) => JSON.parse(readFileSync(p, "utf8")) as unknown,
    portInUse: (port) =>
      new Promise((resolve) => {
        const s = net.connect(port, "127.0.0.1");
        s.once("connect", () => {
          s.destroy();
          resolve(true);
        });
        s.once("error", () => resolve(false));
      }),
    runPrisma,
    log: (line) => console.warn(line),
  };
}
