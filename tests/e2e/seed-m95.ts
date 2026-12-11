/**
 * Seed data SINTETIS M9.5 untuk E2E terfokus & PO Local UAT:
 * - 5 kategori nonpelatihan (Rapat, Sosialisasi, FGD, Produksi Konten Pembelajaran, Kegiatan Lainnya) dengan Narasumber aktif
 * - 1 kegiatan Sosialisasi tanpa Narasumber (untuk uji toggle nonaktif)
 * - 1 kegiatan Pelatihan (regresi Pengajar/Peserta/Seminar Kit/Check-in)
 *
 * Hanya dijalankan terhadap DB uji `absen_test` pada 127.0.0.1:5442.
 */
import { randomUUID } from "node:crypto";
import {
  addFromMaster,
  addManual,
  createDraft,
  getActivity,
  publish,
  publishCheck,
  setGatePolicy,
  setNarasumberEnabled,
  setNonTrainingSchedule,
  setOptions,
  updateInfo,
} from "../../src/modules/activities";
import { submitAttendance } from "../../src/modules/attendance";
import { createPerson, createWorkUnit } from "../../src/modules/master-data";
import { db } from "../../src/shared/db";
import { actor, buildTraining, ensureOrganizer, signatureDataUrl, wipeAll } from "../support/attendance-fixtures";

const wib = (deltaDays: number) => new Date(Date.now() + 7 * 3600_000 + deltaDays * 86_400_000).toISOString().slice(0, 10);

async function publishAct(id: string) {
  const chk = await publishCheck(id);
  if (chk.errors.length) throw new Error(`Gagal publikasi ${id}: ${chk.errors.map((e) => e.message).join("; ")}`);
  const v = (await getActivity(id)).version;
  await publish(id, v, chk.warnings.length ? chk.ackKey : null, actor);
}

async function seedM95() {
  await wipeAll();
  const org = await ensureOrganizer();
  const unit = await createWorkUnit("Bidang Pengembangan Kompetensi Simulasi", actor);
  const pegInternal = await createPerson(
    "INTERNAL",
    {
      name: "Dr. Dwi Pratama Simulasi",
      nip: "198305122009011003",
      positionTitle: "Widyaiswara Ahli Madya",
      workUnitId: unit.id,
      institution: null,
      rank: "IV/b",
      confirmPossibleDuplicate: true,
    },
    actor,
  );
  const pegEksternal = await createPerson(
    "EXTERNAL",
    {
      name: "Prof. Ratna Kusuma Simulasi",
      nip: null,
      positionTitle: "Pakar Kebijakan Publik",
      workUnitId: null,
      institution: "Lembaga Kajian Simulasi",
      rank: null,
      confirmPossibleDuplicate: true,
    },
    actor,
  );

  let sigSeed = 951;
  const created: Record<string, { id: string; umumToken: string; nsToken: string | null }> = {};

  const nonTrainingSpecs = [
    { key: "rapat", code: "RAPAT_KOORDINASI" as const, name: "Sinkronisasi Program Kerja 2027 (Sintetis)", mode: "SEKALI" as const, start: wib(0), end: wib(0), activityForm: null, signInitial: true, enableNs: true },
    { key: "sosialisasi", code: "SOSIALISASI" as const, name: "Tata Naskah Dinas Elektronik (Sintetis)", mode: "HARIAN" as const, start: wib(-1), end: wib(0), activityForm: null, signInitial: true, enableNs: true },
    { key: "fgd", code: "FGD" as const, name: "Penyusunan Standar Kompetensi (Sintetis)", mode: "SEKALI" as const, start: wib(0), end: wib(0), activityForm: null, signInitial: true, enableNs: true },
    { key: "produksi", code: "PRODUKSI_KONTEN" as const, name: "Video Microlearning ASN (Sintetis)", mode: "SEKALI" as const, start: wib(0), end: wib(0), activityForm: null, signInitial: false, enableNs: true },
    { key: "lainnya", code: "LAINNYA" as const, name: "Inovasi Layanan Digital (Sintetis)", mode: "SEKALI" as const, start: wib(0), end: wib(0), activityForm: "Lokakarya", signInitial: false, enableNs: true },
  ];

  for (const spec of nonTrainingSpecs) {
    const { id } = await createDraft({ createKey: randomUUID(), categoryCode: spec.code }, actor);
    let v = (await getActivity(id)).version;
    v = (await updateInfo(id, v, { name: spec.name, activityForm: spec.activityForm, organizerId: org, startDate: spec.start, endDate: spec.end, location: "Ruang Rapat Simulasi" }, null, actor)).version;
    if (!spec.enableNs) v = (await setNarasumberEnabled(id, v, false, actor)).version;
    v = (await setNonTrainingSchedule(id, v, { mode: spec.mode, start: "08:00", end: "16:00" }, actor)).version;
    await setOptions(id, v, { allowOther: true }, actor);

    const pManual = await addManual(id, "UMUM", { kind: "EXTERNAL", name: `Peserta ${spec.key.toUpperCase()} Simulasi`, nip: null, positionTitle: "Analis", institution: "Unit Simulasi", rank: null, confirmPossibleDuplicate: true }, actor);
    await addFromMaster(id, "UMUM", [pegInternal.id], actor);
    if (spec.enableNs) {
      await addFromMaster(id, "NARASUMBER", [pegInternal.id, pegEksternal.id], actor);
    }

    await publishAct(id);
    const forms = await db().attendanceForm.findMany({ where: { activityId: id }, select: { id: true, formType: true, token: true } });
    const umum = forms.find((f) => f.formType === "UMUM")!;
    const ns = forms.find((f) => f.formType === "NARASUMBER") ?? null;
    const sessions = await db().session.findMany({ where: { activityId: id, auxFormId: null }, orderBy: { startsAt: "asc" }, select: { id: true } });

    for (const s of sessions) {
      await setGatePolicy(id, s.id, umum.id, { mode: "PAKSA_BUKA", reason: "UAT M9.5" }, actor);
      if (ns && spec.enableNs) await setGatePolicy(id, s.id, ns.id, { mode: "PAKSA_BUKA", reason: "UAT M9.5" }, actor);
    }

    if (spec.signInitial && sessions[0]) {
      await submitAttendance({ token: umum.token, sessionId: sessions[0].id, entryId: pManual.id, idempotencyKey: randomUUID(), signature: signatureDataUrl(sigSeed++) });
      if (ns) {
        const nsEntry = await db().rosterEntry.findFirstOrThrow({ where: { activityId: id, formType: "NARASUMBER", personId: pegInternal.id }, select: { id: true } });
        await submitAttendance({ token: ns.token, sessionId: sessions[0].id, entryId: nsEntry.id, idempotencyKey: randomUUID(), signature: signatureDataUrl(sigSeed++) });
      }
    }

    created[spec.key] = { id, umumToken: umum.token, nsToken: ns?.token ?? null };
  }

  // 1 Pelatihan sebagai regresi (Peserta + Pengajar tetap utuh)
  const pel = await buildTraining({
    name: "Pelatihan Kepemimpinan Regresi M9.5 (Sintetis)",
    start: wib(0),
    end: wib(0),
    participants: [
      { key: "p1", name: "Peserta Pelatihan Regresi A" },
      { key: "p2", name: "Peserta Pelatihan Regresi B" },
    ],
    teachers: [{ key: "g1", name: "Pengajar Pelatihan Regresi" }],
    sessions: [{ key: "s1", date: wib(0), start: "08:00", end: "11:00", title: "Kepemimpinan Strategis", teachers: ["g1"] }],
    forceOpen: true,
  });

  process.stdout.write(JSON.stringify({ ...created, pelatihanId: pel.id }));
}

async function main() {
  const mode = process.argv[2] ?? "seed";
  if (mode === "cleanup") {
    await wipeAll();
  } else {
    await seedM95();
  }
  await db().$disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
