/**
 * M9.3B.2-R1 (WP-C Unit) — Verifikasi hardening privilege least-privilege pada `cloud-db.ts`
 * (tabel append-only, controlled-update, draft-delete, `_prisma_migrations`, ALTER DEFAULT PRIVILEGES,
 * `verifiedAppUrl`, serta tanpa rotasi sandi).
 */
import { describe, expect, it } from "vitest";
import {
  applyRuntimePrivileges,
  buildRuntimePrivilegeStatements,
  HARDENED_TABLE_POLICIES,
  verifiedAppUrl,
  verifyRuntimePrivileges,
  type SqlExecutor,
} from "../../scripts/cloud/cloud-db";

describe("WP-A — buildRuntimePrivilegeStatements (least privilege & tanpa rotasi sandi)", () => {
  const stmts = buildRuntimePrivilegeStatements({
    database: "neondb",
    ownerRole: "neondb_owner",
    runtimeRole: "absen_runtime",
  });

  it("tidak pernah memuat perintah ALTER ROLE / CREATE ROLE / PASSWORD (aman untuk harden-roles tanpa rotasi)", () => {
    for (const s of stmts) {
      expect(s).not.toMatch(/\b(ALTER|CREATE)\s+ROLE\b/i);
      expect(s).not.toMatch(/\bPASSWORD\b/i);
    }
  });

  it("mencabut UPDATE, DELETE, TRUNCATE pada public.audit_log dan seluruh 13 tabel append-only dari absen_runtime DAN PUBLIC", () => {
    const appendOnly = HARDENED_TABLE_POLICIES.filter((p) => p.category === "APPEND_ONLY");
    expect(appendOnly.length).toBe(13);
    expect(appendOnly.map((p) => p.table)).toContain("audit_log");
    for (const p of appendOnly) {
      expect(stmts).toContain(`REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public."${p.table}" FROM "absen_runtime"`);
      expect(stmts).toContain(`REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public."${p.table}" FROM PUBLIC`);
    }
  });

  it("mempertahankan UPDATE pada attendance_record/correction_grant/finalization_job sambil mencabut DELETE & TRUNCATE", () => {
    for (const tbl of ["attendance_record", "correction_grant", "finalization_job"]) {
      expect(stmts).toContain(`REVOKE DELETE, TRUNCATE ON TABLE public."${tbl}" FROM "absen_runtime"`);
      expect(stmts).toContain(`REVOKE DELETE, TRUNCATE ON TABLE public."${tbl}" FROM PUBLIC`);
      expect(stmts.some((s) => s.includes(`"${tbl}"`) && /\bREVOKE\b.*\bUPDATE\b/.test(s))).toBe(false);
    }
  });

  it("mempertahankan DELETE pada kit_version/kit_version_item (hapus DRAF) sambil mencabut UPDATE & TRUNCATE", () => {
    for (const tbl of ["kit_version", "kit_version_item"]) {
      expect(stmts).toContain(`REVOKE UPDATE, TRUNCATE ON TABLE public."${tbl}" FROM "absen_runtime"`);
      expect(stmts).toContain(`REVOKE UPDATE, TRUNCATE ON TABLE public."${tbl}" FROM PUBLIC`);
      expect(stmts.some((s) => s.includes(`"${tbl}"`) && /\bREVOKE\b.*\bDELETE\b/.test(s))).toBe(false);
    }
  });

  it("menjadikan _prisma_migrations read-only (SELECT saja) bagi absen_runtime", () => {
    expect(stmts).toContain(`REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public."_prisma_migrations" FROM "absen_runtime"`);
    expect(stmts).toContain(`REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public."_prisma_migrations" FROM PUBLIC`);
  });

  it("memperketat ALTER DEFAULT PRIVILEGES menjadi SELECT saja (tidak pernah otomatis GRANT UPDATE/DELETE pada tabel migrasi baru)", () => {
    expect(stmts).toContain(`ALTER DEFAULT PRIVILEGES FOR ROLE "neondb_owner" IN SCHEMA public REVOKE ALL ON TABLES FROM "absen_runtime"`);
    expect(stmts).toContain(`ALTER DEFAULT PRIVILEGES FOR ROLE "neondb_owner" IN SCHEMA public GRANT SELECT ON TABLES TO "absen_runtime"`);
    expect(stmts.some((s) => /ALTER DEFAULT PRIVILEGES.*GRANT.*(INSERT|UPDATE|DELETE|TRUNCATE)/i.test(s))).toBe(false);
  });

  it("menolak identifier SQL tidak sah secara fail-closed", () => {
    expect(() => buildRuntimePrivilegeStatements({ database: 'bad"; DROP TABLE x', ownerRole: "neondb_owner" })).toThrow(/identifier/i);
    expect(() => buildRuntimePrivilegeStatements({ database: "neondb", ownerRole: "bad-role" })).toThrow(/identifier/i);
    expect(() => buildRuntimePrivilegeStatements({ database: "neondb", ownerRole: "neondb_owner", runtimeRole: "bad role" })).toThrow(/identifier/i);
  });
});

describe("WP-B — verifiedAppUrl (TLS ketat untuk seed & recovery)", () => {
  it("memaksa sslmode=verify-full, membuang parameter asing, dan mempertahankan karakter khusus sandi", () => {
    const url = verifiedAppUrl({
      host: "ep-quiet-sun-123456.c-1.us-east-2.aws.neon.tech",
      port: 5432,
      database: "neondb",
      role: "neondb_owner",
      password: "p@ss:w/rd#?&=%",
    });
    const u = new URL(url);
    expect(u.hostname).toBe("ep-quiet-sun-123456.c-1.us-east-2.aws.neon.tech");
    expect(u.pathname).toBe("/neondb");
    expect(decodeURIComponent(u.password)).toBe("p@ss:w/rd#?&=%");
    expect([...u.searchParams.entries()]).toEqual([["sslmode", "verify-full"]]);
  });
});

describe("WP-A — verifyRuntimePrivileges & applyRuntimePrivileges (empty table, column-level, inherited, rollback)", () => {
  function mockExecutor(opts: {
    extraTablePrivs?: Record<string, Partial<Record<"sel" | "ins" | "upd" | "del" | "trn", boolean>>>;
    extraColPrivs?: Record<string, Partial<Record<"any_sel" | "any_ins" | "any_upd" | "all_sel", boolean>>>;
    allowProbePattern?: RegExp;
  } = {}): { exec: SqlExecutor; log: string[] } {
    const log: string[] = [];
    const byTable = new Map(HARDENED_TABLE_POLICIES.map((p) => [p.table, p]));
    const exec: SqlExecutor = {
      async query(sql: string, params?: unknown[]) {
        log.push(sql);
        if (sql.includes("has_table_privilege")) {
          const qualified = String(params?.[1] ?? "");
          const tbl = qualified.replace(/^public\."(.+)"$/, "$1");
          const pol = byTable.get(tbl)!;
          const over = opts.extraTablePrivs?.[tbl] ?? {};
          return {
            rows: [
              {
                sel: over.sel ?? pol.allowed.includes("SELECT"),
                ins: over.ins ?? pol.allowed.includes("INSERT"),
                upd: over.upd ?? pol.allowed.includes("UPDATE"),
                del: over.del ?? pol.allowed.includes("DELETE"),
                trn: over.trn ?? pol.allowed.includes("TRUNCATE"),
              },
            ],
          };
        }
        if (sql.includes("has_column_privilege")) {
          const tbl = String(params?.[2] ?? "");
          const pol = byTable.get(tbl)!;
          const over = opts.extraColPrivs?.[tbl] ?? {};
          return {
            rows: [
              {
                any_sel: over.any_sel ?? pol.allowed.includes("SELECT"),
                any_ins: over.any_ins ?? pol.allowed.includes("INSERT"),
                any_upd: over.any_upd ?? pol.allowed.includes("UPDATE"),
                all_sel: over.all_sel ?? pol.allowed.includes("SELECT"),
              },
            ],
          };
        }
        if (/^(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE SAVEPOINT)/i.test(sql)) return { rows: [] };
        // Probe simulasi: izinkan 4 probe sah; tolak sisanya kecuali di-override untuk uji kegagalan
        if (
          /SELECT count\(\*\) FROM "(activity|_prisma_migrations)"/.test(sql) ||
          /INSERT INTO "(rate_limit_bucket|audit_log)"/.test(sql) ||
          (opts.allowProbePattern && opts.allowProbePattern.test(sql))
        ) {
          return { rows: [{ count: 0 }] };
        }
        throw new Error("permission denied");
      },
    };
    return { exec, log };
  }

  it("lulus penuh bila seluruh 19 tabel & probe sesuai kebijakan, dan selalu ditutup ROLLBACK", async () => {
    const { exec, log } = mockExecutor();
    const res = await verifyRuntimePrivileges(exec, "absen_runtime");
    expect(res.ok).toBe(true);
    expect(res.privilegeViolations).toEqual([]);
    expect(res.checkedTables).toBe(19);
    expect(log[0]).toBe("BEGIN");
    expect(log[log.length - 1]).toBe("ROLLBACK");
  });

  it("menolak privilege berlebih (direct/inherited) pada audit_log walau tabel 0 baris", async () => {
    const { exec } = mockExecutor({
      extraTablePrivs: { audit_log: { upd: true, del: true } },
      allowProbePattern: /UPDATE "audit_log" SET "action" = 'x' WHERE false/,
    });
    const res = await verifyRuntimePrivileges(exec, "absen_runtime");
    expect(res.ok).toBe(false);
    expect(res.privilegeViolations).toContain("table audit_log.UPDATE: aktual=BOLEH, diharapkan=DITOLAK");
    expect(res.privilegeViolations).toContain("table audit_log.DELETE: aktual=BOLEH, diharapkan=DITOLAK");
    expect(res.probes.updateAuditWhereFalse?.pass).toBe(false);
  });

  it("menolak column-level privilege berlebih (mis. GRANT UPDATE (action) ON audit_log)", async () => {
    const { exec } = mockExecutor({ extraColPrivs: { audit_log: { any_upd: true } } });
    const res = await verifyRuntimePrivileges(exec, "absen_runtime");
    expect(res.ok).toBe(false);
    expect(res.privilegeViolations.some((v) => v.includes("column audit_log.UPDATE"))).toBe(true);
  });

  it("applyRuntimePrivileges mengeksekusi dalam BEGIN..COMMIT dan melakukan ROLLBACK bila gagal di tengah", async () => {
    const ran: string[] = [];
    const okExec: SqlExecutor = { async query(sql) { ran.push(sql); return { rows: [] }; } };
    const r = await applyRuntimePrivileges(okExec, { database: "neondb", ownerRole: "neondb_owner" });
    expect(r.hardenedTables).toBe(19);
    expect(ran[0]).toBe("BEGIN");
    expect(ran[ran.length - 1]).toBe("COMMIT");

    const failLog: string[] = [];
    const badExec: SqlExecutor = {
      async query(sql) {
        failLog.push(sql);
        if (sql.includes("audit_log")) throw new Error("simulasi gagal");
        return { rows: [] };
      },
    };
    await expect(applyRuntimePrivileges(badExec, { database: "neondb", ownerRole: "neondb_owner" })).rejects.toThrow(/simulasi gagal/);
    expect(failLog[failLog.length - 1]).toBe("ROLLBACK");
  });
});
