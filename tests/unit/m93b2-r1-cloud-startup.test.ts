/**
 * M9.3B.2-R1 (WP-3D) — Verifikasi menyeluruh startup preflight cloud (`appDb: true`),
 * TLS guard, dan kegagalan gagal-tertutup (fail-closed) tanpa melemahkan guard produksi.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { EXPECTED_MIGRATIONS, REQUIRED_COLUMNS } from "@/shared/startup/expected-schema";

const ENV_KEYS = [
  "ABSEN_DEPLOY_TARGET",
  "APP_BASE_URL",
  "DATABASE_URL",
  "PDF_ENGINE",
  "ABSEN_CLIENT_IP_HEADER",
  "NEXT_RUNTIME",
] as const;

let saved: Record<string, string | undefined> = {};

function saveAndSetEnv(overrides: Record<string, string | undefined>) {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  vi.resetModules();
}

afterEach(async () => {
  const { setDbForTesting } = await import("@/shared/db");
  setDbForTesting(undefined);
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  saved = {};
  vi.resetModules();
  vi.restoreAllMocks();
});

const VALID_CLOUD_ENV = {
  ABSEN_DEPLOY_TARGET: "cloud",
  APP_BASE_URL: "https://absen-digital-staging.netlify.app",
  DATABASE_URL: "postgresql://absen_app:rahasia-uji@ep-x-pooler.ap-southeast-1.aws.neon.tech/absen_staging?sslmode=verify-full",
  PDF_ENGINE: "unavailable",
  ABSEN_CLIENT_IP_HEADER: "x-nf-client-connection-ip",
};

describe("WP-3D — Startup preflight cloud (appDb: true) & fail-closed", () => {
  it("menggunakan pool aplikasi `db()` pada appDb: true dan lulus ketika skema & migrasi lengkap", async () => {
    saveAndSetEnv(VALID_CLOUD_ENV);
    const { setDbForTesting } = await import("@/shared/db");
    const { runStartupPreflight } = await import("@/shared/startup/preflight");

    const queryMock = vi.fn(async (sql: string) => {
      if (sql.includes("to_regclass")) return [{ ok: true }];
      if (sql.includes("_prisma_migrations")) {
        return EXPECTED_MIGRATIONS.map((name) => ({ name, finished: true, rolled: false }));
      }
      if (sql.includes("information_schema.columns")) {
        return REQUIRED_COLUMNS.map(([table_name, column_name]) => ({ table_name, column_name }));
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    });
    setDbForTesting({ $queryRawUnsafe: queryMock } as never);

    const res = await runStartupPreflight({ appDb: true });
    expect(res.ok).toBe(true);
    expect(res.problems).toEqual([]);
    expect(res.applied).toBe(EXPECTED_MIGRATIONS.length);
    expect(queryMock).toHaveBeenCalledTimes(3);
  });

  it("DB tidak terjangkau lewat appDb: true → DB_UNREACHABLE (fail-closed, tidak mencetak rahasia)", async () => {
    saveAndSetEnv(VALID_CLOUD_ENV);
    const { setDbForTesting } = await import("@/shared/db");
    const { runStartupPreflight } = await import("@/shared/startup/preflight");

    setDbForTesting({
      $queryRawUnsafe: vi.fn(async () => {
        throw new Error("connect ECONNREFUSED ep-x-pooler.ap-southeast-1.aws.neon.tech");
      }),
    } as never);

    const res = await runStartupPreflight({ appDb: true });
    expect(res.ok).toBe(false);
    expect(res.problems.map((p) => p.code)).toEqual(["DB_UNREACHABLE"]);
    expect(JSON.stringify(res)).not.toContain("rahasia-uji");
  });

  it("konfigurasi cloud tidak valid (APP_BASE_URL http / PDF_ENGINE local / DB tanpa TLS / uselibpqcompat) → ENV fail-closed", async () => {
    for (const bad of [
      { ...VALID_CLOUD_ENV, APP_BASE_URL: "http://absen-staging.netlify.app" },
      { ...VALID_CLOUD_ENV, PDF_ENGINE: "local" },
      { ...VALID_CLOUD_ENV, DATABASE_URL: "postgresql://u:rahasia-uji@ep-x.neon.tech/db?sslmode=disable" },
      { ...VALID_CLOUD_ENV, DATABASE_URL: "postgresql://u:rahasia-uji@ep-x.neon.tech/db?sslmode=require&uselibpqcompat=true" },
    ]) {
      saveAndSetEnv(bad);
      const { runStartupPreflight } = await import("@/shared/startup/preflight");
      const r = await runStartupPreflight({ appDb: true });
      expect(r.ok).toBe(false);
      expect(r.problems[0]!.code).toBe("ENV");
      expect(JSON.stringify(r)).not.toContain("rahasia-uji");
    }
  });

  it("migrasi belum lengkap (SCHEMA_BEHIND), kolom wajib hilang (SCHEMA_INCOMPLETE), dan tabel migrasi hilang (DB_NOT_INITIALIZED)", async () => {
    saveAndSetEnv(VALID_CLOUD_ENV);
    const { setDbForTesting } = await import("@/shared/db");
    const { runStartupPreflight } = await import("@/shared/startup/preflight");

    // 1. Belum diinisialisasi
    setDbForTesting({ $queryRawUnsafe: vi.fn(async () => [{ ok: false }]) } as never);
    const rInit = await runStartupPreflight({ appDb: true });
    expect(rInit.ok).toBe(false);
    expect(rInit.problems.map((p) => p.code)).toEqual(["DB_NOT_INITIALIZED"]);

    // 2. Migrasi tertinggal
    setDbForTesting({
      $queryRawUnsafe: vi.fn(async (sql: string) => {
        if (sql.includes("to_regclass")) return [{ ok: true }];
        return EXPECTED_MIGRATIONS.slice(0, -1).map((name) => ({ name, finished: true, rolled: false }));
      }),
    } as never);
    const rBehind = await runStartupPreflight({ appDb: true });
    expect(rBehind.ok).toBe(false);
    expect(rBehind.problems.map((p) => p.code)).toEqual(["SCHEMA_BEHIND"]);

    // 3. Kolom wajib hilang
    setDbForTesting({
      $queryRawUnsafe: vi.fn(async (sql: string) => {
        if (sql.includes("to_regclass")) return [{ ok: true }];
        if (sql.includes("_prisma_migrations")) return EXPECTED_MIGRATIONS.map((name) => ({ name, finished: true, rolled: false }));
        return REQUIRED_COLUMNS.slice(1).map(([table_name, column_name]) => ({ table_name, column_name }));
      }),
    } as never);
    const rCol = await runStartupPreflight({ appDb: true });
    expect(rCol.ok).toBe(false);
    expect(rCol.problems.map((p) => p.code)).toEqual(["SCHEMA_INCOMPLETE"]);
  });

  it("hak akses role DB kurang (permission denied pada _prisma_migrations) tetap gagal-tertutup (tidak pernah ok: true)", async () => {
    saveAndSetEnv(VALID_CLOUD_ENV);
    const { setDbForTesting } = await import("@/shared/db");
    const { runStartupPreflight } = await import("@/shared/startup/preflight");

    setDbForTesting({
      $queryRawUnsafe: vi.fn(async (sql: string) => {
        if (sql.includes("to_regclass")) return [{ ok: true }];
        throw new Error('permission denied for table "_prisma_migrations"');
      }),
    } as never);

    await expect(runStartupPreflight({ appDb: true })).rejects.toThrow(/permission denied/i);
  });

  it("instrumentation register() pada target cloud melempar galat (reject, bukan process.exit) saat preflight gagal", async () => {
    saveAndSetEnv({ ...VALID_CLOUD_ENV, NEXT_RUNTIME: "nodejs" });
    const { setDbForTesting } = await import("@/shared/db");
    setDbForTesting({
      $queryRawUnsafe: vi.fn(async () => {
        throw new Error("DB down");
      }),
    } as never);
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {
      throw new Error("process.exit tidak boleh dipanggil di target cloud");
    }) as never);

    const { register } = await import("@/instrumentation");
    await expect(register()).rejects.toThrow(/Pemeriksaan awal gagal/);
    expect(exitSpy).not.toHaveBeenCalled();
  });
});
