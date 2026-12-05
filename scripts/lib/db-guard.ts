/**
 * TD-M8-30 (M8 Final Closure) — Pengaman basis data untuk tooling yang MENGHAPUS data atau MENGUBAH skema.
 *
 * Prinsip (fail-closed, tanpa opsi bypass):
 * 1. Target diurai dari SATU sumber eksplisit lalu dikanonisasi: hanya host loopback, port 5442, satu segmen nama
 *    tanpa percent-encoding, dan parameter tunggal `schema=public`. Parameter lain (mis. `?host=`/`?port=` yang
 *    oleh `pg` dipakai MENIMPA host/port pada URL) ditolak.
 * 2. Nama database harus ada pada allowlist NAMA EKSAK per tujuan — bukan prefiks `absen_`/akhiran `_test`.
 *    `absen_dev` & seluruh salinan data aktual SELALU ditolak; nama tak dikenal ditolak.
 * 3. Identitas koneksi AKTUAL diverifikasi pada koneksi yang sama yang akan menjalankan operasi:
 *    `current_database()`, `current_schema()`, `inet_server_port()`, alamat server loopback, dan
 *    `system_identifier` cluster yang harus sama dengan `.local/pgdata/global/pg_control` repositori ini.
 * 4. Proses anak (Prisma CLI) menerima env MINIMAL yang dibekukan dengan `DATABASE_URL` kanonis yang sudah
 *    diverifikasi (env induk seperti DIRECT_URL, PGHOST dkk., NODE_OPTIONS tidak diteruskan), argumen tetap, tanpa shell.
 *
 * Batas: pengaman ini melindungi skrip repositori. Pemanggilan langsung `prisma`/`psql` oleh orang yang memegang
 * kredensial `absen_app` TIDAK dapat dicegah dari sini — pemisahan role/kredensial DB adalah rencana M9.
 * Galat tidak pernah memuat kata sandi atau URL lengkap.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

export const LOCAL_PORT = 5442;
export const LOCAL_SCHEMA = "public";
/** `URL.hostname` untuk IPv6 bertanda kurung siku. */
const LOCAL_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);
const LOOPBACK_ADDRS = new Set(["127.0.0.1", "::1"]);
const NAME_RE = /^[a-z0-9_]{1,63}$/;

/** DB sintetis SEKALI PAKAI yang boleh direset (nama eksak; diaudit M8 Final Closure, M8-31 §2). */
export const DISPOSABLE_RESET_DATABASES: readonly string[] = Object.freeze(["absen_test", "absen_m6pdf_test", "absen_m61load_test", "absen_m8fc_test"]);
/** DB UAT sintetis yang DIPERTAHANKAN: reset hanya bila pemanggil meneruskan konfirmasi nama eksak (argumen CLI). */
export const UAT_DATABASE = "absen_m8uat_test";
/** DB sementara yang dibuat lalu dihapus oleh uji integrasi itu sendiri (tidak pernah berisi data lain). */
export const SELF_MANAGED_TEST_DATABASES: readonly string[] = Object.freeze(["absen_preflight_test"]);
/** Operasional & salinan data aktual — tidak pernah boleh menjadi target reset/hapus/mutasi tooling. */
export const PROTECTED_DATABASES: readonly string[] = Object.freeze([
  "absen_dev",
  "absen_restore_m8fg",
  "absen_restore_m8fv",
  "absen_restore_m8c",
  "absen_restore_cutover",
  "postgres",
  "template0",
  "template1",
]);
/** Target `db:deploy` yang menulis skema hanya dengan berkas persetujuan lengkap (lihat `db-deploy-plan.ts`). */
export const APPROVAL_DEPLOY_DATABASES: readonly string[] = Object.freeze(["absen_dev", UAT_DATABASE]);

export class DbGuardError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "DbGuardError";
  }
}

export interface DbTarget {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly schema: string;
  readonly user: string;
  readonly password: string;
  /** URL kanonis (berisi kredensial) — hanya untuk env proses anak; JANGAN dicetak. */
  readonly url: string;
}

/** Urai & kanonisasi URL target. `source` = nama variabel/sumber untuk pesan galat (tanpa nilai). */
export function parseLocalTarget(raw: string | undefined, source: string): DbTarget {
  if (raw === undefined || raw.trim() === "") throw new DbGuardError("TARGET_EMPTY", `Menolak: ${source} kosong atau belum dikonfigurasi.`);
  if (raw !== raw.trim()) throw new DbGuardError("TARGET_AMBIGUOUS", `Menolak: ${source} mengandung spasi di awal/akhir.`);
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new DbGuardError("TARGET_INVALID", `Menolak: ${source} bukan URL basis data yang sah.`);
  }
  if (u.protocol !== "postgresql:" && u.protocol !== "postgres:") throw new DbGuardError("TARGET_PROTOCOL", `Menolak: ${source} harus memakai protokol postgresql.`);
  if (u.hash) throw new DbGuardError("TARGET_AMBIGUOUS", `Menolak: ${source} tidak boleh memuat fragmen (#).`);
  if (!LOCAL_HOSTNAMES.has(u.hostname)) throw new DbGuardError("TARGET_HOST", `Menolak: host ${source} bukan loopback lokal (127.0.0.1/localhost/::1).`);
  if (u.port !== String(LOCAL_PORT)) throw new DbGuardError("TARGET_PORT", `Menolak: port ${source} harus ${LOCAL_PORT} (PostgreSQL lokal repositori).`);
  const segments = u.pathname.split("/");
  if (segments.length !== 2 || segments[0] !== "") throw new DbGuardError("TARGET_NAME", `Menolak: ${source} harus memuat tepat satu nama database.`);
  const database = segments[1]!;
  if (!NAME_RE.test(database)) throw new DbGuardError("TARGET_NAME", `Menolak: nama database pada ${source} tidak sah (hanya huruf kecil, angka, garis bawah; tanpa percent-encoding).`);
  const keys = [...u.searchParams.keys()];
  if (keys.length !== 1 || keys[0] !== "schema" || u.searchParams.get("schema") !== LOCAL_SCHEMA) {
    throw new DbGuardError("TARGET_PARAM", `Menolak: ${source} hanya boleh memuat parameter tunggal schema=${LOCAL_SCHEMA} (parameter lain dapat mengalihkan host/port/database).`);
  }
  let user: string;
  let password: string;
  try {
    user = decodeURIComponent(u.username);
    password = decodeURIComponent(u.password);
  } catch {
    throw new DbGuardError("TARGET_INVALID", `Menolak: kredensial pada ${source} tidak dapat diurai.`);
  }
  if (!user) throw new DbGuardError("TARGET_USER", `Menolak: ${source} tidak memuat nama pengguna.`);
  const host = u.hostname === "[::1]" ? "::1" : u.hostname;
  const hostPart = host === "::1" ? "[::1]" : host;
  const url = `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${hostPart}:${LOCAL_PORT}/${database}?schema=${LOCAL_SCHEMA}`;
  return Object.freeze({ host, port: LOCAL_PORT, database, schema: LOCAL_SCHEMA, user, password, url });
}

/** Tolak DB yang dilindungi / tidak dikenal untuk reset. UAT hanya dengan konfirmasi nama eksak dari pemanggil. */
export function assertResetAllowed(database: string, opts: { uatConfirmation?: string } = {}): void {
  if (PROTECTED_DATABASES.includes(database)) {
    throw new DbGuardError("TARGET_PROTECTED", `Menolak: database "${database}" dilindungi (operasional/salinan data aktual/sistem) dan tidak pernah boleh direset.`);
  }
  if (database === UAT_DATABASE) {
    if (opts.uatConfirmation === UAT_DATABASE) return;
    throw new DbGuardError("UAT_CONFIRMATION_REQUIRED", `Menolak: "${UAT_DATABASE}" adalah DB UAT yang dipertahankan; reset memerlukan konfirmasi nama eksak dari pemanggil.`);
  }
  if (!DISPOSABLE_RESET_DATABASES.includes(database)) {
    throw new DbGuardError("TARGET_NOT_ALLOWLISTED", `Menolak: database "${database}" tidak ada pada allowlist DB sintetis sekali pakai.`);
  }
}

/** DB sementara milik uji integrasi (CREATE/DROP oleh uji itu sendiri). */
export function assertSelfManagedTestDatabase(database: string): void {
  if (!SELF_MANAGED_TEST_DATABASES.includes(database) || PROTECTED_DATABASES.includes(database)) {
    throw new DbGuardError("TARGET_NOT_ALLOWLISTED", `Menolak: database "${database}" bukan DB sementara milik uji integrasi.`);
  }
}

export const IDENTITY_SQL =
  "select current_database() as database, current_schema() as schema, inet_server_port() as port, host(inet_server_addr()) as addr, (select system_identifier::text from pg_control_system()) as system_identifier";

export interface ConnectionIdentity {
  database: unknown;
  schema: unknown;
  port: unknown;
  addr: unknown;
  system_identifier: unknown;
}

/** Bandingkan identitas koneksi aktual dengan target yang telah divalidasi. */
export function assertIdentity(actual: ConnectionIdentity | undefined, expected: { database: string; schema: string }, clusterId: string): void {
  const mismatch = (what: string) => new DbGuardError("IDENTITY_MISMATCH", `Menolak: identitas koneksi aktual tidak cocok dengan target "${expected.database}" (${what}).`);
  if (!actual) throw new DbGuardError("IDENTITY_UNAVAILABLE", "Menolak: identitas koneksi tidak dapat diverifikasi.");
  if (actual.database !== expected.database) throw mismatch(`database aktual "${String(actual.database)}"`);
  if (actual.schema !== expected.schema) throw mismatch("schema");
  if (Number(actual.port) !== LOCAL_PORT) throw mismatch("port server");
  if (typeof actual.addr !== "string" || !LOOPBACK_ADDRS.has(actual.addr)) throw mismatch("alamat server bukan loopback");
  if (typeof actual.system_identifier !== "string" || actual.system_identifier !== clusterId) throw mismatch("cluster PostgreSQL berbeda dari cluster lokal repositori");
}

/** `system_identifier` cluster lokal repositori (uint64 LE pada awal `global/pg_control`). */
export function readLocalClusterId(root: string = process.cwd()): string {
  try {
    const buf = readFileSync(path.join(root, ".local", "pgdata", "global", "pg_control"));
    if (buf.length < 8) throw new Error("pendek");
    return buf.readBigUInt64LE(0).toString();
  } catch {
    throw new DbGuardError("CLUSTER_ID_UNAVAILABLE", "Menolak: identitas cluster PostgreSQL lokal (.local/pgdata) tidak dapat dibaca.");
  }
}

/** Sembunyikan kredensial pada teks galat (URL `scheme://user:pass@` dan `PASSWORD=`). */
export function redactSecrets(text: string): string {
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]*@/gi, "$1***@").replace(/(password\s*[=:]\s*)\S+/gi, "$1***");
}

const CHILD_ENV_KEYS =["PATH", "Path", "PATHEXT", "SystemRoot", "SYSTEMROOT", "windir", "ComSpec", "TEMP", "TMP", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA"];

/** Env MINIMAL & beku untuk Prisma CLI: hanya variabel sistem + DATABASE_URL kanonis yang sudah diverifikasi. */
export type EnvMap = Readonly<Record<string, string | undefined>>;

export function childEnvFor(target: DbTarget, parent: EnvMap = process.env): Readonly<Record<string, string>> {
  const env: Record<string, string> = {};
  for (const k of CHILD_ENV_KEYS) {
    const v = parent[k];
    if (typeof v === "string") env[k] = v;
  }
  env.DATABASE_URL = target.url;
  env.CHECKPOINT_DISABLE = "1";
  env.PRISMA_HIDE_UPDATE_MESSAGE = "1";
  return Object.freeze(env);
}

/** Argumen tetap Prisma CLI (tanpa shell); hanya subperintah yang disetujui. */
export function prismaArgs(root: string, command: "deploy"): readonly string[] {
  if (command !== "deploy") throw new DbGuardError("COMMAND_NOT_ALLOWED", "Menolak: subperintah Prisma tidak diizinkan.");
  return Object.freeze([path.join(root, "node_modules", "prisma", "build", "index.js"), "migrate", "deploy", "--config", path.join(root, "prisma.config.ts")]);
}
