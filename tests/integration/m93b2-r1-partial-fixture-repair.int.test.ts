/**
 * M9.3B.2-R1 (Targeted Partial Fixture Repair — Integration pada `absen_test`):
 *
 * Mereproduksi secara persis kondisi aktual partial fixture staging:
 * - 8 kegiatan DIPUBLIKASIKAN (7 fixture pertama lengkap + fixture #8 `Pelatihan Uji Jadwal Seminar Kit (Sintetis)`
 *   terhenti tepat sesudah `buildTraining()` sebelum konfigurasi SEMINAR_KIT, Kit v1–v3, CHECKIN, lokasi, & jendela);
 * - Total roster = 70 (fixture #8 = 7), total attendance = 13 (fixture #8 = 0), volume audit = 0, master/import = 0;
 * - 1 akun administrator aktif existing + audit log existing;
 * - Membuktikan `seed --lanjutkan` tetap fail-closed sebelum repair;
 * - Membuktikan targeted repair tahan failure-injection, concurrent repair (advisory lock), idempoten (0 duplikat),
 *   menjaga ID kegiatan, roster, sesi, token QR form utama, akun admin, password hash, & audit lama;
 * - Membuktikan setelah repair, `seed --lanjutkan` melengkapi tepat 11 kegiatan + tepat 140 volume audit tanpa duplikasi;
 * - Membuktikan penolakan fail-closed untuk target/fingerprint yang tidak sesuai.
 */
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { enableAuxForm, setAuxWindow, setGatePolicy } from "@/modules/activities";
import { submitAttendance } from "@/modules/attendance";
import { setAdminCredentials } from "@/modules/auth";
import { createWorkUnit } from "@/modules/master-data";
import { db } from "@/shared/db";
import {
  KIT_CASE_CHECKIN_LOCATION,
  KIT_CASE_FIXTURE_NAME,
  populateSynthetic,
  repairPartialKitCaseFixture,
  SYNTHETIC_FIXTURES,
  VOLUME_AUDIT_PREFIX,
  VOLUME_AUDIT_TOTAL,
} from "../../scripts/lib/synthetic-seed";
import { actor, buildTraining, signatureDataUrl, wipeAll } from "../support/attendance-fixtures";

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

const TMP_DIR = mkdtempSync(path.join(os.tmpdir(), "absen-repair-test-"));

function baseSeedOpts() {
  return {
    withFinalization: false,
    baseUrl: "https://staging-uji.contoh.invalid",
    credentialNote: "uji-repair",
    lockConnectionString: process.env.TEST_DATABASE_URL!,
    keepDbOpen: true,
  };
}

function wibDateOffset(days: number): string {
  return new Date(Date.now() + 7 * 3600_000 + days * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Membangun kondisi persis staging partial fixture:
 * - 7 fixture pertama lengkap melalui `populateSynthetic` (dihentikan sebelum fixture #8);
 * - Fixture #8 dibangun HANYA tahap `buildTraining()` (DIPUBLIKASIKAN, 7 roster, 0 hadir, tanpa aux form/kit/checkin);
 * - 1 akun admin existing dibuat via `setAdminCredentials`.
 */
async function setupExactPartialStagingState() {
  await expect(
    populateSynthetic({
      ...baseSeedOpts(),
      credentialFile: path.join(TMP_DIR, "unused.txt"),
      resume: false,
      onBeforeFixture: (idx) => {
        if (idx === 7) throw new Error("stop-before-kitCase");
      },
    }),
  ).rejects.toThrow(/stop-before-kitCase/);

  const people = (prefix: string, k: number) =>
    Array.from({ length: k }, (_, i) => ({
      key: `${prefix}${i + 1}`,
      name: `${prefix === "p" ? "Peserta" : "Pengajar"} Sintetis ${String(i + 1).padStart(2, "0")}`,
    }));

  const kitBuilt = await buildTraining({
    name: KIT_CASE_FIXTURE_NAME,
    start: wibDateOffset(1),
    end: wibDateOffset(2),
    participants: people("p", 6),
    teachers: people("g", 1),
    sessions: [{ key: "s1", date: wibDateOffset(1), start: "08:00", end: "12:00", title: "Materi Pembuka", teachers: ["g1"] }],
  });

  await setAdminCredentials("admin_eksisting", `SandiUji-${randomUUID()}-Partial`);
  return kitBuilt;
}

describe("Targeted Partial Fixture Repair — Reproduksi Kondisi Aktual Staging", () => {
  beforeEach(async () => {
    await wipeTestDb();
  });

  afterAll(() => {
    rmSync(TMP_DIR, { recursive: true, force: true });
  });

  it("mereproduksi 8 kegiatan/70 roster/13 hadir/1 admin, gagal-tertutup sebelum repair, tahan failure-injection & konkurensi, idempoten, lalu seed --lanjutkan melengkapi 11 kegiatan + 140 volume audit", async () => {
    const kitBuilt = await setupExactPartialStagingState();

    // 1. Pastikan baseline identik dengan kondisi aktual staging
    expect(await db().activity.count({ where: { deletedAt: null } })).toBe(8);
    expect(await db().activity.count({ where: { deletedAt: null, status: "DIPUBLIKASIKAN" } })).toBe(8);
    expect(await db().rosterEntry.count({ where: { status: "ACTIVE" } })).toBe(70);
    expect(await db().attendanceRecord.count({ where: { status: "ACTIVE" } })).toBe(13);
    expect(await db().rosterEntry.count({ where: { activityId: kitBuilt.id, status: "ACTIVE" } })).toBe(7);
    expect(await db().attendanceRecord.count({ where: { activityId: kitBuilt.id } })).toBe(0);
    expect(await db().person.count()).toBe(0);
    expect(await db().workUnit.count()).toBe(0);
    expect(await db().importBatch.count()).toBe(0);
    expect(await db().importRow.count()).toBe(0);
    expect(await db().adminAccount.count({ where: { isActive: true } })).toBe(1);

    const adminBefore = await db().adminAccount.findFirstOrThrow({ where: { isActive: true } });
    const auditsBefore = await db().auditLog.findMany({ orderBy: { id: "asc" }, select: { id: true, action: true, entityId: true } });
    const formsBefore = await db().attendanceForm.findMany({
      where: { activityId: kitBuilt.id },
      orderBy: { formType: "asc" },
      select: { id: true, formType: true, token: true },
    });
    const sessionBefore = await db().session.findFirstOrThrow({
      where: { activityId: kitBuilt.id, auxFormId: null },
      select: { id: true },
    });
    const rosterBefore = await db().rosterEntry.findMany({
      where: { activityId: kitBuilt.id },
      orderBy: { id: "asc" },
      select: { id: true, snapName: true, formType: true },
    });

    // 2. Pastikan `seed --lanjutkan` TETAP menolak (fail-closed) sebelum repair dijalankan
    await expect(
      populateSynthetic({ ...baseSeedOpts(), credentialFile: null, resume: true }),
    ).rejects.toThrow(/Pelatihan Uji Jadwal Seminar Kit \(Sintetis\).*kitVersion=kosong/s);

    // 3. Failure injection di pertengahan repair (berhenti sebelum kit_v3)
    await expect(
      repairPartialKitCaseFixture({
        activityId: kitBuilt.id,
        lockConnectionString: process.env.TEST_DATABASE_URL!,
        keepDbOpen: true,
        onBeforeStep: (step) => {
          if (step === "kit_v3") throw new Error("simulasi-gagal-tengah-repair");
        },
      }),
    ).rejects.toThrow(/simulasi-gagal-tengah-repair/);

    // Pastikan versi kit baru sampai v2 (belum duplikat)
    const versionsMid = await db().kitVersion.findMany({ where: { activityId: kitBuilt.id }, orderBy: { versionNo: "asc" } });
    expect(versionsMid.map((v) => v.versionNo)).toEqual([1, 2]);

    // 4. Concurrent repair: 2 eksekusi paralel → advisory lock memastikan tepat 1 berhasil & 1 ditolak
    let releaseEntered!: () => void;
    const entered = new Promise<void>((resolve) => {
      releaseEntered = resolve;
    });
    let allowContinue!: () => void;
    const gate = new Promise<void>((resolve) => {
      allowContinue = resolve;
    });

    const p1 = repairPartialKitCaseFixture({
      activityId: kitBuilt.id,
      lockConnectionString: process.env.TEST_DATABASE_URL!,
      keepDbOpen: true,
      onBeforeStep: async (step) => {
        if (step === "checkin_window") {
          releaseEntered();
          await gate;
        }
      },
    });
    await entered;
    const p2 = repairPartialKitCaseFixture({
      activityId: kitBuilt.id,
      lockConnectionString: process.env.TEST_DATABASE_URL!,
      keepDbOpen: true,
    });
    await expect(p2).rejects.toThrow(/sedang berjalan/i);
    allowContinue();
    const res1 = await p1;

    expect(res1.activityId).toBe(kitBuilt.id);
    expect(res1.alreadyComplete).toBe(false);
    expect(res1.appliedSteps).toEqual(["kit_v3", "enable_checkin", "checkin_location", "checkin_window"]);
    expect(res1.kitVersionNo).toBe(3);

    // 5. Verifikasi hasil repair: konfigurasi lengkap, data lama 100% utuh, ID/QR/roster/sesi tidak berubah
    const formsAfter = await db().attendanceForm.findMany({
      where: { activityId: kitBuilt.id },
      orderBy: { formType: "asc" },
      include: {
        auxWindows: { where: { status: "ACTIVE" } },
        kitVersions: { orderBy: { versionNo: "asc" }, include: { items: { orderBy: { position: "asc" } } } },
      },
    });
    expect(formsAfter.filter((f) => f.enabled).map((f) => f.formType).sort()).toEqual(["CHECKIN", "PENGAJAR", "PESERTA", "SEMINAR_KIT"]);
    // Form utama PESERTA & PENGAJAR mempertahankan ID & token QR eksak
    expect(
      formsAfter
        .filter((f) => f.formType === "PESERTA" || f.formType === "PENGAJAR")
        .map((f) => ({ id: f.id, formType: f.formType, token: f.token })),
    ).toEqual(formsBefore);

    const kitForm = formsAfter.find((f) => f.formType === "SEMINAR_KIT")!;
    expect(kitForm.auxWindows).toHaveLength(0);
    expect(kitForm.kitVersions.map((v) => v.versionNo)).toEqual([1, 2, 3]);
    expect(kitForm.kitVersions[0]!.items.map((i) => i.label)).toEqual(["Tas pelatihan"]);
    expect(kitForm.kitVersions[1]!.items.map((i) => i.label)).toEqual(["Tas pelatihan", "Modul cetak"]);
    expect(kitForm.kitVersions[2]!.items.map((i) => i.label)).toEqual(["Tas pelatihan", "Modul cetak", "Alat tulis"]);
    // Item ID stabil dipertahankan dari v1 → v2 → v3
    expect(kitForm.kitVersions[1]!.items[0]!.itemId).toBe(kitForm.kitVersions[0]!.items[0]!.itemId);
    expect(kitForm.kitVersions[2]!.items[0]!.itemId).toBe(kitForm.kitVersions[0]!.items[0]!.itemId);
    expect(kitForm.kitVersions[2]!.items[1]!.itemId).toBe(kitForm.kitVersions[1]!.items[1]!.itemId);

    const checkinForm = formsAfter.find((f) => f.formType === "CHECKIN")!;
    expect(checkinForm.location).toBe(KIT_CASE_CHECKIN_LOCATION);
    expect(checkinForm.auxWindows).toHaveLength(1);
    expect(checkinForm.auxWindows[0]!.startTime).toBe("14:00");
    expect(checkinForm.auxWindows[0]!.endTime).toBe("10:00");

    // Sesi pembelajaran, roster, attendance, admin, & audit lama 100% utuh
    const sessionAfter = await db().session.findFirstOrThrow({ where: { activityId: kitBuilt.id, auxFormId: null }, select: { id: true } });
    expect(sessionAfter.id).toBe(sessionBefore.id);
    const rosterAfter = await db().rosterEntry.findMany({
      where: { activityId: kitBuilt.id },
      orderBy: { id: "asc" },
      select: { id: true, snapName: true, formType: true },
    });
    expect(rosterAfter).toEqual(rosterBefore);
    expect(await db().attendanceRecord.count({ where: { activityId: kitBuilt.id } })).toBe(0);

    // Audit baru dari application services tercatat & seluruh audit lama tetap utuh
    const auditCountAfterRepair = await db().auditLog.count();
    expect(auditCountAfterRepair).toBeGreaterThan(auditsBefore.length);
    const repairAudits = await db().auditLog.findMany({
      where: { activityId: kitBuilt.id, requestId: "seed-repair-kitcase-v1" },
      select: { action: true },
    });
    expect(repairAudits.map((a) => a.action)).toEqual(
      expect.arrayContaining(["activity.aux.enable", "activity.aux.kit_version", "activity.aux.location", "activity.aux.window"]),
    );

    // 6. Idempotensi repair: dijalankan ulang → alreadyComplete=true, 0 langkah, 0 audit tambahan, 0 versi baru
    const res2 = await repairPartialKitCaseFixture({
      activityId: kitBuilt.id,
      lockConnectionString: process.env.TEST_DATABASE_URL!,
      keepDbOpen: true,
    });
    expect(res2.alreadyComplete).toBe(true);
    expect(res2.appliedSteps).toEqual([]);
    expect(await db().kitVersion.count({ where: { activityId: kitBuilt.id } })).toBe(3);
    expect(await db().auditLog.count()).toBe(auditCountAfterRepair);

    // 7. Lanjutkan `seed --lanjutkan` → melengkapi tepat 3 fixture Monitoring Matriks (total 11) + tepat 140 volume audit
    const seedRes = await populateSynthetic({ ...baseSeedOpts(), credentialFile: null, resume: true });
    expect(seedRes.skippedFixtures).toHaveLength(8);
    expect(seedRes.createdFixtures).toHaveLength(3);
    expect(seedRes.volumeAuditInserted).toBe(VOLUME_AUDIT_TOTAL);
    expect(seedRes.volumeAuditSkipped).toBe(0);
    expect(seedRes.adminCreated).toBe(false);
    expect(seedRes.adminPreserved).toBe(true);

    expect(await db().activity.count({ where: { deletedAt: null } })).toBe(11);
    expect(await db().activity.count({ where: { deletedAt: null, status: "DIPUBLIKASIKAN" } })).toBe(11);

    const refIds = (
      await db().activity.findMany({
        where: { name: { in: [SYNTHETIC_FIXTURES[0]!.name, SYNTHETIC_FIXTURES[1]!.name, SYNTHETIC_FIXTURES[4]!.name] }, deletedAt: null },
        select: { id: true },
      })
    ).map((a) => a.id);
    expect(await db().auditLog.count({ where: { requestId: { startsWith: VOLUME_AUDIT_PREFIX }, activityId: { in: refIds } } })).toBe(VOLUME_AUDIT_TOTAL);

    // Akun admin, password hash, & seluruh audit lama 100% utuh
    const adminAfter = await db().adminAccount.findFirstOrThrow({ where: { isActive: true } });
    expect(adminAfter.id).toBe(adminBefore.id);
    expect(adminAfter.username).toBe(adminBefore.username);
    expect(adminAfter.passwordHash).toBe(adminBefore.passwordHash);
    expect(adminAfter.passwordChangedAt.getTime()).toBe(adminBefore.passwordChangedAt.getTime());
    const auditsAfterPrefix = await db().auditLog.findMany({
      where: { id: { in: auditsBefore.map((a) => a.id) } },
      orderBy: { id: "asc" },
      select: { id: true, action: true, entityId: true },
    });
    expect(auditsAfterPrefix).toEqual(auditsBefore);

    // Idempotensi `seed --lanjutkan` kedua → 0 duplikat
    const seedRes2 = await populateSynthetic({ ...baseSeedOpts(), credentialFile: null, resume: true });
    expect(seedRes2.createdFixtures).toEqual([]);
    expect(seedRes2.skippedFixtures).toHaveLength(11);
    expect(seedRes2.volumeAuditInserted).toBe(0);
    expect(seedRes2.volumeAuditSkipped).toBe(VOLUME_AUDIT_TOTAL);
    expect(await db().activity.count({ where: { deletedAt: null } })).toBe(11);
  }, 180_000);

  it("menolak fail-closed ID tidak cocok, fixture punya catatan kehadiran, konfigurasi menyimpang, atau DB berisi data master/non-sintetis", async () => {
    const kitBuilt = await setupExactPartialStagingState();

    // 1. UUID salah / milik kegiatan lain ditolak tanpa mutasi
    const other = await db().activity.findFirstOrThrow({ where: { name: SYNTHETIC_FIXTURES[0]!.name }, select: { id: true } });
    await expect(
      repairPartialKitCaseFixture({ activityId: other.id, lockConnectionString: process.env.TEST_DATABASE_URL!, keepDbOpen: true }),
    ).rejects.toThrow(/tidak cocok/i);
    await expect(
      repairPartialKitCaseFixture({ activityId: randomUUID(), lockConnectionString: process.env.TEST_DATABASE_URL!, keepDbOpen: true }),
    ).rejects.toThrow(/tidak cocok/i);

    // 2. Fixture #8 memiliki jendela SEMINAR_KIT tak terduga → ditolak fail-closed
    await enableAuxForm(kitBuilt.id, "SEMINAR_KIT", actor);
    await setAuxWindow(
      kitBuilt.id,
      "SEMINAR_KIT",
      { startDate: wibDateOffset(1), startTime: "07:00", endDate: wibDateOffset(1), endTime: "09:00", reason: "Uji gagal" },
      actor,
    );
    await expect(
      repairPartialKitCaseFixture({ activityId: kitBuilt.id, lockConnectionString: process.env.TEST_DATABASE_URL!, keepDbOpen: true }),
    ).rejects.toThrow(/jendela jadwal/i);

    // 3. Fixture #8 sudah memiliki catatan kehadiran → ditolak fail-closed
    await wipeTestDb();
    const kitWithAtt = await setupExactPartialStagingState();
    await setGatePolicy(kitWithAtt.id, kitWithAtt.sessions.s1!, kitWithAtt.formIds.PESERTA!, { mode: "PAKSA_BUKA", reason: "Uji guard" }, actor);
    await submitAttendance({
      token: kitWithAtt.tokens.PESERTA!,
      sessionId: kitWithAtt.sessions.s1!,
      entryId: kitWithAtt.entries.p1!,
      idempotencyKey: randomUUID(),
      signature: signatureDataUrl(777),
    });
    await expect(
      repairPartialKitCaseFixture({ activityId: kitWithAtt.id, lockConnectionString: process.env.TEST_DATABASE_URL!, keepDbOpen: true }),
    ).rejects.toThrow(/attendance=1/i);

    // 4. DB berisi data master (`work_unit`) → ditolak fail-closed
    await wipeTestDb();
    const kitWithMaster = await setupExactPartialStagingState();
    await createWorkUnit("Unit Master Asing", actor);
    await expect(
      repairPartialKitCaseFixture({ activityId: kitWithMaster.id, lockConnectionString: process.env.TEST_DATABASE_URL!, keepDbOpen: true }),
    ).rejects.toThrow(/data master\/impor/i);
  }, 120_000);
});
