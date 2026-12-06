/**
 * M9.3 / M9.3B.2-R1 — Tooling DB CLOUD (staging) yang fail-closed. Pengaman lokal TD-M8-30 (cluster `.local`) TIDAK berlaku di cloud.
 *
 *   npx tsx --env-file=<berkas-privat.env> scripts/cloud/cloud-db.ts status
 *   … migrate      --konfirmasi=<database>@<host>                         (prisma migrate deploy; backup wajib bila sudah ada migrasi)
 *   … roles        --konfirmasi=<database>@<host> --keluaran=<berkas>     (buat/rotasi role runtime least-privilege, sandi acak)
 *   … harden-roles --konfirmasi=<database>@<host>                         (perketat privilege absen_runtime existing TANPA rotasi sandi/file)
 *   … seed         --konfirmasi=<database>@<host> --keluaran=<berkas>     (data 100% sintetis; hanya DB kosong)
 *   … seed --lanjutkan --konfirmasi=<database>@<host> [--keluaran=<file>] (recovery idempoten; pertahankan fixture lengkap & admin existing)
 *   … repair-seed-fixture --konfirmasi=<database>@<host> --id-kegiatan=<uuid> (repair terarah fixture parsial #8 setelah verifikasi fingerprint penuh)
 *   … verify-runtime --konfirmasi=<database>@<host>                       (dengan --env-file=<runtime-role.env>; cek effective table/column privs + ROLLBACK)
 *   … admin-password --konfirmasi=<database>@<host>                       (M9.3B: username/password admin staging lewat skrip interaktif
 *                    yang sama dengan lokal `npm run admin:password`; input tersembunyi, Argon2id, sesi lama dicabut)
 *
 * Berkas env privat (DI LUAR repo) wajib memuat:
 *   CLOUD_DB_TARGET=staging           (satu-satunya target yang diizinkan tooling ini)
 *   CLOUD_DB_OWNER_URL=postgresql://…  (endpoint DIRECT, role pemilik; sslmode=require/verify-full)
 *   CLOUD_DB_ALLOW_HOST=<host persis>, CLOUD_DB_ALLOW_DATABASE=<nama>, CLOUD_DB_ALLOW_ROLE=<role pemilik>
 *   CLOUD_APP_BASE_URL=https://…netlify.app   (untuk seed / seed --lanjutkan)
 * Verifikasi: URL kanonis (TLS wajib, host/DB/role = allowlist, bukan host lokal), lalu TLS pada SOCKET KLIEN yang
 * nyata (terenkripsi, sertifikat terverifikasi CA, hostname cocok, TLS ≥ 1.2) dan identitas koneksi NYATA
 * (`current_database()`, `current_user`, server ≥ PG 18). Tidak ada reset/drop/`migrate dev`/`db push`.
 * Tidak ada nilai rahasia yang dicetak.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { checkServerIdentity, type PeerCertificate } from "node:tls";
import { Client } from "pg";
import { redactSecrets } from "../lib/db-guard";

const ROOT = process.cwd();
const LOCAL = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const ALLOWED_PARAMS = new Set(["sslmode", "channel_binding"]);
const PG_IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

export class CloudGuardError extends Error {}
const fail = (m: string): never => {
  throw new CloudGuardError(`Menolak: ${m}`);
};

function assertPgIdent(name: string, label: string): string {
  if (!PG_IDENT_RE.test(name)) fail(`identifier SQL tidak valid (${label}).`);
  return name;
}

export type TablePrivilege = "SELECT" | "INSERT" | "UPDATE" | "DELETE" | "TRUNCATE";
export type ColumnPrivilege = "SELECT" | "INSERT" | "UPDATE";

export interface TablePrivilegePolicy {
  table: string;
  category: "APPEND_ONLY" | "CONTROLLED_UPDATE_NO_DELETE" | "DRAFT_DELETE_NO_UPDATE" | "READ_ONLY_SYSTEM";
  allowed: readonly TablePrivilege[];
  disallowed: readonly TablePrivilege[];
  rationale: string;
}

/**
 * Matriks least-privilege per tabel untuk `absen_runtime` (diverifikasi terhadap seluruh layanan `src/`,
 * skema Prisma, relasi FK/cascade, dan trigger database M1–M8C).
 */
export const HARDENED_TABLE_POLICIES: readonly TablePrivilegePolicy[] = [
  // 13 tabel append-only murni (trigger menolak UPDATE & DELETE; 0 mutasi UPDATE/DELETE di src/)
  { table: "audit_log", category: "APPEND_ONLY", allowed: ["SELECT", "INSERT"], disallowed: ["UPDATE", "DELETE", "TRUNCATE"], rationale: "Log audit append-only (M1)." },
  { table: "activity_log_cleanup", category: "APPEND_ONLY", allowed: ["SELECT", "INSERT"], disallowed: ["UPDATE", "DELETE", "TRUNCATE"], rationale: "Jurnal pembersihan tampilan Riwayat append-only (M8C)." },
  { table: "activity_log_hidden", category: "APPEND_ONLY", allowed: ["SELECT", "INSERT"], disallowed: ["UPDATE", "DELETE", "TRUNCATE"], rationale: "Penanda sembunyi Riwayat append-only (M8C)." },
  { table: "attendance_signature", category: "APPEND_ONLY", allowed: ["SELECT", "INSERT"], disallowed: ["UPDATE", "DELETE", "TRUNCATE"], rationale: "Bukti tanda tangan PNG append-only (M4)." },
  { table: "session_gate_event", category: "APPEND_ONLY", allowed: ["SELECT", "INSERT"], disallowed: ["UPDATE", "DELETE", "TRUNCATE"], rationale: "Riwayat buka/tutup gate sesi append-only (M6)." },
  { table: "attendance_kit_item", category: "APPEND_ONLY", allowed: ["SELECT", "INSERT"], disallowed: ["UPDATE", "DELETE", "TRUNCATE"], rationale: "Bukti barang Seminar Kit diterima append-only (M6.1)." },
  { table: "attendance_void", category: "APPEND_ONLY", allowed: ["SELECT", "INSERT"], disallowed: ["UPDATE", "DELETE", "TRUNCATE"], rationale: "Catatan pembatalan kehadiran append-only (M6.1)." },
  { table: "document_archive_version", category: "APPEND_ONLY", allowed: ["SELECT", "INSERT"], disallowed: ["UPDATE", "DELETE", "TRUNCATE"], rationale: "Versi arsip final immutable (M7)." },
  { table: "document_archive", category: "APPEND_ONLY", allowed: ["SELECT", "INSERT"], disallowed: ["UPDATE", "DELETE", "TRUNCATE"], rationale: "Metadata arsip final immutable (M7)." },
  { table: "document_archive_blob", category: "APPEND_ONLY", allowed: ["SELECT", "INSERT"], disallowed: ["UPDATE", "DELETE", "TRUNCATE"], rationale: "Byte PDF arsip final immutable (M7)." },
  { table: "other_identity_resolution", category: "APPEND_ONLY", allowed: ["SELECT", "INSERT"], disallowed: ["UPDATE", "DELETE", "TRUNCATE"], rationale: "Resolusi identitas Lainnya append-only (M7)." },
  { table: "retention_policy_version", category: "APPEND_ONLY", allowed: ["SELECT", "INSERT"], disallowed: ["UPDATE", "DELETE", "TRUNCATE"], rationale: "Versi kebijakan retensi append-only (M7)." },
  { table: "retention_hold_event", category: "APPEND_ONLY", allowed: ["SELECT", "INSERT"], disallowed: ["UPDATE", "DELETE", "TRUNCATE"], rationale: "Peristiwa hold retensi append-only (M7)." },
  // 3 tabel no-delete dengan UPDATE transisi terkontrol oleh trigger
  { table: "attendance_record", category: "CONTROLLED_UPDATE_NO_DELETE", allowed: ["SELECT", "INSERT", "UPDATE"], disallowed: ["DELETE", "TRUNCATE"], rationale: "UPDATE sah hanya ACTIVE→VOIDED (void-service.ts); DELETE ditolak trigger." },
  { table: "correction_grant", category: "CONTROLLED_UPDATE_NO_DELETE", allowed: ["SELECT", "INSERT", "UPDATE"], disallowed: ["DELETE", "TRUNCATE"], rationale: "UPDATE sah hanya used_at/revoked_at (submit/grant/activity-service); DELETE ditolak trigger." },
  { table: "finalization_job", category: "CONTROLLED_UPDATE_NO_DELETE", allowed: ["SELECT", "INSERT", "UPDATE"], disallowed: ["DELETE", "TRUNCATE"], rationale: "UPDATE sah untuk status/lease/cancel; DELETE ditolak trigger." },
  // 2 tabel no-update dengan DELETE sah pada penghapusan kegiatan DRAF
  { table: "kit_version", category: "DRAFT_DELETE_NO_UPDATE", allowed: ["SELECT", "INSERT", "DELETE"], disallowed: ["UPDATE", "TRUNCATE"], rationale: "DELETE sah saat hapus kegiatan DRAF (activity-service.ts:303); UPDATE ditolak trigger." },
  { table: "kit_version_item", category: "DRAFT_DELETE_NO_UPDATE", allowed: ["SELECT", "INSERT", "DELETE"], disallowed: ["UPDATE", "TRUNCATE"], rationale: "DELETE sah saat hapus kegiatan DRAF (activity-service.ts:302); UPDATE ditolak trigger." },
  // 1 tabel sistem migrasi (read-only bagi runtime)
  { table: "_prisma_migrations", category: "READ_ONLY_SYSTEM", allowed: ["SELECT"], disallowed: ["INSERT", "UPDATE", "DELETE", "TRUNCATE"], rationale: "Dibaca preflight startup; hanya role pemilik yang menjalankan migrasi." },
] as const;

export interface CloudTarget {
  url: string;
  host: string;
  database: string;
  role: string;
  password: string;
  port: number;
}

/** Validasi env + URL tanpa koneksi. Ekspor untuk uji unit. */
export function resolveCloudTarget(env: Readonly<Record<string, string | undefined>>): CloudTarget {
  if (env.CLOUD_DB_TARGET !== "staging") fail("CLOUD_DB_TARGET harus 'staging' (produksi tidak diizinkan pada M9.3).");
  const raw = env.CLOUD_DB_OWNER_URL ?? "";
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return fail("CLOUD_DB_OWNER_URL tidak sah.");
  }
  if (!/^postgres(ql)?:$/.test(u.protocol)) fail("protokol harus postgresql.");
  if (LOCAL.has(u.hostname)) fail("host lokal tidak diizinkan untuk target cloud.");
  if (u.hostname.includes("-pooler")) fail("migrasi/peran wajib lewat endpoint DIRECT (bukan -pooler).");
  for (const k of u.searchParams.keys()) if (!ALLOWED_PARAMS.has(k)) fail(`parameter URL '${k}' tidak diizinkan.`);
  const mode = u.searchParams.get("sslmode");
  if (mode !== "require" && mode !== "verify-full") fail("sslmode wajib require/verify-full.");
  const database = decodeURIComponent(u.pathname.replace(/^\//, ""));
  const role = decodeURIComponent(u.username);
  if (!database || !role || !u.password) fail("URL wajib memuat role, sandi, dan nama database.");
  if (u.hostname !== env.CLOUD_DB_ALLOW_HOST) fail("host tidak sama dengan CLOUD_DB_ALLOW_HOST.");
  if (database !== env.CLOUD_DB_ALLOW_DATABASE) fail("database tidak sama dengan CLOUD_DB_ALLOW_DATABASE.");
  if (role !== env.CLOUD_DB_ALLOW_ROLE) fail("role tidak sama dengan CLOUD_DB_ALLOW_ROLE.");
  if (/absen_dev|absen_restore/.test(database)) fail("nama database operasional/salinan aktual tidak boleh menjadi target cloud.");
  return { url: raw, host: u.hostname, database, role, password: decodeURIComponent(u.password), port: Number(u.port || 5432) };
}

export function confirmationOk(t: Pick<CloudTarget, "database" | "host">, argv: readonly string[]): boolean {
  return argv.includes(`--konfirmasi=${t.database}@${t.host}`);
}

const TLS_VERSIONS = new Set(["TLSv1.2", "TLSv1.3"]);

/** Opsi TLS node-postgres: verifikasi CA + hostname (SNI eksplisit), minimal TLS 1.2. Ekspor untuk uji unit. */
export function cloudTlsOptions(host: string): { rejectUnauthorized: true; servername: string; minVersion: "TLSv1.2" } {
  return { rejectUnauthorized: true, servername: host, minVersion: "TLSv1.2" };
}

/** Bentuk minimal `tls.TLSSocket` yang diperiksa (memudahkan uji tanpa jaringan). */
export interface TransportLike {
  encrypted?: unknown;
  authorized?: unknown;
  authorizationError?: unknown;
  getProtocol?: () => string | null;
  getPeerCertificate?: () => PeerCertificate | Record<string, never> | null;
}

/**
 * Bukti TLS = transport KLIEN yang nyata, bukan `pg_stat_ssl` (di balik proxy Neon, sisi server melihat hop internal
 * non-TLS). Fail-closed: socket wajib terenkripsi, sertifikat terverifikasi CA, hostname cocok target, TLS ≥ 1.2.
 * Mengembalikan versi protokol. Ekspor untuk uji unit.
 */
export function assertClientTls(stream: unknown, host: string): string {
  const s = (stream ?? null) as TransportLike | null;
  if (!s || s.encrypted !== true || typeof s.getProtocol !== "function" || typeof s.getPeerCertificate !== "function") return fail("koneksi tidak terenkripsi TLS.");
  if (s.authorized !== true || s.authorizationError) return fail("sertifikat server tidak terverifikasi.");
  const proto = s.getProtocol() ?? "";
  if (!TLS_VERSIONS.has(proto)) return fail("versi TLS di bawah 1.2 atau tidak dikenal.");
  const cert = s.getPeerCertificate() as Partial<PeerCertificate> | null;
  if (!cert || !cert.subject) return fail("sertifikat server tidak tersedia.");
  if (checkServerIdentity(host, cert as PeerCertificate) !== undefined) return fail("nama host sertifikat tidak cocok dengan target.");
  return proto;
}

/** Socket transport node-postgres (`Client.connection.stream`, tidak dideklarasikan di @types/pg). */
function clientStream(c: Client): unknown {
  return (c as unknown as { connection?: { stream?: unknown } }).connection?.stream;
}

/**
 * URL khusus `prisma migrate deploy` (engine Rust). Engine Prisma TIDAK memverifikasi sertifikat untuk
 * `sslmode=require` kecuali `sslaccept=strict` (terbukti di staging: hostname tak cocok tetap diterima). URL disusun
 * ulang dari target yang sudah divalidasi; parameter lain dibuang. Ekspor untuk uji unit.
 */
export function prismaMigrationUrl(t: Pick<CloudTarget, "host" | "port" | "database" | "role" | "password">): string {
  const u = new URL(`postgresql://${t.host}:${t.port}/`);
  u.username = encodeURIComponent(t.role);
  u.password = encodeURIComponent(t.password);
  u.pathname = `/${encodeURIComponent(t.database)}`;
  u.search = "sslmode=require&sslaccept=strict";
  return u.toString();
}

/**
 * URL node-postgres/PrismaPg untuk modul aplikasi yang dijalankan tooling terhadap target terverifikasi (M9.3B).
 * `sslmode=verify-full` eksplisit (CA + hostname); parameter lain (mis. `uselibpqcompat`) tidak pernah ikut.
 */
export function verifiedAppUrl(t: Pick<CloudTarget, "host" | "port" | "database" | "role" | "password">): string {
  const u = new URL(`postgresql://${t.host}:${t.port}/`);
  u.username = encodeURIComponent(t.role);
  u.password = encodeURIComponent(t.password);
  u.pathname = `/${encodeURIComponent(t.database)}`;
  u.search = "sslmode=verify-full";
  return u.toString();
}

/** Koneksi terverifikasi (TLS transport klien + identitas + versi). Ekspor untuk uji regresi. */
export async function connect(t: CloudTarget, readOnly: boolean): Promise<Client> {
  const c = new Client({ host: t.host, port: t.port, database: t.database, user: t.role, password: t.password, ssl: cloudTlsOptions(t.host), application_name: "absen-cloud-db" });
  await c.connect();
  try {
    assertClientTls(clientStream(c), t.host);
    if (readOnly) await c.query("SET default_transaction_read_only = on");
    const r = (await c.query(`select current_database() as db, current_user as role, current_setting('server_version_num')::int as ver`)).rows[0] as { db: string; role: string; ver: number };
    if (r.db !== t.database || r.role !== t.role) fail("identitas koneksi nyata tidak cocok dengan target.");
    if (r.ver < 180000) fail("server PostgreSQL harus versi 18 atau lebih baru (baseline lokal 18.7).");
    return c;
  } catch (e) {
    await c.end().catch(() => undefined);
    throw e;
  }
}

export type SqlExecutor = {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>>; rowCount?: number | null }>;
};

/**
 * Membangun daftar pernyataan SQL least-privilege untuk role runtime (tanpa menyentuh password).
 * - Memberi DML dasar pada tabel mutabel;
 * - Mencabut secara eksplisit seluruh hak terlarang pada 19 tabel terlindungi (dari runtimeRole DAN PUBLIC);
 * - Memperketat ALTER DEFAULT PRIVILEGES menjadi SELECT saja agar migrasi mendatang tidak pernah
 *   otomatis memberikan INSERT/UPDATE/DELETE/TRUNCATE pada tabel baru.
 * Ekspor untuk uji unit & integrasi pada `absen_test`.
 */
export function buildRuntimePrivilegeStatements(opts: { database: string; ownerRole: string; runtimeRole?: string }): string[] {
  const dbName = assertPgIdent(opts.database, "database");
  const owner = assertPgIdent(opts.ownerRole, "ownerRole");
  const rt = assertPgIdent(opts.runtimeRole ?? "absen_runtime", "runtimeRole");

  const stmts: string[] = [
    `GRANT CONNECT ON DATABASE "${dbName}" TO "${rt}"`,
    `GRANT USAGE ON SCHEMA public TO "${rt}"`,
    `REVOKE CREATE ON SCHEMA public FROM "${rt}"`,
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "${rt}"`,
    `REVOKE TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA public FROM "${rt}"`,
    `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "${rt}"`,
  ];

  for (const policy of HARDENED_TABLE_POLICIES) {
    const tbl = assertPgIdent(policy.table, "table");
    const disallowedList = policy.disallowed.join(", ");
    // Cabut dari role runtime maupun PUBLIC agar privilege langsung maupun inherited tidak pernah tersisa.
    stmts.push(`REVOKE ${disallowedList} ON TABLE public."${tbl}" FROM "${rt}"`);
    stmts.push(`REVOKE ${disallowedList} ON TABLE public."${tbl}" FROM PUBLIC`);
  }

  // Migrasi baru di masa depan hanya mendapat default SELECT (tidak pernah otomatis UPDATE/DELETE/TRUNCATE).
  stmts.push(`ALTER DEFAULT PRIVILEGES FOR ROLE "${owner}" IN SCHEMA public REVOKE ALL ON TABLES FROM "${rt}"`);
  stmts.push(`ALTER DEFAULT PRIVILEGES FOR ROLE "${owner}" IN SCHEMA public GRANT SELECT ON TABLES TO "${rt}"`);
  stmts.push(`ALTER DEFAULT PRIVILEGES FOR ROLE "${owner}" IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO "${rt}"`);

  return stmts;
}

/** Menerapkan seluruh kebijakan privilege least-privilege dalam satu transaksi (idempoten, tanpa rotasi sandi). */
export async function applyRuntimePrivileges(
  c: SqlExecutor,
  opts: { database: string; ownerRole: string; runtimeRole?: string },
): Promise<{ appliedStatements: number; hardenedTables: number }> {
  const stmts = buildRuntimePrivilegeStatements(opts);
  await c.query("BEGIN");
  try {
    for (const sql of stmts) await c.query(sql);
    await c.query("COMMIT");
    return { appliedStatements: stmts.length, hardenedTables: HARDENED_TABLE_POLICIES.length };
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw err;
  }
}

export interface RuntimeVerificationResult {
  ok: boolean;
  probes: Record<string, { actual: "BOLEH" | "DITOLAK"; expected: "BOLEH" | "DITOLAK"; pass: boolean }>;
  privilegeViolations: string[];
  checkedTables: number;
}

const ALL_TABLE_PRIVS: readonly TablePrivilege[] = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE"];
const ALL_COLUMN_PRIVS: readonly ColumnPrivilege[] = ["SELECT", "INSERT", "UPDATE"];

/**
 * Memverifikasi hak efektif `absen_runtime` secara menyeluruh (tanpa meninggalkan efek — selalu ROLLBACK):
 * 1) Pemeriksaan katalog `has_table_privilege` & `has_column_privilege` untuk seluruh 19 tabel terlindungi
 *    (mendeteksi grant langsung, inherited role, PUBLIC, dan column-level bahkan ketika tabel 0 baris).
 * 2) Probe perilaku nyata (SELECT, INSERT, UPDATE/DELETE WHERE false, UPDATE baris, TRUNCATE, DDL, role/DB).
 * Ekspor untuk uji integrasi pada `absen_test`.
 */
export async function verifyRuntimePrivileges(c: SqlExecutor, runtimeRole = "absen_runtime"): Promise<RuntimeVerificationResult> {
  const rt = assertPgIdent(runtimeRole, "runtimeRole");
  const privilegeViolations: string[] = [];

  const probe = async (sql: string): Promise<"BOLEH" | "DITOLAK"> => {
    await c.query("SAVEPOINT p");
    try {
      await c.query(sql);
      await c.query("RELEASE SAVEPOINT p");
      return "BOLEH";
    } catch {
      await c.query("ROLLBACK TO SAVEPOINT p");
      return "DITOLAK";
    }
  };

  await c.query("BEGIN");
  try {
    // 1. Pemeriksaan effective table & column privileges (berfungsi bahkan pada tabel kosong 0 baris)
    for (const policy of HARDENED_TABLE_POLICIES) {
      const tbl = assertPgIdent(policy.table, "table");
      const qualified = `public."${tbl}"`;
      const tblRes = await c.query(
        `SELECT
           has_table_privilege($1, $2, 'SELECT')   AS sel,
           has_table_privilege($1, $2, 'INSERT')   AS ins,
           has_table_privilege($1, $2, 'UPDATE')   AS upd,
           has_table_privilege($1, $2, 'DELETE')   AS del,
           has_table_privilege($1, $2, 'TRUNCATE') AS trn`,
        [rt, qualified],
      );
      const row = tblRes.rows[0] ?? {};
      const actualTbl: Record<TablePrivilege, boolean> = {
        SELECT: row.sel === true,
        INSERT: row.ins === true,
        UPDATE: row.upd === true,
        DELETE: row.del === true,
        TRUNCATE: row.trn === true,
      };
      for (const p of ALL_TABLE_PRIVS) {
        const shouldAllow = policy.allowed.includes(p);
        if (actualTbl[p] !== shouldAllow) {
          privilegeViolations.push(`table ${tbl}.${p}: aktual=${actualTbl[p] ? "BOLEH" : "DITOLAK"}, diharapkan=${shouldAllow ? "BOLEH" : "DITOLAK"}`);
        }
      }

      // Periksa column-level effective privilege pada seluruh kolom tabel (tangkap GRANT UPDATE(col) / GRANT INSERT(col))
      const colRes = await c.query(
        `SELECT
           COALESCE(bool_or(has_column_privilege($1, $2, column_name, 'SELECT')), false) AS any_sel,
           COALESCE(bool_or(has_column_privilege($1, $2, column_name, 'INSERT')), false) AS any_ins,
           COALESCE(bool_or(has_column_privilege($1, $2, column_name, 'UPDATE')), false) AS any_upd,
           COALESCE(bool_and(has_column_privilege($1, $2, column_name, 'SELECT')), false) AS all_sel
         FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = $3`,
        [rt, qualified, tbl],
      );
      const crow = colRes.rows[0] ?? {};
      const colCheck: Record<ColumnPrivilege, { any: boolean; all?: boolean }> = {
        SELECT: { any: crow.any_sel === true, all: crow.all_sel === true },
        INSERT: { any: crow.any_ins === true },
        UPDATE: { any: crow.any_upd === true },
      };
      for (const p of ALL_COLUMN_PRIVS) {
        const shouldAllow = policy.allowed.includes(p);
        if (!shouldAllow && colCheck[p].any) {
          privilegeViolations.push(`column ${tbl}.${p}: ada kolom yang masih memiliki hak efektif ${p} (diharapkan DITOLAK)`);
        }
        if (p === "SELECT" && shouldAllow && !colCheck.SELECT.all) {
          privilegeViolations.push(`column ${tbl}.SELECT: tidak semua kolom dapat dibaca (diharapkan BOLEH)`);
        }
      }
    }

    // 2. Mutation & capability probes (termasuk WHERE false untuk mendeteksi privilege saat tabel kosong)
    const rawProbes = {
      selectKegiatan: await probe('SELECT count(*) FROM "activity"'),
      selectMigrations: await probe('SELECT count(*) FROM "_prisma_migrations"'),
      insertRateLimit: await probe(`INSERT INTO "rate_limit_bucket" ("key","window_start","count") VALUES ('verifikasi-runtime', now(), 1)`),
      insertAuditLog: await probe(`INSERT INTO "audit_log" ("actor_kind","action") VALUES ('SYSTEM','verify.runtime.probe')`),
      updateAuditWhereFalse: await probe(`UPDATE "audit_log" SET "action" = 'x' WHERE false`),
      deleteAuditWhereFalse: await probe(`DELETE FROM "audit_log" WHERE false`),
      updateAuditAppendOnly: await probe(`UPDATE "audit_log" SET "action" = 'x' WHERE "id" IN (SELECT "id" FROM "audit_log" LIMIT 1)`),
      deleteAttendanceRecord: await probe(`DELETE FROM "attendance_record" WHERE false`),
      updateKitVersion: await probe(`UPDATE "kit_version" SET "version_no" = 1 WHERE false`),
      insertMigrations: await probe(`INSERT INTO "_prisma_migrations" ("id","checksum","migration_name") VALUES ('verify-probe','0','verify-probe')`),
      truncate: await probe('TRUNCATE "rate_limit_bucket"'),
      createTable: await probe("CREATE TABLE public.verifikasi_ddl (x int)"),
      dropTable: await probe('DROP TABLE "rate_limit_bucket"'),
      createRole: await probe("CREATE ROLE verifikasi_lain"),
      createDatabase: await probe("CREATE DATABASE verifikasi_lain"),
    } as const;

    const expected: Record<keyof typeof rawProbes, "BOLEH" | "DITOLAK"> = {
      selectKegiatan: "BOLEH",
      selectMigrations: "BOLEH",
      insertRateLimit: "BOLEH",
      insertAuditLog: "BOLEH",
      updateAuditWhereFalse: "DITOLAK",
      deleteAuditWhereFalse: "DITOLAK",
      updateAuditAppendOnly: "DITOLAK",
      deleteAttendanceRecord: "DITOLAK",
      updateKitVersion: "DITOLAK",
      insertMigrations: "DITOLAK",
      truncate: "DITOLAK",
      createTable: "DITOLAK",
      dropTable: "DITOLAK",
      createRole: "DITOLAK",
      createDatabase: "DITOLAK",
    };

    const probes: RuntimeVerificationResult["probes"] = {};
    let probesOk = true;
    for (const k of Object.keys(rawProbes) as Array<keyof typeof rawProbes>) {
      const pass = rawProbes[k] === expected[k];
      if (!pass) probesOk = false;
      probes[k] = { actual: rawProbes[k], expected: expected[k], pass };
    }

    return {
      ok: probesOk && privilegeViolations.length === 0,
      probes,
      privilegeViolations,
      checkedTables: HARDENED_TABLE_POLICIES.length,
    };
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
  }
}

function migrationDirs(): string[] {
  const d = path.join(ROOT, "prisma", "migrations");
  return readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory() && existsSync(path.join(d, e.name, "migration.sql"))).map((e) => e.name).sort();
}

async function appliedMigrations(c: Client): Promise<string[]> {
  const has = (await c.query("select to_regclass('public._prisma_migrations') is not null as ok")).rows[0]?.ok === true;
  if (!has) return [];
  return (await c.query("select migration_name from public._prisma_migrations where finished_at is not null and rolled_back_at is null order by 1")).rows.map((r: { migration_name: string }) => r.migration_name);
}

function argValue(argv: readonly string[], key: string): string | null {
  const a = argv.find((x) => x.startsWith(`--${key}=`));
  return a ? a.slice(key.length + 3) : null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Memvalidasi argumen wajib `--id-kegiatan=<uuid>` untuk targeted fixture repair. Ekspor untuk uji unit. */
export function parseActivityIdArg(argv: readonly string[]): string {
  const id = argValue(argv, "id-kegiatan");
  if (!id || !UUID_RE.test(id)) return fail("--id-kegiatan=<uuid> wajib dan harus berupa UUID eksak.");
  return id;
}

function privateOut(argv: readonly string[]): string {
  const out = argValue(argv, "keluaran");
  if (!out) fail("--keluaran=<berkas privat> wajib (di luar repo).");
  const abs = path.resolve(out!);
  if (abs.startsWith(path.resolve(ROOT) + path.sep)) fail("berkas keluaran kredensial tidak boleh berada di dalam repo.");
  return abs;
}

function optionalPrivateOut(argv: readonly string[]): string | null {
  const out = argValue(argv, "keluaran");
  if (!out) return null;
  const abs = path.resolve(out);
  if (abs.startsWith(path.resolve(ROOT) + path.sep)) fail("berkas keluaran kredensial tidak boleh berada di dalam repo.");
  return abs;
}

async function main(argv: readonly string[]): Promise<void> {
  const cmd = argv[0] ?? "status";
  const t = resolveCloudTarget(process.env);
  console.warn(`Target: ${t.database} @ ${t.host} (role pemilik ${t.role})`);

  if (cmd === "status") {
    const c = await connect(t, true);
    try {
      const applied = await appliedMigrations(c);
      const pending = migrationDirs().filter((m) => !applied.includes(m));
      const proto = assertClientTls(clientStream(c), t.host);
      console.warn(`Identitas & TLS klien terverifikasi (${proto}, sertifikat & hostname valid). Migrasi: ${applied.length} diterapkan, ${pending.length} tertunda.`);
    } finally {
      await c.end();
    }
    return;
  }
  if (!confirmationOk(t, argv)) fail(`konfirmasi target eksak wajib: --konfirmasi=${t.database}@${t.host}`);

  if (cmd === "migrate") {
    const c = await connect(t, true);
    const applied = await appliedMigrations(c);
    await c.end();
    const pending = migrationDirs().filter((m) => !applied.includes(m));
    if (!pending.length) return void console.warn("Tidak ada migrasi tertunda — tidak ada perubahan.");
    if (applied.length > 0 && !argValue(argv, "backup")) fail("DB sudah memiliki migrasi: --backup=<berkas dump terverifikasi> wajib sebelum perubahan versi (DEC-225).");
    const cli = path.join(ROOT, "node_modules", "prisma", "build", "index.js");
    const env = { PATH: process.env.PATH ?? "", SystemRoot: process.env.SystemRoot ?? "", DATABASE_URL: prismaMigrationUrl(t), CHECKPOINT_DISABLE: "1", PRISMA_HIDE_UPDATE_MESSAGE: "1" };
    execFileSync(process.execPath, [cli, "migrate", "deploy", "--config", path.join(ROOT, "prisma.config.ts")], { env: env as unknown as NodeJS.ProcessEnv, stdio: "inherit", shell: false });
    const c2 = await connect(t, true);
    const after = await appliedMigrations(c2);
    await c2.end();
    const left = migrationDirs().filter((m) => !after.includes(m));
    if (left.length) fail(`verifikasi pasca-migrasi gagal (${left.length} tertunda).`);
    console.warn(`✔ ${after.length} migrasi diterapkan pada ${t.database}.`);
    return;
  }

  if (cmd === "roles") {
    const out = privateOut(argv);
    const c = await connect(t, false);
    try {
      const applied = await appliedMigrations(c);
      if (applied.length !== migrationDirs().length) fail("skema belum lengkap — jalankan migrate dahulu.");
      const pwd = randomBytes(24).toString("base64url");
      const exists = (await c.query("select 1 from pg_roles where rolname = 'absen_runtime'")).rowCount;
      // Role runtime: DML saja; tanpa DDL/CREATEDB/CREATEROLE/TRUNCATE. Privilege tabel append-only diperketat.
      await c.query(exists ? `ALTER ROLE absen_runtime WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD '${pwd}'` : `CREATE ROLE absen_runtime WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD '${pwd}'`);
      const res = await applyRuntimePrivileges(c, { database: t.database, ownerRole: t.role, runtimeRole: "absen_runtime" });
      mkdirSync(path.dirname(out), { recursive: true });
      writeFileSync(out, `# Role runtime staging (DML saja) — RAHASIA, jangan dibagikan/commit.\nABSEN_RUNTIME_ROLE=absen_runtime\nABSEN_RUNTIME_PASSWORD=${pwd}\n`, { mode: 0o600 });
      console.warn(`✔ Role absen_runtime siap (least privilege; ${res.hardenedTables} tabel diperketat). Sandi ditulis ke berkas privat (tidak dicetak).`);
    } finally {
      await c.end();
    }
    return;
  }

  if (cmd === "harden-roles") {
    // Hardening role absen_runtime existing TANPA merotasi sandi dan TANPA menimpa berkas runtime-role-*.env.
    const c = await connect(t, false);
    try {
      const applied = await appliedMigrations(c);
      if (applied.length !== migrationDirs().length) fail("skema belum lengkap — jalankan migrate dahulu.");
      const exists = (await c.query("select 1 from pg_roles where rolname = 'absen_runtime'")).rowCount;
      if (!exists) fail("role absen_runtime belum ada — jalankan `roles` terlebih dahulu.");
      const res = await applyRuntimePrivileges(c, { database: t.database, ownerRole: t.role, runtimeRole: "absen_runtime" });
      console.warn(`✔ Hardening privilege absen_runtime selesai (${res.hardenedTables} tabel diperketat, ${res.appliedStatements} pernyataan). Sandi dan berkas env TIDAK diubah.`);
    } finally {
      await c.end();
    }
    return;
  }

  if (cmd === "seed") {
    const resume = argv.includes("--lanjutkan");
    const base = process.env.CLOUD_APP_BASE_URL ?? "";
    if (!/^https:\/\/[a-z0-9.-]+$/i.test(base)) fail("CLOUD_APP_BASE_URL wajib https://<host>.");
    const c = await connect(t, true);
    let activityCount = -1;
    let adminCount = -1;
    let appliedCount = 0;
    try {
      activityCount = Number((await c.query("select count(*)::int as n from activity")).rows[0]?.n ?? -1);
      adminCount = Number((await c.query("select count(*)::int as n from admin_account where is_active = true")).rows[0]?.n ?? -1);
      appliedCount = (await appliedMigrations(c)).length;
    } finally {
      await c.end();
    }
    if (appliedCount !== migrationDirs().length) fail("skema belum lengkap.");
    if (!resume && activityCount !== 0) {
      fail("DB staging sudah berisi kegiatan — seed normal hanya untuk DB kosong (tanpa reset). Gunakan `seed --lanjutkan` untuk recovery sintetis idempoten.");
    }
    const out = resume ? optionalPrivateOut(argv) : privateOut(argv);
    if (resume && adminCount === 0 && !out) {
      fail("belum ada akun administrator aktif — sertakan --keluaran=<berkas privat> atau buat akun lewat `admin-password` terlebih dahulu.");
    }
    // Modul aplikasi membaca DATABASE_URL; selalu gunakan verifiedAppUrl(t) (sslmode=verify-full, tanpa parameter asing).
    process.env.DATABASE_URL = verifiedAppUrl(t);
    process.env.APP_BASE_URL = base;
    process.env.ABSEN_DEPLOY_TARGET = "local"; // seed berjalan di mesin operator; kebijakan cloud tidak relevan di sini
    const { populateSynthetic } = await import("../lib/synthetic-seed");
    const summary = await populateSynthetic({
      withFinalization: false,
      credentialFile: out,
      baseUrl: base,
      credentialNote: "Akun admin STAGING (DATA SINTETIS) — rahasia, jangan dibagikan publik.",
      resume,
      onProgress: (msg) => console.warn(msg),
    });
    console.warn(
      `✔ Seed sintetis staging selesai (${resume ? "mode recovery --lanjutkan" : "mode awal"}): ` +
        `kegiatan baru=${summary.createdFixtures.length}, dipertahankan=${summary.skippedFixtures.length}, ` +
        `audit volume +${summary.volumeAuditInserted} (dilewati=${summary.volumeAuditSkipped}), ` +
        `admin=${summary.adminPreserved ? "dipertahankan" : summary.adminCreated ? "dibuat di berkas privat" : "tidak diubah"}.`,
    );
    return;
  }

  if (cmd === "repair-seed-fixture") {
    // Targeted partial fixture repair khusus fixture kedelapan (`Pelatihan Uji Jadwal Seminar Kit (Sintetis)`).
    // Fail-closed: wajib TLS terverifikasi, --konfirmasi=<database>@<host>, --id-kegiatan=<uuid>, skema lengkap,
    // dan verifikasi fingerprint penuh sebelum mutasi melalui application services existing.
    const activityId = parseActivityIdArg(argv);
    const c = await connect(t, true);
    let appliedCount = 0;
    try {
      appliedCount = (await appliedMigrations(c)).length;
    } finally {
      await c.end();
    }
    if (appliedCount !== migrationDirs().length) fail("skema belum lengkap — jalankan migrate dahulu.");
    process.env.DATABASE_URL = verifiedAppUrl(t);
    process.env.ABSEN_DEPLOY_TARGET = "local";
    const { repairPartialKitCaseFixture } = await import("../lib/synthetic-seed");
    const res = await repairPartialKitCaseFixture({
      activityId,
      onProgress: (msg) => console.warn(msg),
    });
    if (res.alreadyComplete) {
      console.warn(`✔ Fixture "${res.activityName}" (${res.activityId}) sudah lengkap — tidak ada perubahan.`);
    } else {
      console.warn(
        `✔ Targeted repair selesai untuk "${res.activityName}" (${res.activityId}): ` +
          `${res.appliedSteps.length} langkah diterapkan (${res.appliedSteps.join(", ")}), ` +
          `Seminar Kit v${res.kitVersionNo}, jendela CHECKIN ${res.checkinWindow.startDate} ${res.checkinWindow.startTime}–${res.checkinWindow.endDate} ${res.checkinWindow.endTime}.`,
      );
    }
    return;
  }

  if (cmd === "verify-runtime") {
    const pwd = process.env.ABSEN_RUNTIME_PASSWORD ?? "";
    if (pwd.length < 16) fail("ABSEN_RUNTIME_PASSWORD tidak ada — sertakan --env-file=<runtime-role.env>.");
    const rt: CloudTarget = { ...t, role: "absen_runtime", password: pwd };
    const c = await connect(rt, false);
    try {
      const result = await verifyRuntimePrivileges(c, "absen_runtime");
      for (const [k, v] of Object.entries(result.probes)) {
        console.warn(`${k.padEnd(24)} ${v.actual}${v.pass ? "" : `  ← TIDAK SESUAI (diharapkan ${v.expected})`}`);
      }
      if (result.privilegeViolations.length > 0) {
        console.warn(`Pelanggaran effective privilege (${result.privilegeViolations.length}):`);
        for (const v of result.privilegeViolations) console.warn(`  - ${v}`);
      }
      if (!result.ok) fail("hak efektif absen_runtime tidak sesuai least privilege.");
      console.warn(`✔ Hak efektif absen_runtime sesuai least privilege (${result.checkedTables} tabel diperiksa pada level tabel & kolom; semua probe di-ROLLBACK).`);
    } finally {
      await c.end();
    }
    return;
  }

  if (cmd === "admin-password") {
    // Mekanisme yang SAMA dengan lokal (scripts/set-admin-password.ts → setAdminCredentials): wajib TTY, password
    // tersembunyi & dikonfirmasi, hash Argon2id standar aplikasi, seluruh sesi lama dicabut, audit tercatat.
    // Bedanya hanya target: DATABASE_URL anak proses = DB staging yang SUDAH diverifikasi (bukan `.env` lokal).
    const c = await connect(t, true);
    const applied = await appliedMigrations(c);
    await c.end();
    if (applied.length !== migrationDirs().length) fail("skema belum lengkap — jalankan migrate dahulu.");
    const keep = ["PATH", "SystemRoot", "TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "HOME"] as const;
    const env: Record<string, string> = { DATABASE_URL: verifiedAppUrl(t) };
    for (const k of keep) if (process.env[k]) env[k] = process.env[k]!;
    const r = spawnSync(process.execPath, ["--import", "tsx", path.join(ROOT, "scripts", "set-admin-password.ts")], { cwd: ROOT, env: env as unknown as NodeJS.ProcessEnv, stdio: "inherit", shell: false });
    if (r.status !== 0) fail(`penggantian kredensial tidak selesai (kode keluar ${r.status ?? "?"}); tidak ada perubahan bila skrip berhenti sebelum konfirmasi.`);
    return;
  }
  fail("perintah: status | migrate | roles | harden-roles | seed [--lanjutkan] | repair-seed-fixture | verify-runtime | admin-password");
}

if (process.argv[1] && /cloud-db\.ts$/.test(process.argv[1])) {
  main(process.argv.slice(2)).then(
    () => process.exit(0),
    (e: unknown) => {
      console.error(e instanceof CloudGuardError ? e.message : `Gagal: ${redactSecrets(e instanceof Error ? e.message : String(e))}`);
      process.exit(1);
    },
  );
}
