/**
 * M9.3B.2-R1 (WP-C Integration) — Pengujian nyata pada PostgreSQL uji terisolasi `absen_test`:
 *
 * WP-A (Provisioning Least Privilege pada PostgreSQL 18.7 nyata):
 * - Verifikasi `has_table_privilege` & `has_column_privilege` + `REVOKE ... FROM PUBLIC` terhadap seluruh 19 tabel
 *   terlindungi di dalam transaksi `BEGIN ... ROLLBACK` (termasuk deteksi privilege berlebih & column-level saat
 *   `audit_log` kosong maupun berisi, tanpa memerlukan hak `CREATEROLE` pada role uji);
 * - Verifikasi `ALTER DEFAULT PRIVILEGES` syntax & eksekusi pada PostgreSQL 18.7;
 * - Verifikasi seluruh alur aplikasi nyata pada tabel terlindungi (`recordAudit`, `submitAttendance`,
 *   `voidAttendanceRecord` ACTIVE→VOIDED, `createGrant`/`revokeGrant`, `deleteDraft` dengan `SEMINAR_KIT`,
 *   serta `runStartupPreflight({ appDb: true })`) tetap berjalan normal.
 *
 * WP-B (Synthetic Seed Recovery pada PostgreSQL 18.7 nyata):
 * - Fresh seed lengkap (11 kegiatan, 140 volume audit, 1 admin) & penolakan seed normal pada DB non-kosong;
 * - Recovery dari 8 kegiatan + 0 admin;
 * - Recovery kondisi partial staging (8 kegiatan + 1 admin existing + audit pembuatan akun) → tepat 11 kegiatan,
 *   passwordHash & akun admin existing 100% utuh, audit log lama 100% utuh;
 * - Idempotensi: recovery dijalankan 2 kali → 0 duplikat;
 * - Failure injection di pertengahan fixture & deteksi fail-closed fixture setengah jadi / tidak konsisten;
 * - Concurrent recovery (advisory lock menolak eksekusi ganda);
 * - Penolakan database non-sintetis (kegiatan asing atau data master `person`/`work_unit`).
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createDraft, deleteDraft, enableAuxForm, getActivity, saveKitConfig } from "@/modules/activities";
import { createGrant, revokeGrant, submitAttendance, voidAttendanceRecord } from "@/modules/attendance";
import { recordAudit } from "@/modules/audit";
import { setAdminCredentials } from "@/modules/auth";
import { createWorkUnit } from "@/modules/master-data";
import { db } from "@/shared/db";
import { runStartupPreflight } from "@/shared/startup/preflight";
import { buildRuntimePrivilegeStatements, HARDENED_TABLE_POLICIES } from "../../scripts/cloud/cloud-db";
import { populateSynthetic, SYNTHETIC_FIXTURES, VOLUME_AUDIT_PREFIX, VOLUME_AUDIT_TOTAL } from "../../scripts/lib/synthetic-seed";
import { actor, buildTraining, signatureDataUrl, wipeAll } from "../support/attendance-fixtures";

const TEST_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? "";
const TMP_DIR = mkdtempSync(path.join(os.tmpdir(), "absen-r1-seed-"));

async function wipeTestDb() {
  await wipeAll();
  await db().importRow.deleteMany({});
  await db().importBatch.deleteMany({});
  await db().person.deleteMany({});
  await db().workUnit.deleteMany({});
  await db().organizerUnit.deleteMany({});
  await db().adminSession.deleteMany({});
  await db().adminAccount.deleteMany({});
  await db().rateLimitBucket.deleteMany({});
}

beforeEach(async () => {
  await wipeTestDb();
});

afterAll(async () => {
  await wipeTestDb();
  rmSync(TMP_DIR, { recursive: true, force: true });
  await db().$disconnect();
});

describe("WP-A — Verifikasi katalog privilege 19 tabel & alur aplikasi nyata pada PostgreSQL 18.7 (absen_test)", () => {
  it("REVOKE table & column privileges pada seluruh 19 tabel terlindungi valid di PG 18.7, mendeteksi over-privilege (termasuk column-level), dan alur aplikasi berjalan normal", async () => {
    const c = new Client({ connectionString: TEST_URL });
    await c.connect();
    try {
      const dbInfo = (await c.query("SELECT current_database() AS db, current_user AS usr")).rows[0] as { db: string; usr: string };

      // Uji SQL nyata terhadap PG 18.7 di dalam BEGIN ... ROLLBACK menggunakan pseudo-role PUBLIC (tanpa CREATEROLE).
      await c.query("BEGIN");
      try {
        // 1. Simulasikan GRANT ALL lama (bug sebelum patch) → has_table_privilege('public', ...) mendeteksi UPDATE/DELETE pada audit_log
        await c.query("GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO PUBLIC");
        const beforeAudit = (
          await c.query(
            `SELECT has_table_privilege('public', 'public."audit_log"', 'UPDATE') AS upd,
                    has_table_privilege('public', 'public."audit_log"', 'DELETE') AS del`,
          )
        ).rows[0] as { upd: boolean; del: boolean };
        expect(beforeAudit).toEqual({ upd: true, del: true });

        // 2. Jalankan seluruh pernyataan REVOKE ... FROM PUBLIC dari buildRuntimePrivilegeStatements (eksekusi idempoten 2×)
        const publicRevokes = buildRuntimePrivilegeStatements({
          database: dbInfo.db,
          ownerRole: dbInfo.usr,
          runtimeRole: "absen_runtime",
        }).filter((s) => /\bFROM PUBLIC$/i.test(s));
        expect(publicRevokes).toHaveLength(HARDENED_TABLE_POLICIES.length);
        for (const sql of publicRevokes) await c.query(sql);
        for (const sql of publicRevokes) await c.query(sql); // idempoten

        // Juga pastikan ALTER DEFAULT PRIVILEGES syntax sah pada PG 18.7
        await c.query(`ALTER DEFAULT PRIVILEGES FOR ROLE "${dbInfo.usr}" IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC`);
        await c.query(`ALTER DEFAULT PRIVILEGES FOR ROLE "${dbInfo.usr}" IN SCHEMA public GRANT SELECT ON TABLES TO PUBLIC`);

        // 3. Verifikasi effective table & column privileges untuk SEMUA 19 tabel terlindungi
        for (const pol of HARDENED_TABLE_POLICIES) {
          const qualified = `public."${pol.table}"`;
          const row = (
            await c.query(
              `SELECT has_table_privilege('public', $1, 'SELECT')   AS sel,
                      has_table_privilege('public', $1, 'INSERT')   AS ins,
                      has_table_privilege('public', $1, 'UPDATE')   AS upd,
                      has_table_privilege('public', $1, 'DELETE')   AS del,
                      has_table_privilege('public', $1, 'TRUNCATE') AS trn`,
              [qualified],
            )
          ).rows[0] as Record<string, boolean>;
          expect(row.sel).toBe(pol.allowed.includes("SELECT"));
          expect(row.ins).toBe(pol.allowed.includes("INSERT"));
          expect(row.upd).toBe(pol.allowed.includes("UPDATE"));
          expect(row.del).toBe(pol.allowed.includes("DELETE"));
          expect(row.trn).toBe(false);

          const colRow = (
            await c.query(
              `SELECT COALESCE(bool_or(has_column_privilege('public', $1, column_name, 'UPDATE')), false) AS any_upd
               FROM information_schema.columns
               WHERE table_schema = 'public' AND table_name = $2`,
              [qualified, pol.table],
            )
          ).rows[0] as { any_upd: boolean };
          expect(colRow.any_upd).toBe(pol.allowed.includes("UPDATE"));
        }

        // 4. Verifikasi deteksi column-level privilege berlebih pada PG 18.7 nyata
        await c.query('GRANT UPDATE ("action") ON TABLE public."audit_log" TO PUBLIC');
        const colLeak = (
          await c.query(
            `SELECT COALESCE(bool_or(has_column_privilege('public', 'public."audit_log"', column_name, 'UPDATE')), false) AS any_upd
             FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'audit_log'`,
          )
        ).rows[0] as { any_upd: boolean };
        expect(colLeak.any_upd).toBe(true);
      } finally {
        await c.query("ROLLBACK");
      }

      // 5. Verifikasi alur aplikasi nyata pada tabel terlindungi tetap berjalan penuh
      const pre = await runStartupPreflight({ appDb: true });
      expect(pre.ok).toBe(true);
      await recordAudit({ actorKind: "SYSTEM", action: "r1.runtime.smoke" });

      const built = await buildTraining({
        name: "Pelatihan Uji Fungsi Append-Only (Sintetis)",
        participants: [{ key: "p1", name: "Peserta Append 1" }],
        teachers: [{ key: "g1", name: "Pengajar Append 1" }],
        sessions: [{ key: "s1", date: "2026-12-07", start: "08:00", end: "10:00", title: "Mapel Append", teachers: ["g1"] }],
        forceOpen: true,
      });
      await submitAttendance({
        token: built.tokens.PESERTA!,
        sessionId: built.sessions.s1!,
        entryId: built.entries.p1!,
        idempotencyKey: randomUUID(),
        signature: signatureDataUrl(77),
      });
      const rec = await db().attendanceRecord.findFirstOrThrow({ where: { activityId: built.id } });
      await voidAttendanceRecord(built.id, { recordId: rec.id, reasonCode: "LAINNYA", reasonText: "Pembatalan uji runtime" }, actor);
      expect((await db().attendanceRecord.findUniqueOrThrow({ where: { id: rec.id } })).status).toBe("VOIDED");

      const { grant } = await createGrant(
        built.id,
        { formType: "PESERTA", sessionId: built.sessions.s1!, rosterEntryId: built.entries.p1!, reason: "Uji koreksi runtime", validHours: 1 },
        actor,
      );
      await revokeGrant(built.id, grant.id, "Uji cabut grant runtime", actor);

      // Hapus DRAF yang punya Seminar Kit (DELETE sah pada kit_version & kit_version_item)
      const draft = await createDraft({ createKey: randomUUID(), categoryCode: "PELATIHAN" }, actor);
      await enableAuxForm(draft.id, "SEMINAR_KIT", actor);
      await saveKitConfig(draft.id, null, [{ label: "Modul uji" }], actor);
      await deleteDraft(draft.id, (await getActivity(draft.id)).version, actor);
    } finally {
      await c.end();
    }
  }, 60_000);
});

describe("WP-B — Synthetic seed recovery (`seed --lanjutkan`) idempoten & fail-closed", () => {
  const baseOpts = () => ({
    withFinalization: false,
    baseUrl: "https://absen-digital-staging.netlify.app",
    credentialNote: "Uji sintetis R1",
    lockConnectionString: TEST_URL,
    keepDbOpen: true,
  });

  it("fresh seed lengkap (11 kegiatan, 140 volume audit, 1 admin) dan seed normal menolak DB non-kosong", async () => {
    const credFile = path.join(TMP_DIR, "fresh-admin.txt");
    const res = await populateSynthetic({ ...baseOpts(), credentialFile: credFile, resume: false });
    expect(res.createdFixtures).toHaveLength(11);
    expect(res.skippedFixtures).toHaveLength(0);
    expect(res.volumeAuditInserted).toBe(VOLUME_AUDIT_TOTAL);
    expect(res.adminCreated).toBe(true);
    expect(existsSync(credFile)).toBe(true);
    expect(readFileSync(credFile, "utf8")).toContain("admin_uat");

    expect(await db().activity.count({ where: { deletedAt: null } })).toBe(11);
    expect(await db().adminAccount.count({ where: { isActive: true } })).toBe(1);

    // Seed normal (resume=false) tetap menolak DB yang sudah berisi kegiatan
    await expect(populateSynthetic({ ...baseOpts(), credentialFile: credFile, resume: false })).rejects.toThrow(/sudah berisi kegiatan/i);
  }, 120_000);

  it("recovery dari 8 kegiatan + 0 admin melengkapi tepat 11 kegiatan dan membuat akun admin", async () => {
    const credFile = path.join(TMP_DIR, "recover-0-admin.txt");
    await expect(
      populateSynthetic({
        ...baseOpts(),
        credentialFile: credFile,
        resume: false,
        onBeforeFixture: (idx) => {
          if (idx === 8) throw new Error("simulasi koneksi putus pada fixture ke-9");
        },
      }),
    ).rejects.toThrow(/simulasi koneksi putus/);

    expect(await db().activity.count({ where: { deletedAt: null } })).toBe(8);
    expect(await db().rosterEntry.count()).toBe(70);
    expect(await db().attendanceRecord.count()).toBe(13);
    expect(await db().adminAccount.count()).toBe(0);

    const rec = await populateSynthetic({ ...baseOpts(), credentialFile: credFile, resume: true });
    expect(rec.skippedFixtures).toHaveLength(8);
    expect(rec.createdFixtures).toHaveLength(3);
    expect(rec.volumeAuditInserted).toBe(VOLUME_AUDIT_TOTAL);
    expect(rec.adminCreated).toBe(true);
    expect(rec.adminPreserved).toBe(false);
    expect(await db().activity.count({ where: { deletedAt: null } })).toBe(11);
    expect(await db().adminAccount.count({ where: { isActive: true } })).toBe(1);
  }, 120_000);

  it("recovery kondisi partial staging (8 kegiatan + 1 admin existing) melengkapi 11 kegiatan tanpa mengubah akun admin/hash/audit lama, idempoten 2x, tahan failure-injection & konkurensi", async () => {
    // 1. Simulasikan kondisi partial staging: 8 kegiatan inti + 1 akun admin existing dibuat via setAdminCredentials
    await expect(
      populateSynthetic({
        ...baseOpts(),
        credentialFile: path.join(TMP_DIR, "unused.txt"),
        resume: false,
        onBeforeFixture: (idx) => {
          if (idx === 8) throw new Error("stop-after-8");
        },
      }),
    ).rejects.toThrow(/stop-after-8/);

    await setAdminCredentials("admin_eksisting", `SandiUji-${randomUUID()}-Stage`);
    const adminBefore = await db().adminAccount.findFirstOrThrow({ where: { isActive: true } });
    expect(adminBefore.username).toBe("admin_eksisting");
    const auditsBefore = await db().auditLog.findMany({ orderBy: { id: "asc" }, select: { id: true, action: true, entityId: true } });
    expect(auditsBefore.some((a) => a.action === "auth.credentials.created")).toBe(true);

    // 2. Failure injection di pertengahan recovery (gagal sebelum mon5, setelah mon1 selesai)
    await expect(
      populateSynthetic({
        ...baseOpts(),
        credentialFile: null,
        resume: true,
        onBeforeFixture: (idx) => {
          if (idx === 9) throw new Error("simulasi-gagal-tengah-recovery");
        },
      }),
    ).rejects.toThrow(/simulasi-gagal-tengah-recovery/);
    expect(await db().activity.count({ where: { deletedAt: null } })).toBe(9);

    // 3. Concurrent recovery: 2 eksekusi paralel → advisory lock memastikan tepat 1 berhasil & 1 ditolak
    let releasePause!: () => void;
    const entered = new Promise<void>((res) => {
      releasePause = res;
    });
    let allowContinue!: () => void;
    const gate = new Promise<void>((res) => {
      allowContinue = res;
    });

    const p1 = populateSynthetic({
      ...baseOpts(),
      credentialFile: null,
      resume: true,
      onBeforeFixture: async (idx) => {
        if (idx === 9) {
          releasePause();
          await gate;
        }
      },
    });
    await entered;
    const p2 = populateSynthetic({ ...baseOpts(), credentialFile: null, resume: true });
    await expect(p2).rejects.toThrow(/sedang berjalan/i);
    allowContinue();
    const rec1 = await p1;

    expect(rec1.skippedFixtures).toHaveLength(9);
    expect(rec1.createdFixtures).toHaveLength(2); // mon5 & mon30
    expect(rec1.volumeAuditInserted).toBe(VOLUME_AUDIT_TOTAL);
    expect(rec1.adminCreated).toBe(false);
    expect(rec1.adminPreserved).toBe(true);

    // 4. Verifikasi tepat 11 kegiatan, akun admin existing + passwordHash 100% UTUH, audit lama 100% UTUH
    expect(await db().activity.count({ where: { deletedAt: null } })).toBe(11);
    expect(await db().adminAccount.count()).toBe(1);
    const adminAfter = await db().adminAccount.findFirstOrThrow({ where: { isActive: true } });
    expect(adminAfter.id).toBe(adminBefore.id);
    expect(adminAfter.username).toBe("admin_eksisting");
    expect(adminAfter.passwordHash).toBe(adminBefore.passwordHash);
    expect(adminAfter.passwordChangedAt.getTime()).toBe(adminBefore.passwordChangedAt.getTime());

    const auditsAfterPrefix = await db().auditLog.findMany({
      where: { id: { in: auditsBefore.map((a) => a.id) } },
      orderBy: { id: "asc" },
      select: { id: true, action: true, entityId: true },
    });
    expect(auditsAfterPrefix).toEqual(auditsBefore);

    const refIds = (
      await db().activity.findMany({
        where: { name: { in: [SYNTHETIC_FIXTURES[0]!.name, SYNTHETIC_FIXTURES[1]!.name, SYNTHETIC_FIXTURES[4]!.name] }, deletedAt: null },
        select: { id: true },
      })
    ).map((a) => a.id);
    expect(await db().auditLog.count({ where: { requestId: { startsWith: VOLUME_AUDIT_PREFIX }, activityId: { in: refIds } } })).toBe(VOLUME_AUDIT_TOTAL);

    // 5. Jalankan recovery KEDUA KALI → 0 kegiatan baru, 0 volume audit baru, 0 duplikasi
    const rec2 = await populateSynthetic({ ...baseOpts(), credentialFile: null, resume: true });
    expect(rec2.createdFixtures).toEqual([]);
    expect(rec2.skippedFixtures).toHaveLength(11);
    expect(rec2.volumeAuditInserted).toBe(0);
    expect(rec2.volumeAuditSkipped).toBe(VOLUME_AUDIT_TOTAL);
    expect(rec2.adminPreserved).toBe(true);
    expect(await db().activity.count({ where: { deletedAt: null } })).toBe(11);
  }, 180_000);

  it("menolak fail-closed database non-sintetis (kegiatan asing atau data master) dan fixture tidak konsisten/setengah jadi", async () => {
    await setAdminCredentials("admin_eksisting", `SandiUji-${randomUUID()}-Guard`);

    // 1. Kegiatan non-sintetis ditolak
    await buildTraining({
      name: "Rapat Operasional Asli Bukan Sintetis",
      participants: [{ key: "p1", name: "Peserta A" }],
      teachers: [{ key: "g1", name: "Pengajar A" }],
      sessions: [{ key: "s1", date: "2026-12-07", start: "08:00", end: "10:00", title: "Sesi 1", teachers: ["g1"] }],
    });
    await expect(populateSynthetic({ ...baseOpts(), credentialFile: null, resume: true })).rejects.toThrow(/di luar daftar fixture sintetis/i);

    // 2. Fixture bernama sintetis tetapi setengah jadi (status DRAF / kurang sesi/roster) ditolak tanpa menimpa/menghapus
    await wipeTestDb();
    await setAdminCredentials("admin_eksisting", `SandiUji-${randomUUID()}-Guard2`);
    const half = await createDraft({ createKey: randomUUID(), categoryCode: "PELATIHAN" }, actor);
    await db().activity.update({ where: { id: half.id }, data: { name: SYNTHETIC_FIXTURES[1]!.name } });
    await expect(populateSynthetic({ ...baseOpts(), credentialFile: null, resume: true })).rejects.toThrow(/tidak konsisten atau setengah jadi/i);
    expect(await db().activity.count({ where: { id: half.id } })).toBe(1);

    // 3. Database berisi data master (work_unit / person) ditolak
    await wipeTestDb();
    await setAdminCredentials("admin_eksisting", `SandiUji-${randomUUID()}-Guard3`);
    await createWorkUnit("Unit Non Kosong", actor);
    await expect(populateSynthetic({ ...baseOpts(), credentialFile: null, resume: true })).rejects.toThrow(/data master\/impor/i);
  }, 60_000);
});
