/**
 * M9.4.2 (WP-1) — Simulasi Terkendali Clean Database Cutover (Opsi B) pada data SINTETIS di `absen_test`.
 *
 * Memverifikasi tanpa pernah menyentuh data aktual/cloud:
 * 1. Cakupan 100% kolom aktual `work_unit` (9 kolom) & `person` (20 kolom) terhadap `information_schema.columns`.
 * 2. Pembacaan sumber memakai snapshot MVCC konsisten (`REPEATABLE READ READ ONLY`) dan sumber tidak berubah sama sekali.
 * 3. Mempertahankan PK, relasi `work_unit_id`, NIP termasuk leading zero (`001234567890123456`), nilai null, status aktif/nonaktif,
 *    skema golongan PNS/PPPK, level jabatan, dan metadata timestamp historis.
 * 4. Kegagalan di tengah transfer (failure injection setelah insert `work_unit`) menghasilkan ROLLBACK penuh (`0` baris tertinggal).
 * 5. Mismatch checksum SHA-256 menghentikan cutover dan menghasilkan ROLLBACK penuh (`0` baris tertinggal).
 * 6. Transfer atomik sukses menghasilkan kecocokan SHA-256 non-PII 100% dan target bersih (`0` kegiatan/roster/QR/kehadiran/TTD/arsip/penyelenggara/staging/seed audit).
 * 7. Eksekusi ulang ditolak fail-closed tanpa data ganda.
 * 8. Zero PII dan zero checksum individual per pegawai pada digest maupun audit.
 */
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { finalizeActivitySnapshot } from "@/modules/archive";
import { submitAttendance } from "@/modules/attendance";
import { createPerson } from "@/modules/master-data";
import { db } from "@/shared/db";
import { assertIdentity, assertResetAllowed, IDENTITY_SQL, LOCAL_SCHEMA, readLocalClusterId, type ConnectionIdentity } from "../../scripts/lib/db-guard";
import {
  assertSchemaColumnsCovered,
  computeMasterDigest,
  digestsEqual,
  executeAtomicMasterTransfer,
  inspectTargetCleanliness,
  readMasterRowsSnapshot,
} from "../../scripts/cloud/clean-cutover-master";
import { actor, buildTraining, signatureDataUrl, wipeAll, wibDaysFromNow } from "../support/attendance-fixtures";

/** Khusus simulasi target DB kosong pada `absen_test` (dilindungi TD-M8-30 cluster guard). */
async function resetTestAuditOnly() {
  const clusterId = readLocalClusterId();
  await db().$transaction(async (tx) => {
    const [actual] = await tx.$queryRawUnsafe<ConnectionIdentity[]>(IDENTITY_SQL);
    const name = typeof actual?.database === "string" ? actual.database : "";
    assertResetAllowed(name);
    assertIdentity(actual, { database: name, schema: LOCAL_SCHEMA }, clusterId);
    for (const t of ["activity_log_hidden", "activity_log_cleanup", "audit_log"]) {
      await tx.$executeRawUnsafe(`ALTER TABLE "${t}" DISABLE TRIGGER USER`);
    }
    await tx.$executeRawUnsafe(`TRUNCATE "activity_log_hidden", "activity_log_cleanup", "audit_log"`);
    for (const t of ["activity_log_hidden", "activity_log_cleanup", "audit_log"]) {
      await tx.$executeRawUnsafe(`ALTER TABLE "${t}" ENABLE TRIGGER USER`);
    }
  });
}

async function withPgClient<T>(fn: (c: Client) => Promise<T>): Promise<T> {
  const url = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error("TEST_DATABASE_URL tidak tersedia.");
  const c = new Client({ connectionString: url, application_name: "m942-cutover-sim" });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

beforeEach(async () => {
  await wipeAll();
  await db().organizerUnit.deleteMany({});
  await resetTestAuditOnly();
});

afterAll(async () => {
  await db().$disconnect();
});

describe("M9.4.2 WP-1 — Simulasi Clean Database Replacement (Data Sintetis Lokal)", () => {
  it("memverifikasi 100% kolom skema, snapshot konsisten, rollback kegagalan & checksum mismatch, leading-zero NIP, dan eksekusi ulang fail-closed", async () => {
    // 1. Verifikasi cakupan kolom skema aktual PG 18.7 (fail-closed bila ada kolom baru tak tercakup).
    const cols = await withPgClient((c) => assertSchemaColumnsCovered(c));
    expect(cols).toEqual({ workUnitCols: 9, personCols: 20 });

    // 2. Bangun sumber sintetis lengkap (termasuk leading-zero NIP, null, aktif/nonaktif, PNS/PPPK, timestamp historis, dan data kotor sintetis).
    const u1 = await db().workUnit.create({
      data: { name: "Pusbangkom Sintetis I", nameKey: "pusbangkom sintetis i", nameSearch: "pusbangkom sintetis i", source: "IMPORT" },
    });
    const u2 = await db().workUnit.create({
      data: { name: "Biro Perencanaan Sintetis II", nameKey: "biro perencanaan sintetis ii", nameSearch: "biro perencanaan sintetis ii", isActive: true, source: "MANUAL" },
    });

    const p1 = await createPerson(
      "INTERNAL",
      {
        name: "Dr. Rina Sintetis PNS",
        nip: "198504122010012001",
        positionTitle: "Kepala Bagian Sintetis",
        workUnitId: u1.id,
        rank: "IV/a",
        positionLevelOverride: "ESELON_III",
      },
      actor,
    );
    const p2 = await createPerson(
      "INTERNAL",
      {
        name: "Budi Sintetis Leading Zero",
        nip: "001234567890123456",
        positionTitle: "Pranata Komputer Ahli Pertama",
        workUnitId: u2.id,
        rank: "IX",
        status: "INACTIVE",
      },
      actor,
    );
    const p3 = await createPerson(
      "EXTERNAL",
      {
        name: "Prof. Hendra Narasumber Eksternal",
        nip: null,
        positionTitle: "Akademisi Tamu",
        institution: "Universitas Simulasi",
        rank: null,
      },
      actor,
    );
    await db().workUnit.update({ where: { id: u2.id }, data: { isActive: false } });
    await db().person.update({ where: { id: p2.id }, data: { status: "INACTIVE" } });

    const origP1Row = await db().person.findUniqueOrThrow({ where: { id: p1.id } });

    // Tambahkan kegiatan sintetis + TTD + Arsip Snapshot + log volume seed yang HARUS disingkirkan saat cutover.
    const past = wibDaysFromNow(-2);
    const act = await buildTraining({
      name: "Pelatihan Sintetis Sumber Cutover",
      start: past,
      end: past,
      participants: [{ key: "pa", name: "Peserta Sintetis 01" }],
      teachers: [{ key: "ga", name: "Pengajar Sintetis 01" }],
      sessions: [{ key: "s1", date: past, start: "08:00", end: "10:00", title: "Sesi Sumber", teachers: ["ga"] }],
      forceOpen: true,
    });
    await submitAttendance({
      token: act.tokens.PESERTA!,
      sessionId: act.sessions.s1!,
      entryId: act.entries.pa!,
      idempotencyKey: randomUUID(),
      signature: signatureDataUrl(101),
    });
    await db().sessionFormPolicy.deleteMany({ where: { activityId: act.id } });
    await finalizeActivitySnapshot(
      act.id,
      { version: (await db().activity.findUniqueOrThrow({ where: { id: act.id } })).version, reason: "Finalisasi sumber simulasi", confirm: "FINAL", requestKey: randomUUID() },
      actor,
    );

    // 3. Pembacaan sumber via REPEATABLE READ READ ONLY snapshot + bukti sumber tidak berubah pasca-pembacaan.
    const { sourceData, sourceDigest, sourceDirty, sourceAfterDigest } = await withPgClient(async (c) => {
      await c.query("SET default_transaction_read_only = on");
      const snap = await readMasterRowsSnapshot(c);
      const digest = computeMasterDigest(snap.workUnits, snap.persons);
      const clean = await inspectTargetCleanliness(c);
      const snapAfter = await readMasterRowsSnapshot(c);
      const afterDigest = computeMasterDigest(snapAfter.workUnits, snapAfter.persons);
      return { sourceData: snap, sourceDigest: digest, sourceDirty: clean, sourceAfterDigest: afterDigest };
    });

    expect(digestsEqual(sourceDigest, sourceAfterDigest)).toBe(true);
    expect(sourceDigest.workUnitCount).toBe(2);
    expect(sourceDigest.personCount).toBe(3);
    expect(sourceDigest.personInternalCount).toBe(2);
    expect(sourceDigest.personExternalCount).toBe(1);
    expect(sourceDigest.personInactiveCount).toBe(1);
    expect(sourceDirty.clean).toBe(false);
    expect(sourceDirty.activities).toBe(1);
    expect(sourceDirty.signatures).toBe(1);
    expect(sourceDirty.archiveVersions).toBe(1);

    // 4. Simulasikan database target resmi baru yang benar-benar kosong (khusus absen_test).
    await wipeAll();
    await db().organizerUnit.deleteMany({});
    await resetTestAuditOnly();
    const auditBefore = await db().auditLog.count({ where: { action: "cutover.master_transfer.completed" } });

    // Verifikasi deteksi seed-volume-v1-* di dalam transaksi sementara yang selalu di-ROLLBACK (menjaga append-only).
    const seedAuditBlocked = await withPgClient(async (c) => {
      await c.query("BEGIN");
      try {
        await c.query(`INSERT INTO public.audit_log (actor_kind, action, request_id) VALUES ('SYSTEM', 'seed.volume', 'seed-volume-v1-sim')`);
        const chk = await inspectTargetCleanliness(c);
        return chk;
      } finally {
        await c.query("ROLLBACK");
      }
    });
    expect(seedAuditBlocked.clean).toBe(false);
    expect(seedAuditBlocked.seedVolumeAuditLogs).toBeGreaterThanOrEqual(1);

    // 5. Failure injection di tengah transfer (setelah insert work_unit, sebelum batch person) → ROLLBACK penuh!
    await expect(
      withPgClient((c) =>
        executeAtomicMasterTransfer(c, sourceData.workUnits, sourceData.persons, sourceDigest, {
          onBeforePersonBatch: () => {
            throw new Error("Simulasi putus koneksi di tengah transfer");
          },
        }),
      ),
    ).rejects.toThrow(/Simulasi putus koneksi/);
    expect(await db().workUnit.count()).toBe(0);
    expect(await db().person.count()).toBe(0);
    expect(await db().auditLog.count({ where: { action: "cutover.master_transfer.completed" } })).toBe(auditBefore);

    // 6. Mismatch checksum SHA-256 → cutover dihentikan & ROLLBACK penuh!
    const badDigest = { ...sourceDigest, combinedSha256: "0".repeat(64) };
    await expect(
      withPgClient((c) => executeAtomicMasterTransfer(c, sourceData.workUnits, sourceData.persons, badDigest)),
    ).rejects.toThrow(/checksum SHA-256 pasca-transfer tidak cocok/i);
    expect(await db().workUnit.count()).toBe(0);
    expect(await db().person.count()).toBe(0);
    expect(await db().auditLog.count({ where: { action: "cutover.master_transfer.completed" } })).toBe(auditBefore);

    // 7. Transfer atomik sah ke target bersih → PASS 100%.
    const res = await withPgClient((c) => executeAtomicMasterTransfer(c, sourceData.workUnits, sourceData.persons, sourceDigest));
    expect(digestsEqual(sourceDigest, res.targetDigest)).toBe(true);
    expect(res.cleanliness).toEqual({
      activities: 0,
      rosters: 0,
      qrForms: 0,
      attendanceRecords: 0,
      signatures: 0,
      archiveVersions: 0,
      binaryArchives: 0,
      importBatches: 0,
      importRows: 0,
      organizerUnits: 0,
      seedVolumeAuditLogs: 0,
      clean: true,
    });

    // Verifikasi PK, leading-zero NIP, nilai null, golongan, relasi unit kerja, dan metadata timestamp historis utuh.
    const transferredP1 = await db().person.findUniqueOrThrow({ where: { id: p1.id }, include: { workUnit: true } });
    expect(transferredP1.nip).toBe("198504122010012001");
    expect(transferredP1.rankScheme).toBe("PNS");
    expect(transferredP1.rankGrade).toBe("IV/a");
    expect(transferredP1.positionLevel).toBe("ESELON_III");
    expect(transferredP1.workUnit?.name).toBe("Pusbangkom Sintetis I");
    expect(transferredP1.createdAt.toISOString()).toBe(origP1Row.createdAt.toISOString());
    expect(transferredP1.updatedAt.toISOString()).toBe(origP1Row.updatedAt.toISOString());

    const transferredP2 = await db().person.findUniqueOrThrow({ where: { id: p2.id }, include: { workUnit: true } });
    expect(transferredP2.nip).toBe("001234567890123456"); // leading zero utuh!
    expect(transferredP2.status).toBe("INACTIVE");
    expect(transferredP2.rankScheme).toBe("PPPK");
    expect(transferredP2.rankGrade).toBe("IX");
    expect(transferredP2.workUnit?.isActive).toBe(false);

    const transferredP3 = await db().person.findUniqueOrThrow({ where: { id: p3.id } });
    expect(transferredP3.kind).toBe("EXTERNAL");
    expect(transferredP3.nip).toBeNull();
    expect(transferredP3.workUnitId).toBeNull();
    expect(transferredP3.rankScheme).toBeNull();
    expect(transferredP3.birthDate).toBeNull();
    expect(transferredP3.institution).toBe("Universitas Simulasi");

    // Audit cutover & digest: ZERO PII dan ZERO checksum per pegawai.
    const cutoverAudits = await db().auditLog.findMany({
      where: { action: "cutover.master_transfer.completed" },
      orderBy: { id: "desc" },
    });
    expect(cutoverAudits.length).toBe(auditBefore + 1);
    const auditJson = JSON.stringify(cutoverAudits[0]!.changes);
    expect(auditJson).toContain(sourceDigest.combinedSha256);
    expect(auditJson).not.toContain("198504122010012001");
    expect(auditJson).not.toContain("001234567890123456");
    expect(auditJson).not.toContain("Rina Sintetis");
    expect(auditJson).not.toContain(p1.id);

    // 8. Eksekusi ulang ditolak fail-closed tanpa menimbulkan data ganda.
    await expect(
      withPgClient((c) => executeAtomicMasterTransfer(c, sourceData.workUnits, sourceData.persons, sourceDigest)),
    ).rejects.toThrow(/sudah memuat master data/i);
    expect(await db().workUnit.count()).toBe(2);
    expect(await db().person.count()).toBe(3);
  });
});
