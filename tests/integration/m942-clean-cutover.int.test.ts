/**
 * M9.4.2 (WP-1) — Simulasi Terkendali Clean Database Cutover (Opsi B) pada data SINTETIS di `absen_test`.
 *
 * Memverifikasi tanpa pernah menyentuh data aktual/cloud:
 * 1. Sumber sintetis memuat unit kerja, pegawai internal (PNS/PPPK/Eselon/Non-Eselon/nonaktif) & eksternal,
 *    serta data kotor yang HARUS disingkirkan (unit penyelenggara sintetis, kegiatan aktif & FINAL berarsip snapshot,
 *    roster, QR token, attendance_record, attendance_signature, import_batch, dan log audit `seed-volume-v1-*`).
 * 2. Setelah database target bersih (0 kegiatan/roster/kehadiran/arsip/penyelenggara/impor), `executeAtomicMasterTransfer`
 *    memindahkan 100% `work_unit` (9 kolom) dan `person` (20 kolom) secara atomik dengan kecocokan SHA-256 non-PII 100%.
 * 3. Seluruh atribut (NIP, nama, jabatan, golongan/skema, level, tanggal lahir, status, sortKey, relasi work_unit_id) identik.
 * 4. Target resmi memiliki 0 kegiatan, 0 roster, 0 QR, 0 attendance, 0 TTD, 0 arsip, 0 organizer_unit sintetis, 0 staging impor, 0 audit seed.
 * 5. Fail-closed: target yang tidak kosong ditolak sebelum mutasi (ROLLBACK utuh).
 */
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { finalizeActivitySnapshot } from "@/modules/archive";
import { createPerson } from "@/modules/master-data";
import { submitAttendance } from "@/modules/attendance";
import { db } from "@/shared/db";
import {
  computeMasterDigest,
  digestsEqual,
  executeAtomicMasterTransfer,
  inspectTargetCleanliness,
  readMasterRows,
} from "../../scripts/cloud/clean-cutover-master";
import { actor, buildTraining, signatureDataUrl, wipeAll, wibDaysFromNow } from "../support/attendance-fixtures";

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
  await db().auditLog.deleteMany({});
});

afterAll(async () => {
  await db().$disconnect();
});

describe("M9.4.2 WP-1 — Simulasi Clean Database Replacement (Data Sintetis Lokal)", () => {
  it("memindahkan 100% work_unit & person dengan checksum SHA-256 non-PII identik dan 0 residu sintetis", async () => {
    // 1. Bangun kondisi sumber sintetis (unit kerja, pegawai lengkap, penyelenggara sintetis, kegiatan, TTD, arsip snapshot, audit seed).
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
        name: "Budi Sintetis PPPK",
        nip: "199208202024211002",
        positionTitle: "Pranata Komputer Ahli Pertama",
        workUnitId: u2.id,
        rank: "Golongan IX",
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
    // Tandai 1 unit kerja & 1 pegawai nonaktif untuk memastikan atribut status/isActive ikut terjaga.
    await db().workUnit.update({ where: { id: u2.id }, data: { isActive: false } });
    await db().person.update({ where: { id: p2.id }, data: { status: "INACTIVE" } });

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
    await db().auditLog.create({
      data: { actorKind: "SYSTEM", action: "seed.volume", activityId: act.id, requestId: "seed-volume-v1-001" },
    });

    // 2. Ekstrak snapshot read-only dari sumber sintetis & hitung SHA-256 non-PII.
    const { sourceData, sourceDigest, sourceDirty } = await withPgClient(async (c) => {
      await c.query("SET default_transaction_read_only = on");
      const data = await readMasterRows(c);
      const digest = computeMasterDigest(data.workUnits, data.persons);
      const clean = await inspectTargetCleanliness(c);
      return { sourceData: data, sourceDigest: digest, sourceDirty: clean };
    });

    expect(sourceDigest.workUnitCount).toBe(2);
    expect(sourceDigest.personCount).toBe(3);
    expect(sourceDigest.personInternalCount).toBe(2);
    expect(sourceDigest.personExternalCount).toBe(1);
    expect(sourceDigest.personInactiveCount).toBe(1);
    expect(sourceDirty.clean).toBe(false);
    expect(sourceDirty.activities).toBe(1);
    expect(sourceDirty.signatures).toBe(1);
    expect(sourceDirty.archiveVersions).toBe(1);
    expect(sourceDirty.seedVolumeAuditLogs).toBe(1);

    // 3. Simulasikan database target resmi baru yang benar-benar kosong (0 kegiatan, 0 master, 0 penyelenggara, 0 audit).
    await wipeAll();
    await db().organizerUnit.deleteMany({});
    await db().auditLog.deleteMany({});

    // 4. Jalankan pemindahan atomik ke target bersih.
    const res = await withPgClient((c) => executeAtomicMasterTransfer(c, sourceData.workUnits, sourceData.persons, sourceDigest));

    expect(digestsEqual(sourceDigest, res.targetDigest)).toBe(true);
    expect(res.cleanliness.clean).toBe(true);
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

    // Verifikasi atribut & relasi unit kerja utuh pada target.
    const transferredP1 = await db().person.findUniqueOrThrow({ where: { id: p1.id }, include: { workUnit: true } });
    expect(transferredP1.nip).toBe("198504122010012001");
    expect(transferredP1.rankScheme).toBe("PNS");
    expect(transferredP1.rankGrade).toBe("IV/a");
    expect(transferredP1.positionLevel).toBe("ESELON_III");
    expect(transferredP1.workUnit?.name).toBe("Pusbangkom Sintetis I");

    const transferredP2 = await db().person.findUniqueOrThrow({ where: { id: p2.id }, include: { workUnit: true } });
    expect(transferredP2.status).toBe("INACTIVE");
    expect(transferredP2.rankScheme).toBe("PPPK");
    expect(transferredP2.rankGrade).toBe("IX");
    expect(transferredP2.workUnit?.isActive).toBe(false);

    const transferredP3 = await db().person.findUniqueOrThrow({ where: { id: p3.id } });
    expect(transferredP3.kind).toBe("EXTERNAL");
    expect(transferredP3.nip).toBeNull();
    expect(transferredP3.institution).toBe("Universitas Simulasi");

    // Audit cutover tercatat tanpa PII mentah.
    const cutoverAudits = await db().auditLog.findMany({ where: { action: "cutover.master_transfer.completed" } });
    expect(cutoverAudits).toHaveLength(1);
    const auditJson = JSON.stringify(cutoverAudits[0]!.changes);
    expect(auditJson).toContain(sourceDigest.combinedSha256);
    expect(auditJson).not.toContain("198504122010012001");
    expect(auditJson).not.toContain("Rina Sintetis");

    // 5. Fail-closed: memanggil ulang pada target yang sudah berisi data wajib ditolak!
    await expect(
      withPgClient((c) => executeAtomicMasterTransfer(c, sourceData.workUnits, sourceData.persons, sourceDigest)),
    ).rejects.toThrow(/sudah memuat master data/i);
  });
});
