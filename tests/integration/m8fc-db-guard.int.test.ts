/**
 * TD-M8-30 (M8 Final Closure) — pengaman DB dengan koneksi NYATA, HANYA ke DB sintetis:
 * - target uji = TEST_DATABASE_URL (DB sekali pakai pada allowlist);
 * - simulasi alias/proxy memakai DB sintetis lain (`absen_m6pdf_test`, `absen_m61load_restore_m8c`) lewat koneksi
 *   SESI READ-ONLY yang juga menolak setiap SQL selain SELECT/SET di sisi klien — mutasi mustahil walau pengaman keliru.
 * absen_dev & salinan data aktual TIDAK pernah dihubungi oleh uji ini.
 */
import { Client } from "pg";
import { describe, expect, it } from "vitest";
import { DbGuardError, type DbTarget, IDENTITY_SQL, parseLocalTarget, readLocalClusterId } from "../../scripts/lib/db-guard";
import { type DeployDeps, realDeployDeps, runDeploy } from "../../scripts/lib/db-deploy-plan";
import { connectTarget, defaultResetDeps, type GuardClient, resetTestDatabase } from "../../scripts/reset-test-db";
import { truncateEvidence } from "../support/evidence-reset";

const TEST_URL = process.env.TEST_DATABASE_URL ?? "";
const sibling = (db: string) => {
  const u = new URL(TEST_URL);
  u.pathname = `/${db}`;
  return u.toString();
};

/** Koneksi nyata read-only + penolakan sisi klien untuk SQL selain SELECT/SET. Mencatat SQL yang diminta. */
async function readOnlyClient(db: string, log: string[]): Promise<GuardClient> {
  const t = parseLocalTarget(sibling(db), "uji");
  const c = new Client({ host: t.host, port: t.port, database: t.database, user: t.user, password: t.password });
  await c.connect();
  await c.query("SET default_transaction_read_only = on");
  return {
    query: async (sql: string) => {
      log.push(sql);
      if (!/^\s*(select|set)\b/i.test(sql)) throw new Error(`DIBLOKIR UJI: ${sql.slice(0, 20)}`);
      return (await c.query(sql)) as unknown as { rows: Record<string, unknown>[] };
    },
    end: () => c.end(),
  };
}

const code = async (p: Promise<unknown>) => p.then(() => "OK", (e: unknown) => (e instanceof DbGuardError ? e.code : `OTHER:${String(e)}`));

describe("TD-M8-30 — pengaman DB (koneksi nyata, DB sintetis saja)", () => {
  it("identitas koneksi DB uji aktual cocok dengan cluster lokal repositori", async () => {
    const t = parseLocalTarget(TEST_URL, "TEST_DATABASE_URL");
    const c = await connectTarget(t);
    try {
      const row = (await c.query(IDENTITY_SQL)).rows[0]!;
      expect(row.database).toBe(t.database);
      expect(row.schema).toBe("public");
      expect(Number(row.port)).toBe(5442);
      expect(row.system_identifier).toBe(readLocalClusterId());
    } finally {
      await c.end();
    }
  });

  it("alias/proxy: target allowlist tetapi koneksi aktual ke DB lain → IDENTITY_MISMATCH, tanpa DROP/CREATE/Prisma", async () => {
    const log: string[] = [];
    let prisma = 0;
    const deps = { ...defaultResetDeps(), connect: (_t: DbTarget) => readOnlyClient("absen_m6pdf_test", log), runPrisma: () => void prisma++ };
    expect(await code(resetTestDatabase({ deps }))).toBe("IDENTITY_MISMATCH");
    expect(log.filter((s) => /drop|create/i.test(s))).toEqual([]);
    expect(prisma).toBe(0);
  });

  it("cluster berbeda (system_identifier tidak cocok) → ditolak sebelum mutasi", async () => {
    const log: string[] = [];
    const deps = { ...defaultResetDeps(), clusterId: () => "1", connect: (t: DbTarget) => readOnlyClient(t.database, log), runPrisma: () => undefined };
    expect(await code(resetTestDatabase({ deps }))).toBe("IDENTITY_MISMATCH");
    expect(log.filter((s) => /drop|create/i.test(s))).toEqual([]);
  });

  it("truncateEvidence memeriksa DB yang BENAR-BENAR terhubung: salinan sintetis dipertahankan ditolak tanpa TRUNCATE", async () => {
    const log: string[] = [];
    const ro = await readOnlyClient("absen_m61load_restore_m8c", log);
    const executed: string[] = [];
    const fakePrisma = {
      $transaction: async (fn: (tx: unknown) => Promise<void>) =>
        fn({
          $queryRawUnsafe: async (sql: string) => (await ro.query(sql)).rows,
          $executeRawUnsafe: async (sql: string) => {
            executed.push(sql);
            throw new Error("DIBLOKIR UJI");
          },
        }),
    };
    try {
      await expect(truncateEvidence(fakePrisma as never)).rejects.toMatchObject({ code: "TARGET_NOT_ALLOWLISTED" });
    } finally {
      await ro.end();
    }
    expect(executed).toEqual([]);
    expect(log).toEqual([IDENTITY_SQL]);
  });

  it("db:deploy --status & tanpa tertunda pada DB uji: hanya baca, tanpa proses anak", async () => {
    const lines: string[] = [];
    let prisma = 0;
    const deps: DeployDeps = { ...realDeployDeps(process.cwd(), connectTarget, () => void prisma++, () => readLocalClusterId()), env: { DATABASE_URL: TEST_URL }, log: (l) => lines.push(l) };
    expect(await code(runDeploy(["--status"], deps))).toBe("OK");
    expect(await code(runDeploy([], deps))).toBe("OK");
    expect(prisma).toBe(0);
    expect(lines.join("\n")).toMatch(/0 tertunda/);
    expect(lines.join("\n")).not.toMatch(/absen_app|:\/\//);
  });
});
