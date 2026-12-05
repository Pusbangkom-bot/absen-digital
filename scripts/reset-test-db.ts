/**
 * Reset KHUSUS basis data SINTETIS sekali pakai: drop schema `public` → `prisma migrate deploy`.
 *   npm run db:test:reset            (target: TEST_DATABASE_URL)
 *
 * TD-M8-30 (M8 Final Closure): memakai pengaman `scripts/lib/db-guard.ts` —
 * - nama database harus ada pada allowlist EKSAK (`DISPOSABLE_RESET_DATABASES`); `absen_dev`, salinan data aktual,
 *   dan nama tak dikenal ditolak; DB UAT `absen_m8uat_test` hanya dengan konfirmasi nama eksak dari pemanggil;
 * - URL dikanonisasi (loopback, port 5442, hanya `schema=public`);
 * - identitas koneksi AKTUAL (database, schema, port, alamat, system_identifier cluster lokal) diverifikasi pada
 *   KONEKSI YANG SAMA yang kemudian menjalankan DROP/CREATE SCHEMA;
 * - Prisma CLI dipanggil tanpa shell dengan env minimal beku berisi URL kanonis yang sama, lalu hasilnya
 *   diverifikasi ulang lewat koneksi tersebut.
 */
import "dotenv/config";
import { execFileSync } from "node:child_process";
import { Client } from "pg";
import {
  assertIdentity,
  assertResetAllowed,
  childEnvFor,
  DbGuardError,
  type ConnectionIdentity,
  type DbTarget,
  IDENTITY_SQL,
  parseLocalTarget,
  prismaArgs,
  readLocalClusterId,
  redactSecrets,
} from "./lib/db-guard";

export interface GuardClient {
  query(sql: string): Promise<{ rows: Record<string, unknown>[] }>;
  end(): Promise<void>;
}

export interface ResetDeps {
  root: string;
  clusterId: () => string;
  connect: (target: DbTarget) => Promise<GuardClient>;
  runPrisma: (args: readonly string[], env: Readonly<Record<string, string>>, cwd: string) => void;
}

/** Koneksi dengan objek konfigurasi eksplisit (bukan connection string) — parameter URL tidak dapat menimpa target. */
export async function connectTarget(target: DbTarget): Promise<GuardClient> {
  const c = new Client({ host: target.host, port: target.port, database: target.database, user: target.user, password: target.password, application_name: "absen-db-guard" });
  await c.connect();
  return c as unknown as GuardClient;
}

export function defaultResetDeps(root: string = process.cwd()): ResetDeps {
  return {
    root,
    clusterId: () => readLocalClusterId(root),
    connect: connectTarget,
    runPrisma: (args, env, cwd) => {
      execFileSync(process.execPath, [...args], { env: { ...env } as unknown as NodeJS.ProcessEnv, cwd, stdio: "pipe", shell: false });
    },
  };
}

export interface ResetOptions {
  /** Hanya `m8c-uat.ts` (argumen `--konfirmasi-reset=absen_m8uat_test`); bukan lewat env. */
  uatConfirmation?: string;
  deps?: ResetDeps;
}

/** Mengembalikan nama database yang direset. Galat → DbGuardError (tanpa kredensial). */
export async function resetTestDatabase(opts: ResetOptions = {}): Promise<string> {
  const target = parseLocalTarget(process.env.TEST_DATABASE_URL, "TEST_DATABASE_URL");
  assertResetAllowed(target.database, { uatConfirmation: opts.uatConfirmation });
  const deps = opts.deps ?? defaultResetDeps();
  const clusterId = deps.clusterId();
  const client = await deps.connect(target);
  try {
    assertIdentity((await client.query(IDENTITY_SQL)).rows[0] as ConnectionIdentity | undefined, target, clusterId);
    await client.query("DROP SCHEMA IF EXISTS public CASCADE");
    await client.query("CREATE SCHEMA public");
    deps.runPrisma(prismaArgs(deps.root, "deploy"), childEnvFor(target), deps.root);
    assertIdentity((await client.query(IDENTITY_SQL)).rows[0] as ConnectionIdentity | undefined, target, clusterId);
    const applied = Number((await client.query("select count(*)::int as n from public._prisma_migrations where finished_at is not null and rolled_back_at is null")).rows[0]?.n ?? 0);
    if (!(applied > 0)) throw new DbGuardError("POSTCHECK_FAILED", `Verifikasi pascareset gagal: migrasi tidak tercatat pada "${target.database}".`);
  } finally {
    await client.end();
  }
  return target.database;
}

if (process.argv[1] && /reset-test-db\.ts$/.test(process.argv[1])) {
  if (process.argv.length > 2) {
    console.error("Menolak: db:test:reset tidak menerima argumen (target = TEST_DATABASE_URL).");
    process.exit(1);
  }
  resetTestDatabase()
    .then((name) => console.warn(`✔ Database uji sintetis "${name}" direset dan dimigrasi.`))
    .catch((err: unknown) => {
      console.error(err instanceof DbGuardError ? err.message : `Reset database uji gagal: ${redactSecrets(err instanceof Error ? err.message : String(err))}`);
      process.exit(1);
    });
}
