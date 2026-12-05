/**
 * TD-M8-30 (M8 Final Closure) — pengaman DB tooling. Seluruh uji memakai mock/spy: TIDAK ada koneksi ke DB mana pun,
 * dan setiap kasus penolakan membuktikan operasi mutasi (DROP/CREATE/Prisma) tidak pernah dipanggil.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  assertIdentity,
  assertResetAllowed,
  assertSelfManagedTestDatabase,
  childEnvFor,
  DbGuardError,
  DISPOSABLE_RESET_DATABASES,
  parseLocalTarget,
  prismaArgs,
  PROTECTED_DATABASES,
  redactSecrets,
  UAT_DATABASE,
} from "../../scripts/lib/db-guard";
import { type ApprovalContext, classifyDeployTarget, computeMigrationState, type DeployDeps, parseDeployArgs, runDeploy, validateApproval } from "../../scripts/lib/db-deploy-plan";
import { type GuardClient, resetTestDatabase, type ResetDeps } from "../../scripts/reset-test-db";

const ROOT = process.cwd();
const CID = "7714308984861938892";
const url = (db: string, rest = "?schema=public", host = "127.0.0.1", port = "5442") => `postgresql://absen_app:s3cr%40t@${host}:${port}/${db}${rest}`;
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e instanceof DbGuardError ? e.code : `OTHER:${String(e)}`;
  }
  return "OK";
};
const acode = async (p: Promise<unknown>) => p.then(() => "OK", (e: unknown) => (e instanceof DbGuardError ? e.code : `OTHER:${String(e)}`));
const ident = (database: string, over: Record<string, unknown> = {}) => ({ database, schema: "public", port: 5442, addr: "127.0.0.1", system_identifier: CID, ...over });

describe("parseLocalTarget — kanonisasi & penolakan URL", () => {
  it("menerima URL lokal sah dan membangun URL kanonis tanpa parameter lain", () => {
    const t = parseLocalTarget(url("absen_test"), "X");
    expect(t).toMatchObject({ host: "127.0.0.1", port: 5442, database: "absen_test", schema: "public", user: "absen_app", password: "s3cr@t" });
    expect(t.url).toBe("postgresql://absen_app:s3cr%40t@127.0.0.1:5442/absen_test?schema=public");
    expect(Object.isFrozen(t)).toBe(true);
    expect(parseLocalTarget(url("absen_test", "?schema=public", "localhost"), "X").host).toBe("localhost");
    expect(parseLocalTarget(url("absen_test", "?schema=public", "[::1]"), "X").host).toBe("::1");
  });
  it.each([
    ["kosong", "", "TARGET_EMPTY"],
    ["spasi", "   ", "TARGET_EMPTY"],
    ["spasi di akhir", `${url("absen_test")} `, "TARGET_AMBIGUOUS"],
    ["bukan URL", "absen_test", "TARGET_INVALID"],
    ["protokol lain", url("absen_test").replace("postgresql:", "mysql:"), "TARGET_PROTOCOL"],
    ["fragmen", `${url("absen_test")}#x`, "TARGET_AMBIGUOUS"],
    ["host LAN", url("absen_test", "?schema=public", "192.168.1.50"), "TARGET_HOST"],
    ["host 0.0.0.0", url("absen_test", "?schema=public", "0.0.0.0"), "TARGET_HOST"],
    ["host mirip", url("absen_test", "?schema=public", "localhost.evil.example"), "TARGET_HOST"],
    ["port 5432", url("absen_test", "?schema=public", "127.0.0.1", "5432"), "TARGET_PORT"],
    ["tanpa port", "postgresql://absen_app:x@127.0.0.1/absen_test?schema=public", "TARGET_PORT"],
    ["?host= menimpa host (pg)", url("absen_test", "?schema=public&host=10.0.0.1"), "TARGET_PARAM"],
    ["?port= menimpa port (pg)", url("absen_test", "?schema=public&port=5432"), "TARGET_PARAM"],
    ["?database= alias", url("absen_test", "?schema=public&database=absen_dev"), "TARGET_PARAM"],
    ["?options= search_path", url("absen_test", "?schema=public&options=-c%20search_path%3Dx"), "TARGET_PARAM"],
    ["schema lain", url("absen_test", "?schema=other"), "TARGET_PARAM"],
    ["schema ganda", url("absen_test", "?schema=public&schema=public"), "TARGET_PARAM"],
    ["tanpa schema", url("absen_test", ""), "TARGET_PARAM"],
    ["percent-encoding nama", url("absen%5Ftest"), "TARGET_NAME"],
    ["percent-encoding menyamarkan absen_dev", url("absen%5Fdev"), "TARGET_NAME"],
    ["huruf besar", url("ABSEN_TEST"), "TARGET_NAME"],
    ["dua segmen", url("absen_test/x"), "TARGET_NAME"],
    ["tanpa nama", url(""), "TARGET_NAME"],
    ["tanpa pengguna", "postgresql://127.0.0.1:5442/absen_test?schema=public", "TARGET_USER"],
  ])("menolak %s", (_n, raw, expected) => {
    expect(code(() => parseLocalTarget(raw, "TEST_DATABASE_URL"))).toBe(expected);
  });
  it("menolak undefined dan tidak pernah memuat kredensial di pesan galat", () => {
    expect(code(() => parseLocalTarget(undefined, "TEST_DATABASE_URL"))).toBe("TARGET_EMPTY");
    try {
      parseLocalTarget(url("absen_test", "?schema=public&host=10.0.0.1"), "TEST_DATABASE_URL");
    } catch (e) {
      expect(String((e as Error).message)).not.toMatch(/s3cr|absen_app/);
    }
  });
});

describe("assertResetAllowed — allowlist nama eksak", () => {
  it("menerima hanya DB sintetis sekali pakai pada allowlist", () => {
    for (const d of DISPOSABLE_RESET_DATABASES) expect(code(() => assertResetAllowed(d))).toBe("OK");
  });
  it.each(["absen_dev", "absen_restore_m8fg", "absen_restore_m8fv", "absen_restore_m8c", "absen_restore_cutover", "postgres", "template1"])("menolak DB dilindungi %s", (d) => {
    expect(code(() => assertResetAllowed(d))).toBe("TARGET_PROTECTED");
    expect(code(() => assertResetAllowed(d, { uatConfirmation: d }))).toBe("TARGET_PROTECTED");
  });
  it.each(["absen_dev_test", "absen_test2", "xabsen_test", "absen_restore_m8fg_test", "absen_m61load_restore_m8c", "absen_m61load_restore_m8fv", "absen_m61load_restore_m8r", "absen_preflight_test", "absen_restore_check", "absen_lain_test"])(
    "menolak nama mirip/tak dikenal %s (akhiran _test tidak cukup)",
    (d) => {
      expect(code(() => assertResetAllowed(d))).toBe("TARGET_NOT_ALLOWLISTED");
    },
  );
  it("DB UAT hanya dengan konfirmasi nama eksak", () => {
    expect(code(() => assertResetAllowed(UAT_DATABASE))).toBe("UAT_CONFIRMATION_REQUIRED");
    expect(code(() => assertResetAllowed(UAT_DATABASE, { uatConfirmation: "ya" }))).toBe("UAT_CONFIRMATION_REQUIRED");
    expect(code(() => assertResetAllowed(UAT_DATABASE, { uatConfirmation: "absen_m8uat_test " }))).toBe("UAT_CONFIRMATION_REQUIRED");
    expect(code(() => assertResetAllowed(UAT_DATABASE, { uatConfirmation: UAT_DATABASE }))).toBe("OK");
  });
  it("allowlist tidak beririsan dengan daftar terlindungi & DB sementara milik uji", () => {
    for (const d of DISPOSABLE_RESET_DATABASES) expect(PROTECTED_DATABASES).not.toContain(d);
    expect(code(() => assertSelfManagedTestDatabase("absen_preflight_test"))).toBe("OK");
    expect(code(() => assertSelfManagedTestDatabase("absen_dev"))).toBe("TARGET_NOT_ALLOWLISTED");
    expect(code(() => assertSelfManagedTestDatabase("absen_test"))).toBe("TARGET_NOT_ALLOWLISTED");
  });
});

describe("assertIdentity — identitas koneksi aktual", () => {
  const t = { database: "absen_test", schema: "public" };
  it("menerima identitas cocok (IPv4/IPv6 loopback)", () => {
    expect(code(() => assertIdentity(ident("absen_test"), t, CID))).toBe("OK");
    expect(code(() => assertIdentity(ident("absen_test", { addr: "::1" }), t, CID))).toBe("OK");
  });
  it.each([
    ["database berbeda (alias/override)", ident("absen_dev")],
    ["schema berbeda", ident("absen_test", { schema: "x" })],
    ["schema null", ident("absen_test", { schema: null })],
    ["port berbeda", ident("absen_test", { port: 5432 })],
    ["alamat non-loopback", ident("absen_test", { addr: "192.168.1.50" })],
    ["soket unix (alamat null)", ident("absen_test", { addr: null })],
    ["cluster berbeda", ident("absen_test", { system_identifier: "1" })],
    ["cluster tak terbaca", ident("absen_test", { system_identifier: null })],
  ])("menolak %s", (_n, actual) => {
    expect(code(() => assertIdentity(actual, t, CID))).toBe("IDENTITY_MISMATCH");
  });
  it("menolak bila identitas tidak tersedia", () => {
    expect(code(() => assertIdentity(undefined, t, CID))).toBe("IDENTITY_UNAVAILABLE");
  });
});

describe("Proses anak — env minimal beku & argumen tetap", () => {
  it("hanya meneruskan variabel sistem + DATABASE_URL kanonis; env yang bertentangan dibuang", () => {
    const t = parseLocalTarget(url("absen_test"), "X");
    const env = childEnvFor(t, {
      PATH: "/bin",
      SystemRoot: "C:\\Windows",
      DATABASE_URL: url("absen_dev"),
      TEST_DATABASE_URL: url("absen_dev"),
      DIRECT_URL: url("absen_dev"),
      SHADOW_DATABASE_URL: url("absen_dev"),
      PGHOST: "10.0.0.1",
      PGDATABASE: "absen_dev",
      PGOPTIONS: "-c search_path=x",
      NODE_OPTIONS: "--require evil.js",
      PRISMA_SCHEMA_ENGINE_BINARY: "evil",
      DOTENV_CONFIG_OVERRIDE: "true",
    });
    expect(Object.keys(env).sort()).toEqual(["CHECKPOINT_DISABLE", "DATABASE_URL", "PATH", "PRISMA_HIDE_UPDATE_MESSAGE", "SystemRoot"]);
    expect(env.DATABASE_URL).toBe(t.url);
    expect(Object.isFrozen(env)).toBe(true);
    expect(() => {
      (env as Record<string, string>).DATABASE_URL = "x";
    }).toThrow();
  });
  it("argumen Prisma tetap (migrate deploy + --config repositori), subperintah lain ditolak", () => {
    expect(prismaArgs(ROOT, "deploy").slice(1)).toEqual(["migrate", "deploy", "--config", path.join(ROOT, "prisma.config.ts")]);
    expect(code(() => prismaArgs(ROOT, "reset" as "deploy"))).toBe("COMMAND_NOT_ALLOWED");
  });
  it("redactSecrets menyembunyikan kredensial", () => {
    expect(redactSecrets(`gagal ${url("absen_test")} PASSWORD=abc`)).toBe("gagal postgresql://***@127.0.0.1:5442/absen_test?schema=public PASSWORD=***");
  });
});

/** Klien palsu yang mencatat setiap SQL; identitas dapat diatur per uji. */
function fakeReset(identity: Record<string, unknown> | undefined, opts: { applied?: number; clusterId?: () => string } = {}) {
  const sql: string[] = [];
  const runPrisma = vi.fn();
  const connect = vi.fn(
    async (): Promise<GuardClient> => ({
      query: async (q: string) => {
        sql.push(q);
        if (q.startsWith("select current_database()")) return { rows: identity ? [identity] : [] };
        if (q.includes("_prisma_migrations")) return { rows: [{ n: opts.applied ?? 14 }] };
        return { rows: [] };
      },
      end: async () => undefined,
    }),
  );
  const deps: ResetDeps = { root: ROOT, clusterId: opts.clusterId ?? (() => CID), connect, runPrisma };
  const destructive = () => sql.filter((q) => /DROP|CREATE|TRUNCATE/i.test(q));
  return { deps, sql, runPrisma, connect, destructive };
}

async function withTestUrl<T>(value: string | undefined, fn: () => Promise<T>): Promise<T> {
  const prev = process.env.TEST_DATABASE_URL;
  if (value === undefined) delete process.env.TEST_DATABASE_URL;
  else process.env.TEST_DATABASE_URL = value;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.TEST_DATABASE_URL;
    else process.env.TEST_DATABASE_URL = prev;
  }
}

describe("resetTestDatabase — operasi mutasi tidak pernah dipanggil saat ditolak", () => {
  it("jalur sah: verifikasi identitas → DROP/CREATE pada koneksi yang sama → Prisma (env kanonis) → verifikasi ulang", async () => {
    const f = fakeReset(ident("absen_m8fc_test"));
    expect(await withTestUrl(url("absen_m8fc_test"), () => resetTestDatabase({ deps: f.deps }))).toBe("absen_m8fc_test");
    expect(f.connect).toHaveBeenCalledTimes(1);
    expect(f.sql[0]).toMatch(/^select current_database\(\)/);
    expect(f.sql.slice(1, 3)).toEqual(["DROP SCHEMA IF EXISTS public CASCADE", "CREATE SCHEMA public"]);
    expect(f.runPrisma).toHaveBeenCalledTimes(1);
    const [args, env] = f.runPrisma.mock.calls[0]!;
    expect(args.slice(1, 3)).toEqual(["migrate", "deploy"]);
    expect(env.DATABASE_URL).toBe("postgresql://absen_app:s3cr%40t@127.0.0.1:5442/absen_m8fc_test?schema=public");
  });

  it.each([
    ["absen_dev", url("absen_dev"), "TARGET_PROTECTED"],
    ["salinan aktual m8fg", url("absen_restore_m8fg"), "TARGET_PROTECTED"],
    ["salinan aktual cutover", url("absen_restore_cutover"), "TARGET_PROTECTED"],
    ["UAT tanpa konfirmasi", url("absen_m8uat_test"), "UAT_CONFIRMATION_REQUIRED"],
    ["nama mirip", url("absen_dev_test"), "TARGET_NOT_ALLOWLISTED"],
    ["salinan sintetis dipertahankan", url("absen_m61load_restore_m8fv"), "TARGET_NOT_ALLOWLISTED"],
    ["host override", url("absen_test", "?schema=public&host=10.0.0.1"), "TARGET_PARAM"],
    ["host LAN", url("absen_test", "?schema=public", "192.168.1.50"), "TARGET_HOST"],
    ["kosong", "", "TARGET_EMPTY"],
    ["tidak diset", undefined, "TARGET_EMPTY"],
  ])("menolak %s SEBELUM koneksi", async (_n, raw, expected) => {
    const f = fakeReset(ident("absen_test"));
    expect(await withTestUrl(raw, () => acode(resetTestDatabase({ deps: f.deps })))).toBe(expected);
    expect(f.connect).not.toHaveBeenCalled();
    expect(f.runPrisma).not.toHaveBeenCalled();
  });

  it.each([
    ["DB aktual di balik nama allowlist (alias/proxy)", ident("absen_dev")],
    ["cluster lain di port yang sama", ident("absen_test", { system_identifier: "42" })],
    ["schema dialihkan (PGOPTIONS)", ident("absen_test", { schema: "x" })],
    ["identitas tidak terbaca", undefined],
  ])("menolak identitas tidak cocok: %s — tanpa DROP/CREATE/Prisma", async (_n, actual) => {
    const f = fakeReset(actual);
    expect(await withTestUrl(url("absen_test"), () => acode(resetTestDatabase({ deps: f.deps })))).toMatch(/IDENTITY_/);
    expect(f.destructive()).toEqual([]);
    expect(f.runPrisma).not.toHaveBeenCalled();
  });

  it("menolak bila identitas cluster lokal tidak dapat dibaca — tanpa koneksi", async () => {
    const f = fakeReset(ident("absen_test"), {
      clusterId: () => {
        throw new DbGuardError("CLUSTER_ID_UNAVAILABLE", "x");
      },
    });
    expect(await withTestUrl(url("absen_test"), () => acode(resetTestDatabase({ deps: f.deps })))).toBe("CLUSTER_ID_UNAVAILABLE");
    expect(f.connect).not.toHaveBeenCalled();
  });

  it("UAT dengan konfirmasi eksak diterima; verifikasi pascareset gagal bila migrasi tidak tercatat", async () => {
    const ok = fakeReset(ident("absen_m8uat_test"));
    expect(await withTestUrl(url("absen_m8uat_test"), () => resetTestDatabase({ uatConfirmation: "absen_m8uat_test", deps: ok.deps }))).toBe("absen_m8uat_test");
    const bad = fakeReset(ident("absen_test"), { applied: 0 });
    expect(await withTestUrl(url("absen_test"), () => acode(resetTestDatabase({ deps: bad.deps })))).toBe("POSTCHECK_FAILED");
  });
});

describe("Jalur migrasi terkendali (db:deploy)", () => {
  const D = ["20261201_a", "20261202_b", "20261203_c"];
  const row = (n: string, f: Date | null = new Date("2026-12-05T00:41:41Z"), r: Date | null = null) => ({ migration_name: n, finished_at: f, rolled_back_at: r });

  it("computeMigrationState: tertunda, gagal, tidak dikenal, waktu terakhir", () => {
    const s = computeMigrationState(D, [row("20261201_a"), row("20261202_b", null), row("20261299_x")]);
    expect(s).toMatchObject({ applied: ["20261201_a", "20261299_x"], failed: ["20261202_b"], unknown: ["20261299_x"], pending: ["20261202_b", "20261203_c"] });
    expect(computeMigrationState(D, [row("20261201_a", new Date(), new Date())]).pending).toEqual(D);
  });

  it("klasifikasi target deploy", () => {
    expect(classifyDeployTarget("absen_m8fc_test")).toBe("DISPOSABLE");
    expect(classifyDeployTarget("absen_dev")).toBe("APPROVAL");
    expect(classifyDeployTarget("absen_m8uat_test")).toBe("APPROVAL");
    expect(code(() => classifyDeployTarget("absen_restore_m8fg"))).toBe("TARGET_PROTECTED");
    expect(code(() => classifyDeployTarget("absen_m61load_restore_m8c"))).toBe("TARGET_NOT_ALLOWLISTED");
  });

  it("argumen: hanya kosong, --status, --persetujuan <berkas>", () => {
    expect(parseDeployArgs([])).toEqual({ statusOnly: false, approvalPath: null });
    expect(parseDeployArgs(["--status"])).toEqual({ statusOnly: true, approvalPath: null });
    expect(parseDeployArgs(["--persetujuan", "var/ops/a.json"])).toEqual({ statusOnly: false, approvalPath: "var/ops/a.json" });
    for (const a of [["--force"], ["--persetujuan"], ["--persetujuan", "--force"], ["--status", "x"], ["--skip-guard"]]) expect(code(() => parseDeployArgs(a))).toBe("ARG_INVALID");
  });

  const NOW = new Date("2026-12-06T02:00:00Z");
  const BACKUP_MTIME = new Date("2026-12-06T01:00:00Z");
  const SHA = "a".repeat(64);
  const goodApproval = () => ({
    database: "absen_dev",
    migrations: ["20261203_c"],
    otorisasiPO: "DEC-999 izin migrasi uji",
    jendelaPemeliharaan: { mulai: "2026-12-06T08:30:00+07:00", selesai: "2026-12-06T10:00:00+07:00" },
    cadangan: { berkas: "var/backup/absen_dev_pre_x.dump", sha256: SHA },
    ujiPulih: { database: "absen_restore_x", diverifikasiPada: "2026-12-06T08:45:00+07:00" },
    rencanaPemulihan: "docs/operasional/PANDUAN_OPERASIONAL.md",
  });
  const ctx = (over: Partial<ApprovalContext> = {}): ApprovalContext => ({
    root: ROOT,
    now: NOW,
    database: "absen_dev",
    pending: ["20261203_c"],
    liveApplied: ["20261201_a", "20261202_b"],
    lastFinishedAt: new Date("2026-12-05T00:41:41Z"),
    fileInfo: (p) => (p.endsWith(".md") ? { exists: true, mtime: BACKUP_MTIME, sha256: null } : { exists: true, mtime: BACKUP_MTIME, sha256: SHA }),
    restoreApplied: async (db) => (db === "absen_restore_x" ? ["20261202_b", "20261201_a"] : null),
    ...over,
  });

  it("persetujuan lengkap & terverifikasi diterima", async () => {
    expect(await acode(validateApproval(goodApproval(), ctx()))).toBe("OK");
  });

  type Mut = (a: ReturnType<typeof goodApproval>) => unknown;
  it.each<[string, Mut, string]>([
    ["bukan objek", () => "ya", "APPROVAL_INVALID"],
    ["database lain", (a) => ({ ...a, database: "absen_m8uat_test" }), "APPROVAL_DB_MISMATCH"],
    ["migrasi tidak sama", (a) => ({ ...a, migrations: ["20261203_c", "20261204_d"] }), "APPROVAL_MIGRATIONS_MISMATCH"],
    ["migrasi kosong", (a) => ({ ...a, migrations: [] }), "APPROVAL_MIGRATIONS_MISMATCH"],
    ["tanpa nomor DEC", (a) => ({ ...a, otorisasiPO: "disetujui PO" }), "APPROVAL_PO_MISSING"],
    ["jendela di masa depan", (a) => ({ ...a, jendelaPemeliharaan: { mulai: "2026-12-07T08:00:00+07:00", selesai: "2026-12-07T09:00:00+07:00" } }), "APPROVAL_WINDOW"],
    ["jendela > 6 jam", (a) => ({ ...a, jendelaPemeliharaan: { mulai: "2026-12-06T01:00:00+07:00", selesai: "2026-12-06T12:00:00+07:00" } }), "APPROVAL_WINDOW"],
    ["jendela tanpa zona waktu", (a) => ({ ...a, jendelaPemeliharaan: { mulai: "2026-12-06T08:30:00", selesai: "2026-12-06T10:00:00" } }), "APPROVAL_WINDOW"],
    ["cadangan di luar var/backup", (a) => ({ ...a, cadangan: { ...a.cadangan, berkas: "var/backup/../x.dump" } }), "APPROVAL_BACKUP"],
    ["cadangan jalur absolut", (a) => ({ ...a, cadangan: { ...a.cadangan, berkas: "D:/x/absen.dump" } }), "APPROVAL_BACKUP"],
    ["SHA salah", (a) => ({ ...a, cadangan: { ...a.cadangan, sha256: "b".repeat(64) } }), "APPROVAL_BACKUP"],
    ["SHA format salah", (a) => ({ ...a, cadangan: { ...a.cadangan, sha256: "abc" } }), "APPROVAL_BACKUP"],
    ["uji pulih = target", (a) => ({ ...a, ujiPulih: { ...a.ujiPulih, database: "absen_dev" } }), "APPROVAL_RESTORE"],
    ["uji pulih tidak ada", (a) => ({ ...a, ujiPulih: { ...a.ujiPulih, database: "absen_restore_y" } }), "APPROVAL_RESTORE"],
    ["uji pulih sebelum cadangan", (a) => ({ ...a, ujiPulih: { ...a.ujiPulih, diverifikasiPada: "2026-12-06T07:00:00+07:00" } }), "APPROVAL_RESTORE"],
    ["rencana pemulihan di luar docs", (a) => ({ ...a, rencanaPemulihan: "README.md" }), "APPROVAL_RECOVERY"],
  ])("menolak: %s", async (_n, mut, expected) => {
    expect(await acode(validateApproval(mut(goodApproval()), ctx()))).toBe(expected);
  });

  it.each<[string, Partial<ApprovalContext>, string]>([
    ["berkas cadangan hilang", { fileInfo: () => ({ exists: false, mtime: null, sha256: null }) }, "APPROVAL_BACKUP"],
    ["di luar jendela pemeliharaan", { now: new Date("2026-12-07T02:00:00Z") }, "APPROVAL_WINDOW"],
    ["cadangan > 24 jam", { fileInfo: () => ({ exists: true, mtime: new Date("2026-12-05T00:50:00Z"), sha256: SHA }) }, "APPROVAL_BACKUP"],
    ["cadangan lebih lama dari migrasi terakhir", { lastFinishedAt: new Date("2026-12-06T01:30:00Z") }, "APPROVAL_BACKUP"],
    ["riwayat migrasi uji pulih berbeda", { restoreApplied: async () => ["20261201_a"] }, "APPROVAL_RESTORE"],
  ])("menolak konteks: %s", async (_n, over, expected) => {
    expect(await acode(validateApproval(goodApproval(), ctx(over)))).toBe(expected);
  });

  /** Dependensi palsu runDeploy: DB per nama, Prisma spy, port. */
  function fakeDeploy(opts: { db: string; disk: string[]; rows: ReturnType<typeof row>[]; port?: boolean; approval?: unknown; identityOverride?: Record<string, unknown>; afterRows?: ReturnType<typeof row>[] }) {
    const runPrisma = vi.fn();
    const sqlLog: string[] = [];
    let deployed = false;
    const deps: DeployDeps = {
      root: ROOT,
      env: { DATABASE_URL: url(opts.db) },
      now: () => NOW,
      clusterId: () => CID,
      connect: async (t) => ({
        query: async (q: string) => {
          sqlLog.push(q);
          if (q.startsWith("select current_database()")) return { rows: [opts.identityOverride ?? ident(t.database)] };
          if (q.includes("to_regclass")) return { rows: [{ ok: true }] };
          if (q.includes("_prisma_migrations")) return { rows: deployed && opts.afterRows ? opts.afterRows : opts.rows };
          return { rows: [] };
        },
        end: async () => undefined,
      }),
      migrationDirs: () => opts.disk,
      fileInfo: () => ({ exists: true, mtime: BACKUP_MTIME, sha256: SHA }),
      readApproval: () => opts.approval,
      portInUse: async () => opts.port ?? false,
      runPrisma: (...a) => {
        deployed = true;
        runPrisma(...a);
      },
      log: () => undefined,
    };
    return { deps, runPrisma, sqlLog };
  }

  it("status & tanpa tertunda: sesi READ-ONLY, tanpa proses anak (termasuk absen_dev)", async () => {
    const f = fakeDeploy({ db: "absen_dev", disk: D, rows: D.map((n) => row(n)) });
    expect(await acode(runDeploy([], f.deps))).toBe("OK");
    expect(f.sqlLog[0]).toBe("SET default_transaction_read_only = on");
    expect(f.sqlLog.some((q) => /DROP|CREATE|INSERT|UPDATE|DELETE|TRUNCATE/i.test(q))).toBe(false);
    expect(f.runPrisma).not.toHaveBeenCalled();
    const g = fakeDeploy({ db: "absen_dev", disk: D, rows: [row(D[0]!)] });
    expect(await acode(runDeploy(["--status"], g.deps))).toBe("OK");
    expect(g.runPrisma).not.toHaveBeenCalled();
  });

  it.each<[string, Parameters<typeof fakeDeploy>[0], string[], string]>([
    ["absen_dev tanpa persetujuan", { db: "absen_dev", disk: D, rows: [row(D[0]!), row(D[1]!)] }, [], "APPROVAL_REQUIRED"],
    ["absen_dev saat server :3100 berjalan", { db: "absen_dev", disk: D, rows: [row(D[0]!), row(D[1]!)], port: true }, ["--persetujuan", "var/ops/a.json"], "SERVER_RUNNING"],
    ["absen_dev persetujuan tidak lengkap", { db: "absen_dev", disk: D, rows: [row(D[0]!), row(D[1]!)], approval: { database: "absen_dev" } }, ["--persetujuan", "var/ops/a.json"], "APPROVAL_MIGRATIONS_MISMATCH"],
    ["UAT tanpa persetujuan", { db: "absen_m8uat_test", disk: D, rows: [row(D[0]!)] }, [], "APPROVAL_REQUIRED"],
    ["salinan data aktual", { db: "absen_restore_m8fg", disk: D, rows: [row(D[0]!)] }, [], "TARGET_PROTECTED"],
    ["DB tak dikenal", { db: "absen_lain", disk: D, rows: [row(D[0]!)] }, [], "TARGET_NOT_ALLOWLISTED"],
    ["migrasi gagal tercatat", { db: "absen_m8fc_test", disk: D, rows: [row(D[0]!), row(D[1]!, null)] }, [], "MIGRATION_FAILED_STATE"],
    ["skema lebih baru dari kode", { db: "absen_m8fc_test", disk: D, rows: [row("20271231_z")] }, [], "MIGRATION_UNKNOWN"],
    ["identitas tidak cocok", { db: "absen_m8fc_test", disk: D, rows: [], identityOverride: ident("absen_dev") }, [], "IDENTITY_MISMATCH"],
  ])("menolak %s — Prisma tidak dipanggil", async (_n, o, argv, expected) => {
    const f = fakeDeploy(o);
    expect(await acode(runDeploy(argv, f.deps))).toBe(expected);
    expect(f.runPrisma).not.toHaveBeenCalled();
  });

  it("DB sintetis sekali pakai: deploy dengan env kanonis lalu verifikasi pasca; pasca gagal → POSTCHECK_FAILED", async () => {
    const ok = fakeDeploy({ db: "absen_m8fc_test", disk: D, rows: [row(D[0]!)], afterRows: D.map((n) => row(n)) });
    expect(await acode(runDeploy([], ok.deps))).toBe("OK");
    expect(ok.runPrisma).toHaveBeenCalledTimes(1);
    expect(ok.runPrisma.mock.calls[0]![1].DATABASE_URL).toBe(parseLocalTarget(url("absen_m8fc_test"), "X").url);
    const bad = fakeDeploy({ db: "absen_m8fc_test", disk: D, rows: [row(D[0]!)], afterRows: [row(D[0]!)] });
    expect(await acode(runDeploy([], bad.deps))).toBe("POSTCHECK_FAILED");
  });

  it("absen_dev dengan persetujuan lengkap memanggil Prisma tepat sekali (mock, tanpa DB)", async () => {
    // Uji pulih "absen_restore_x" dibaca lewat koneksi read-only dengan riwayat yang sama; setelah deploy riwayat lengkap.
    const g = fakeDeploy({ db: "absen_dev", disk: D, rows: [row(D[0]!), row(D[1]!)], approval: goodApproval(), afterRows: D.map((n) => row(n)) });
    const connected: string[] = [];
    const origConnect = g.deps.connect;
    g.deps.connect = async (t) => {
      connected.push(t.database);
      return origConnect(t);
    };
    expect(await acode(runDeploy(["--persetujuan", "var/ops/a.json"], g.deps))).toBe("OK");
    expect(g.runPrisma).toHaveBeenCalledTimes(1);
    expect(connected).toEqual(["absen_dev", "absen_restore_x", "absen_dev"]); // status → uji pulih → verifikasi pasca
  });
});

describe("Inventaris entry point — skrip generik sudah tidak ada", () => {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };
  it("tidak ada db:reset/db:migrate, tidak ada migrate reset/dev/db push mentah", () => {
    expect(pkg.scripts["db:reset"]).toBeUndefined();
    expect(pkg.scripts["db:migrate"]).toBeUndefined();
    for (const [name, cmd] of Object.entries(pkg.scripts)) {
      expect(`${name}: ${cmd}`).not.toMatch(/migrate\s+(reset|dev)|db\s+push|migrate\s+deploy|--force/);
    }
  });
  it("db:deploy, db:migrate:status & db:test:reset memakai jalur terkendali; server hanya loopback", () => {
    expect(pkg.scripts["db:deploy"]).toBe("tsx scripts/db-deploy.ts");
    expect(pkg.scripts["db:migrate:status"]).toBe("tsx scripts/db-deploy.ts --status");
    expect(pkg.scripts["db:test:reset"]).toBe("tsx scripts/reset-test-db.ts");
    expect(pkg.scripts.start).toBe("next start -H 127.0.0.1 --port 3100");
    expect(pkg.scripts.dev).toBe("next dev -H 127.0.0.1 --port 3100");
  });
});
