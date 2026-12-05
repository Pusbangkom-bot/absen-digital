/**
 * M8 (RSK-82) — Startup Preflight terhadap DB NYATA (uji saja): sesuai, tak terjangkau, belum diinisialisasi,
 * skema tertinggal, skema lebih baru, migrasi gagal. DB sementara `absen_preflight_test` dibuat dari migrasi lengkap
 * lalu riwayatnya dimanipulasi (bukan DB operasional). Preflight hanya membaca — tidak ada migrasi otomatis.
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertIdentity, assertSelfManagedTestDatabase, IDENTITY_SQL, parseLocalTarget, readLocalClusterId } from "../../scripts/lib/db-guard";
import { EXPECTED_MIGRATIONS } from "@/shared/startup/expected-schema";
import { runStartupPreflight } from "@/shared/startup/preflight";

const TEST_URL = process.env.TEST_DATABASE_URL ?? "";
const NAME = "absen_preflight_test";
const urlOf = (db: string) => {
  const u = new URL(TEST_URL);
  u.pathname = `/${db}`;
  return u.toString();
};
/** TD-M8-30: DROP/CREATE hanya untuk DB sementara bernama eksak, lewat koneksi yang identitas cluster-nya diverifikasi. */
async function admin<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  assertSelfManagedTestDatabase(NAME);
  const t = parseLocalTarget(urlOf("postgres"), "TEST_DATABASE_URL (postgres)");
  const c = new pg.Client({ host: t.host, port: t.port, database: t.database, user: t.user, password: t.password });
  await c.connect();
  try {
    assertIdentity((await c.query(IDENTITY_SQL)).rows[0], { database: "postgres", schema: "public" }, readLocalClusterId());
    return await fn(c);
  } finally {
    await c.end();
  }
}
async function onTarget(sql: string) {
  const c = new pg.Client({ connectionString: urlOf(NAME) });
  await c.connect();
  try {
    await c.query(sql);
  } finally {
    await c.end();
  }
}

beforeAll(async () => {
  await admin(async (c) => {
    await c.query(`DROP DATABASE IF EXISTS "${NAME}"`);
    await c.query(`CREATE DATABASE "${NAME}"`);
  });
}, 60_000);
afterAll(async () => {
  await admin((c) => c.query(`DROP DATABASE IF EXISTS "${NAME}" WITH (FORCE)`));
});

describe("Startup Preflight — DB nyata", () => {
  it("DB tak terjangkau → DB_UNREACHABLE; DB kosong → DB_NOT_INITIALIZED (tanpa membuat apa pun)", async () => {
    const bad = new URL(TEST_URL);
    bad.port = "1";
    expect((await runStartupPreflight({ connectionString: bad.toString() })).problems.map((p) => p.code)).toEqual(["DB_UNREACHABLE"]);
    const empty = await runStartupPreflight({ connectionString: urlOf(NAME) });
    expect(empty.problems.map((p) => p.code)).toEqual(["DB_NOT_INITIALIZED"]);
    const tables = await admin(async () => {
      const c = new pg.Client({ connectionString: urlOf(NAME) });
      await c.connect();
      const r = await c.query(`SELECT count(*)::int n FROM information_schema.tables WHERE table_schema = 'public'`);
      await c.end();
      return r.rows[0].n as number;
    });
    expect(tables).toBe(0); // preflight tidak memigrasikan apa pun
  });

  it("skema lengkap → OK; tertinggal → SCHEMA_BEHIND; lebih baru → SCHEMA_AHEAD; migrasi gagal → MIGRATION_FAILED", async () => {
    execFileSync(process.execPath, [path.join("node_modules", "prisma", "build", "index.js"), "migrate", "deploy"], { env: { ...process.env, DATABASE_URL: urlOf(NAME) }, stdio: "ignore" });
    const ok = await runStartupPreflight({ connectionString: urlOf(NAME) });
    expect([ok.ok, ok.applied, ok.latestApplied]).toEqual([true, EXPECTED_MIGRATIONS.length, EXPECTED_MIGRATIONS.at(-1)]);
    const last = EXPECTED_MIGRATIONS.at(-1)!;
    await onTarget(`UPDATE "_prisma_migrations" SET "migration_name" = '${last}_tmp' WHERE "migration_name" = '${last}'`);
    const behind = await runStartupPreflight({ connectionString: urlOf(NAME) });
    expect(behind.problems.map((p) => p.code)).toEqual(["SCHEMA_BEHIND", "SCHEMA_AHEAD"]);
    await onTarget(`UPDATE "_prisma_migrations" SET "migration_name" = '${last}' WHERE "migration_name" = '${last}_tmp'`);
    await onTarget(`UPDATE "_prisma_migrations" SET "finished_at" = NULL WHERE "migration_name" = '${last}'`);
    expect((await runStartupPreflight({ connectionString: urlOf(NAME) })).problems.map((p) => p.code)).toEqual(["MIGRATION_FAILED", "SCHEMA_BEHIND"]);
    await onTarget(`UPDATE "_prisma_migrations" SET "finished_at" = now() WHERE "migration_name" = '${last}'`);
    await onTarget(`ALTER TABLE "document_archive_blob" RENAME COLUMN "codec" TO "codec_x"`);
    expect((await runStartupPreflight({ connectionString: urlOf(NAME) })).problems.map((p) => p.code)).toEqual(["SCHEMA_INCOMPLETE"]);
  }, 180_000);
});
