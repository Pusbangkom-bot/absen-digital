/**
 * M9.3 — Tooling DB CLOUD (staging) yang fail-closed. Pengaman lokal TD-M8-30 (cluster `.local`) TIDAK berlaku di cloud.
 *
 *   npx tsx --env-file=<berkas-privat.env> scripts/cloud/cloud-db.ts status
 *   … migrate --konfirmasi=<database>@<host>            (prisma migrate deploy; backup wajib bila sudah ada migrasi)
 *   … roles   --konfirmasi=<database>@<host> --keluaran=<berkas-privat>   (role runtime least-privilege, sandi acak)
 *   … seed    --konfirmasi=<database>@<host> --keluaran=<berkas-privat>   (data 100% sintetis; hanya DB kosong)
 *   … verify-runtime   (dengan --env-file=<runtime-role.env> tambahan; uji hak efektif absen_runtime, selalu ROLLBACK)
 *   … admin-password --konfirmasi=<database>@<host>   (M9.3B: username/password admin staging lewat skrip interaktif
 *                      yang sama dengan lokal `npm run admin:password`; input tersembunyi, Argon2id, sesi lama dicabut)
 *
 * Berkas env privat (DI LUAR repo) wajib memuat:
 *   CLOUD_DB_TARGET=staging           (satu-satunya target yang diizinkan tooling ini)
 *   CLOUD_DB_OWNER_URL=postgresql://…  (endpoint DIRECT, role pemilik; sslmode=require)
 *   CLOUD_DB_ALLOW_HOST=<host persis>, CLOUD_DB_ALLOW_DATABASE=<nama>, CLOUD_DB_ALLOW_ROLE=<role pemilik>
 *   CLOUD_APP_BASE_URL=https://…netlify.app   (hanya untuk seed: alamat yang dicatat di berkas kredensial)
 * Verifikasi: URL kanonis (TLS wajib, host/DB/role = allowlist, bukan host lokal), lalu TLS pada SOCKET KLIEN yang
 * nyata (terenkripsi, sertifikat terverifikasi CA, hostname cocok, TLS ≥ 1.2) dan identitas koneksi NYATA
 * (`current_database()`, `current_user`, server ≥ PG 18). Tidak ada reset/drop/`migrate dev`/`db push`.
 * M9.3 hotfix: `pg_stat_ssl` TIDAK dipakai sebagai bukti TLS — di Neon ia menggambarkan hop internal proxy→compute
 * (selalu `false`), bukan koneksi klien→proxy. Koneksi migrasi Prisma dipaksa `sslaccept=strict` (verifikasi sertifikat).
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

class CloudGuardError extends Error {}
const fail = (m: string): never => {
  throw new CloudGuardError(`Menolak: ${m}`);
};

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

function privateOut(argv: readonly string[]): string {
  const out = argValue(argv, "keluaran");
  if (!out) fail("--keluaran=<berkas privat> wajib (di luar repo).");
  const abs = path.resolve(out!);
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
      // Role runtime: DML saja; tanpa DDL/CREATEDB/CREATEROLE/TRUNCATE. Trigger append-only tetap berlaku.
      await c.query(exists ? `ALTER ROLE absen_runtime WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD '${pwd}'` : `CREATE ROLE absen_runtime WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD '${pwd}'`);
      await c.query(`GRANT CONNECT ON DATABASE "${t.database}" TO absen_runtime`);
      await c.query("GRANT USAGE ON SCHEMA public TO absen_runtime");
      await c.query("REVOKE CREATE ON SCHEMA public FROM absen_runtime");
      await c.query("GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO absen_runtime");
      await c.query("REVOKE TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA public FROM absen_runtime");
      await c.query("GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO absen_runtime");
      await c.query(`ALTER DEFAULT PRIVILEGES FOR ROLE "${t.role}" IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO absen_runtime`);
      await c.query(`ALTER DEFAULT PRIVILEGES FOR ROLE "${t.role}" IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO absen_runtime`);
      mkdirSync(path.dirname(out), { recursive: true });
      writeFileSync(out, `# Role runtime staging (DML saja) — RAHASIA, jangan dibagikan/commit.\nABSEN_RUNTIME_ROLE=absen_runtime\nABSEN_RUNTIME_PASSWORD=${pwd}\n`, { mode: 0o600 });
      console.warn(`✔ Role absen_runtime siap (least privilege). Sandi ditulis ke berkas privat (tidak dicetak).`);
    } finally {
      await c.end();
    }
    return;
  }

  if (cmd === "seed") {
    const out = privateOut(argv);
    const base = process.env.CLOUD_APP_BASE_URL ?? "";
    if (!/^https:\/\/[a-z0-9.-]+$/i.test(base)) fail("CLOUD_APP_BASE_URL wajib https://<host>.");
    const c = await connect(t, true);
    const n = Number((await c.query("select count(*)::int as n from activity")).rows[0]?.n ?? -1);
    const applied = await appliedMigrations(c);
    await c.end();
    if (applied.length !== migrationDirs().length) fail("skema belum lengkap.");
    if (n !== 0) fail("DB staging sudah berisi kegiatan — seed hanya untuk DB kosong (tanpa reset).");
    // Modul aplikasi membaca DATABASE_URL; diarahkan ke target yang SUDAH diverifikasi.
    process.env.DATABASE_URL = t.url;
    process.env.APP_BASE_URL = base;
    process.env.ABSEN_DEPLOY_TARGET = "local"; // seed berjalan di mesin operator; kebijakan cloud tidak relevan di sini
    const { populateSynthetic } = await import("../lib/synthetic-seed");
    await populateSynthetic({ withFinalization: false, credentialFile: out, baseUrl: base, credentialNote: "Akun admin STAGING (DATA SINTETIS) — rahasia, jangan dibagikan publik." });
    console.warn("✔ Data sintetis staging terisi. Kredensial admin di berkas privat (tidak dicetak).");
    return;
  }
  if (cmd === "verify-runtime") {
    const pwd = process.env.ABSEN_RUNTIME_PASSWORD ?? "";
    if (pwd.length < 16) fail("ABSEN_RUNTIME_PASSWORD tidak ada — sertakan --env-file=<runtime-role.env>.");
    const rt: CloudTarget = { ...t, role: "absen_runtime", password: pwd };
    const c = await connect(rt, false);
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
      const r = {
        selectKegiatan: await probe('SELECT count(*) FROM "activity"'),
        insertRateLimit: await probe(`INSERT INTO "rate_limit_bucket" ("key","window_start","count") VALUES ('verifikasi-runtime', now(), 1)`),
        truncate: await probe('TRUNCATE "rate_limit_bucket"'),
        createTable: await probe("CREATE TABLE public.verifikasi_ddl (x int)"),
        dropTable: await probe('DROP TABLE "rate_limit_bucket"'),
        updateAuditAppendOnly: await probe(`UPDATE "audit_log" SET "action" = 'x' WHERE "id" IN (SELECT "id" FROM "audit_log" LIMIT 1)`),
        createRole: await probe("CREATE ROLE verifikasi_lain"),
        createDatabase: await probe("CREATE DATABASE verifikasi_lain"),
      };
      const expected = { selectKegiatan: "BOLEH", insertRateLimit: "BOLEH", truncate: "DITOLAK", createTable: "DITOLAK", dropTable: "DITOLAK", updateAuditAppendOnly: "DITOLAK", createRole: "DITOLAK", createDatabase: "DITOLAK" } as const;
      for (const [k, v] of Object.entries(r)) console.warn(`${k.padEnd(22)} ${v}${v === expected[k as keyof typeof expected] ? "" : "  ← TIDAK SESUAI"}`);
      if (Object.entries(r).some(([k, v]) => v !== expected[k as keyof typeof expected])) fail("hak efektif absen_runtime tidak sesuai least privilege.");
      console.warn("✔ Hak efektif absen_runtime sesuai least privilege (semua percobaan di-ROLLBACK).");
    } finally {
      await c.query("ROLLBACK").catch(() => undefined);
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
  fail("perintah: status | migrate | roles | seed | verify-runtime | admin-password");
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
