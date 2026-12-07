/**
 * Seeder sintetis terisolasi untuk E2E M9.4.2 (`absen_test` saja).
 */
import "dotenv/config";
import { randomUUID } from "node:crypto";
import { addManual, createDraft, enableAuxForm, getActivity, publish, publishCheck, saveKitConfig, setAuxWindow, setCheckinLocation, setGatePolicy, setNonTrainingSchedule, updateInfo } from "../../src/modules/activities";
import { submitAttendance } from "../../src/modules/attendance";
import { db } from "../../src/shared/db";
import { actor, buildTraining, signatureDataUrl, wipeAll, wibDaysFromNow } from "../support/attendance-fixtures";

async function seed() {
  await wipeAll();
  const past = wibDaysFromNow(-1);
  const today = wibDaysFromNow(0);

  // 1. Pelatihan Lengkap (Peserta, Pengajar, Seminar Kit, Check-in)
  const tr = await buildTraining({
    name: "Pelatihan M942 Lengkap (Sintetis)",
    start: today,
    end: today,
    participants: [
      { key: "p1", name: "Peserta M942 Satu", nip: "199001012099061001" },
      { key: "p2", name: "Peserta M942 Dua", nip: "199001012099061002" },
    ],
    teachers: [{ key: "g1", name: "Pengajar M942 Satu", nip: "198001012005011009" }],
    sessions: [{ key: "s1", date: today, start: "00:00", end: "23:59", title: "Materi Utama M942", teachers: ["g1"] }],
    forceOpen: true,
  });
  await enableAuxForm(tr.id, "SEMINAR_KIT", actor);
  await saveKitConfig(tr.id, null, [{ label: "Tas Pelatihan" }, { label: "Modul Cetak" }], actor);
  await setAuxWindow(tr.id, "SEMINAR_KIT", { startDate: today, startTime: "00:00", endDate: today, endTime: "23:59", reason: "Uji M942" }, actor);
  await enableAuxForm(tr.id, "CHECKIN", actor);
  await setCheckinLocation(tr.id, "Wisma Sintetis M942", actor);
  await setAuxWindow(tr.id, "CHECKIN", { startDate: today, startTime: "00:00", endDate: today, endTime: "23:59", reason: "Uji M942" }, actor);
  await submitAttendance({ token: tr.tokens.PESERTA!, sessionId: tr.sessions.s1!, entryId: tr.entries.p1!, idempotencyKey: randomUUID(), signature: signatureDataUrl(201) });
  await submitAttendance({ token: tr.tokens.PENGAJAR!, sessionId: tr.sessions.s1!, entryId: tr.entries.g1!, idempotencyKey: randomUUID(), signature: signatureDataUrl(202) });

  // 2. FGD Narasumber (siap finalisasi & reopen)
  const org = await db().organizerUnit.findFirstOrThrow({ where: { isActive: true }, select: { id: true } });
  const { id: fgdId } = await createDraft({ createKey: randomUUID(), categoryCode: "FGD" }, actor);
  let v = (await getActivity(fgdId)).version;
  v = (await updateInfo(fgdId, v, { name: "FGD M942 Narasumber (Sintetis)", organizerId: org.id, startDate: past, endDate: past, location: "Ruang FGD M942" }, null, actor)).version;
  await setNonTrainingSchedule(fgdId, v, { mode: "SEKALI", start: "08:00", end: "12:00" }, actor);
  const pFgd = await addManual(fgdId, "UMUM", { kind: "EXTERNAL", name: "Peserta FGD M942", nip: null, positionTitle: "Analis", institution: "Unit Sintetis", rank: null, confirmPossibleDuplicate: true }, actor);
  const nFgd = await addManual(fgdId, "NARASUMBER", { kind: "EXTERNAL", name: "Dr. Narasumber FGD M942", nip: null, positionTitle: "Pakar Simulasi", institution: "Universitas Simulasi", rank: null, confirmPossibleDuplicate: true }, actor);
  const chk = await publishCheck(fgdId);
  await publish(fgdId, (await getActivity(fgdId)).version, chk.ackKey, actor);

  const forms = await db().attendanceForm.findMany({ where: { activityId: fgdId }, select: { id: true, formType: true, token: true } });
  const sess = await db().session.findFirstOrThrow({ where: { activityId: fgdId, auxFormId: null }, select: { id: true } });
  const umumForm = forms.find((f) => f.formType === "UMUM")!;
  const naraForm = forms.find((f) => f.formType === "NARASUMBER")!;
  await setGatePolicy(fgdId, sess.id, umumForm.id, { mode: "PAKSA_BUKA", reason: "Uji M942" }, actor);
  await setGatePolicy(fgdId, sess.id, naraForm.id, { mode: "PAKSA_BUKA", reason: "Uji M942" }, actor);
  await submitAttendance({ token: umumForm.token, sessionId: sess.id, entryId: pFgd.id, idempotencyKey: randomUUID(), signature: signatureDataUrl(203) });
  await submitAttendance({ token: naraForm.token, sessionId: sess.id, entryId: nFgd.id, idempotencyKey: randomUUID(), signature: signatureDataUrl(204) });
  await setGatePolicy(fgdId, sess.id, umumForm.id, { mode: "IKUTI_JADWAL" }, actor);
  await setGatePolicy(fgdId, sess.id, naraForm.id, { mode: "IKUTI_JADWAL" }, actor);

  process.stdout.write(JSON.stringify({ trainingId: tr.id, fgdId }));
}

async function cleanup() {
  await wipeAll();
}

const mode = process.argv[2] ?? "seed";
(mode === "cleanup" ? cleanup() : seed())
  .then(() => db().$disconnect())
  .catch(async (err) => {
    console.error(err);
    await db().$disconnect();
    process.exit(1);
  });
