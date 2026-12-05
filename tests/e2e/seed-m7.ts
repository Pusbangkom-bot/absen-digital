/**
 * Penyemai data SINTETIS E2E M7 (DB uji). Mode `seed` mencetak JSON id/token SINTETIS; `cleanup` mengosongkan DB uji.
 * - final: pelatihan kemarin (Peserta, Pengajar, Seminar Kit, Check-in), TTD sebagian, semua gate tertutup → layak final.
 * - correction: pelatihan kemarin, p1 bertanda tangan lalu DIBATALKAN (sesi tertutup) → Izinkan Isi Ulang.
 * - official: pelatihan resmi berarsip (final → dibuka kembali → semua TTD dibatalkan) → negatif (tidak dapat diotorisasi).
 * - other: nonpelatihan dengan pengisi Lainnya.
 * - draft: draf pelatihan di langkah Pengaturan (pilihan Tujuan Kegiatan).
 * Bukti PO uji = `process.env.E2E_PO_PROOF` (acak per eksekusi; tidak pernah dicetak).
 */
import { randomUUID } from "node:crypto";
import { enableAuxForm, getActivity, reopenActivity, saveKitConfig, setAuxWindow, setCheckinLocation, setGatePolicy } from "../../src/modules/activities";
import { requestFinalization, runFinalizationOnce } from "../../src/modules/archive";
import { publicState, submitAttendance, voidAttendanceRecord } from "../../src/modules/attendance";
import { db } from "../../src/shared/db";
import { actor, buildNonTraining, buildTraining, signatureDataUrl, wipeAll } from "../support/attendance-fixtures";

const wib = (d: number) => new Date(Date.now() + 7 * 3600_000 + d * 86_400_000).toISOString().slice(0, 10);
let n = 1300;
const sign = (token: string, sessionId: string, entryId: string, extra: object = {}) => submitAttendance({ token, sessionId, entryId, idempotencyKey: randomUUID(), signature: signatureDataUrl(n++), ...extra });

async function pastTraining(name: string, aux: boolean) {
  const b = await buildTraining({
    name,
    start: wib(-2),
    end: wib(-1),
    participants: [{ key: "p1", name: "Peserta Arsip Satu" }, { key: "p2", name: "Peserta Arsip Dua" }, { key: "p3", name: "Peserta Arsip Tiga" }],
    teachers: [{ key: "g1", name: "Pengajar Arsip" }],
    sessions: [
      { key: "s1", date: wib(-2), start: "08:00", end: "10:00", title: "Etika Administrasi", teachers: ["g1"] },
      { key: "s2", date: wib(-1), start: "08:00", end: "10:00", title: "Tata Naskah Dinas", teachers: ["g1"] },
    ],
    forceOpen: true,
  });
  if (aux) {
    await enableAuxForm(b.id, "SEMINAR_KIT", actor);
    await enableAuxForm(b.id, "CHECKIN", actor);
    await saveKitConfig(b.id, null, [{ label: "Tas pelatihan" }, { label: "Modul ringkas" }, { label: "Pulpen" }], actor);
    await setCheckinLocation(b.id, "Wisma Diklat Sintetis", actor);
    const kw = await setAuxWindow(b.id, "SEMINAR_KIT", { startDate: wib(-2), startTime: "07:00", endDate: wib(-2), endTime: "09:00", reason: "Jadwal" }, actor);
    const cw = await setAuxWindow(b.id, "CHECKIN", { startDate: wib(-3), startTime: "14:00", endDate: wib(-2), endTime: "09:00", reason: "Jadwal" }, actor);
    const forms = await db().attendanceForm.findMany({ where: { activityId: b.id }, select: { id: true, formType: true, token: true } });
    const kit = forms.find((f) => f.formType === "SEMINAR_KIT")!;
    const chk = forms.find((f) => f.formType === "CHECKIN")!;
    await setGatePolicy(b.id, kw.sessionId, kit.id, { mode: "PAKSA_BUKA", reason: "Uji" }, actor);
    await setGatePolicy(b.id, cw.sessionId, chk.id, { mode: "PAKSA_BUKA", reason: "Uji" }, actor);
    const st = await publicState(kit.token);
    await sign(kit.token, kw.sessionId, b.entries.p1!, { kit: { versionId: st.kit!.versionId, items: st.kit!.items.slice(0, 2).map((i) => i.id) } });
    await sign(chk.token, cw.sessionId, b.entries.p2!);
    await setGatePolicy(b.id, kw.sessionId, kit.id, { mode: "IKUTI_JADWAL" }, actor);
    await setGatePolicy(b.id, cw.sessionId, chk.id, { mode: "IKUTI_JADWAL" }, actor);
  }
  for (const e of ["p1", "p2"]) await sign(b.tokens.PESERTA!, b.sessions.s1!, b.entries[e]!);
  await sign(b.tokens.PESERTA!, b.sessions.s2!, b.entries.p1!);
  await sign(b.tokens.PENGAJAR!, b.sessions.s1!, b.entries.g1!);
  for (const s of ["s1", "s2"]) for (const f of ["PESERTA", "PENGAJAR"]) await setGatePolicy(b.id, b.sessions[s]!, b.formIds[f]!, { mode: "IKUTI_JADWAL" }, actor);
  return b;
}

async function seed() {
  await wipeAll();

  const final = await pastTraining("Pelatihan Tata Kelola Arsip Sintetis", true);

  const correction = await pastTraining("Pelatihan Koreksi Kehadiran Sintetis", false);
  const r1 = await db().attendanceRecord.findFirstOrThrow({ where: { activityId: correction.id, rosterEntryId: correction.entries.p1!, sessionId: correction.sessions.s1!, formType: "PESERTA" } });
  await voidAttendanceRecord(correction.id, { recordId: r1.id, reasonCode: "SALAH_SESI" }, actor);

  const official = await pastTraining("Pelatihan Resmi Berarsip Sintetis", false);
  await requestFinalization(official.id, { version: (await getActivity(official.id)).version, reason: "Selesai", confirm: "FINAL", requestKey: randomUUID() }, actor);
  await runFinalizationOnce("seed-m7");
  await reopenActivity(official.id, (await getActivity(official.id)).version, "Koreksi administrasi", "BUKA", actor);
  for (const r of await db().attendanceRecord.findMany({ where: { activityId: official.id, status: "ACTIVE" } })) await voidAttendanceRecord(official.id, { recordId: r.id, reasonCode: "SALAH_NAMA" }, actor);

  const other = await buildNonTraining({ name: "Sosialisasi Terbuka Sintetis", start: wib(0), end: wib(0), mode: "SEKALI", participants: [{ key: "u1", name: "Peserta Terdaftar Sintetis" }], allowOther: true, forceOpen: true });
  const os = Object.values(other.sessions)[0]!;
  await submitAttendance({ token: other.tokens.UMUM!, sessionId: os, other: { name: "Tamu Undangan Sintetis", nip: null, positionTitle: "Narasumber Tamu", institution: "Instansi Fiktif Mitra" }, idempotencyKey: randomUUID(), signature: signatureDataUrl(n++) });

  const draft = await buildTraining({ name: "Draf Simulasi Uji Coba Sintetis", start: wib(3), end: wib(3), participants: [{ key: "x", name: "Peserta Draf" }], teachers: [], sessions: [{ key: "s", date: wib(3), start: "08:00", end: "09:00", title: "Mapel Draf" }], publish: false });
  await db().activity.update({ where: { id: draft.id }, data: { wizardStep: 4 } });

  process.stdout.write(
    JSON.stringify({
      final: { id: final.id },
      correction: { id: correction.id, p1: correction.entries.p1, s1: correction.sessions.s1 },
      official: { id: official.id, token: official.tokens.PESERTA },
      other: { id: other.id },
      draft: { id: draft.id },
    }),
  );
}

const mode = process.argv[2] ?? "seed";
(mode === "cleanup" ? wipeAll().then(() => db().poAuthorizationCredential.deleteMany({})) : seed())
  .then(async () => {
    // Finalisasi pada seed menyalakan Chromium & worker merge → tutup agar proses seed selesai.
    const { closeRenderer } = await import("../../src/modules/documents/infrastructure/chromium-renderer");
    await closeRenderer();
    await db().$disconnect();
    process.exit(0);
  })
  .catch(async (err) => {
    console.error(err instanceof Error ? err.message : "seed gagal");
    await db().$disconnect();
    process.exit(1);
  });
