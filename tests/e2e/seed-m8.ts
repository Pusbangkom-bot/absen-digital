/**
 * Penyemai data SINTETIS E2E M8 (DB uji). `seed` mencetak JSON id/token SINTETIS; `cleanup` mengosongkan DB uji.
 * - rapat: Rapat Koordinasi hari ini (terpublikasi, gate dibuka), 1 tanda tangan AKTIF → skenario utama PO.
 * - training: pelatihan hari ini 4 jenis daftar hadir; hanya Check-in yang masih aktif (lainnya dibatalkan).
 * - final: nonpelatihan kemarin yang sudah FINAL → arah Buka Kembali.
 * - empty: Sosialisasi besok tanpa catatan (hapus langsung dari daftar).
 * Tanpa penanda uji coba (mode uji coba dipensiunkan, M8).
 */
import { randomUUID } from "node:crypto";
import { enableAuxForm, getActivity, saveKitConfig, setAuxWindow, setCheckinLocation, setGatePolicy } from "../../src/modules/activities";
import { requestFinalization, runFinalizationOnce } from "../../src/modules/archive";
import { publicState, submitAttendance, voidAttendanceRecord } from "../../src/modules/attendance";
import { db } from "../../src/shared/db";
import { actor, buildNonTraining, buildTraining, signatureDataUrl, wipeAll } from "../support/attendance-fixtures";

const wib = (d: number) => new Date(Date.now() + 7 * 3600_000 + d * 86_400_000).toISOString().slice(0, 10);
let n = 2400;
const sign = (token: string, sessionId: string, entryId: string, extra: object = {}) => submitAttendance({ token, sessionId, entryId, idempotencyKey: randomUUID(), signature: signatureDataUrl(n++), ...extra });
async function setCategory(id: string, code: string) {
  await db().$executeRaw`UPDATE "activity" SET "category_id" = (SELECT "id" FROM "activity_category" WHERE "code" = ${code}) WHERE "id" = ${id}::uuid`;
}

async function seed() {
  await wipeAll();
  const rapat = await buildNonTraining({ name: "Rapat Koordinasi Evaluasi Sintetis", start: wib(0), end: wib(0), mode: "SEKALI", startTime: "00:00", endTime: "23:59", participants: [{ key: "u", name: "Peserta Rapat Hapus" }, { key: "v", name: "Peserta Rapat Kedua" }], forceOpen: true });
  await sign(rapat.tokens.UMUM!, Object.values(rapat.sessions)[0]!, rapat.entries.u!);

  const training = await buildTraining({
    name: "Pelatihan Empat Daftar Hadir Sintetis",
    start: wib(0),
    end: wib(0),
    participants: [{ key: "p1", name: "Peserta Latih Satu" }, { key: "p2", name: "Peserta Latih Dua" }],
    teachers: [{ key: "g1", name: "Pengajar Latih" }],
    sessions: [{ key: "s1", date: wib(0), start: "00:00", end: "23:59", title: "Materi Sintetis", teachers: ["g1"] }],
    forceOpen: true,
  });
  await enableAuxForm(training.id, "SEMINAR_KIT", actor);
  await enableAuxForm(training.id, "CHECKIN", actor);
  await saveKitConfig(training.id, null, [{ label: "Tas pelatihan" }], actor);
  await setCheckinLocation(training.id, "Wisma Sintetis", actor);
  const kw = await setAuxWindow(training.id, "SEMINAR_KIT", { startDate: wib(0), startTime: "00:00", endDate: wib(0), endTime: "23:59", reason: "Atur" }, actor);
  const cw = await setAuxWindow(training.id, "CHECKIN", { startDate: wib(0), startTime: "00:00", endDate: wib(0), endTime: "23:59", reason: "Atur" }, actor);
  const forms = await db().attendanceForm.findMany({ where: { activityId: training.id }, select: { id: true, formType: true, token: true } });
  const kit = forms.find((f) => f.formType === "SEMINAR_KIT")!;
  const chk = forms.find((f) => f.formType === "CHECKIN")!;
  await setGatePolicy(training.id, kw.sessionId, kit.id, { mode: "PAKSA_BUKA", reason: "Uji" }, actor);
  await setGatePolicy(training.id, cw.sessionId, chk.id, { mode: "PAKSA_BUKA", reason: "Uji" }, actor);
  await sign(training.tokens.PESERTA!, training.sessions.s1!, training.entries.p1!);
  await sign(training.tokens.PENGAJAR!, training.sessions.s1!, training.entries.g1!);
  const st = await publicState(kit.token);
  await sign(kit.token, kw.sessionId, training.entries.p1!, { kit: { versionId: st.kit!.versionId, items: [st.kit!.items[0]!.id] } });
  await sign(chk.token, cw.sessionId, training.entries.p2!);
  for (const r of await db().attendanceRecord.findMany({ where: { activityId: training.id, status: "ACTIVE", formId: { not: chk.id } } })) await voidAttendanceRecord(training.id, { recordId: r.id, reasonCode: "SALAH_SESI" }, actor);

  const final = await buildNonTraining({ name: "FGD Evaluasi Final Sintetis", start: wib(-1), end: wib(-1), mode: "SEKALI", participants: [{ key: "u", name: "Peserta FGD" }], forceOpen: true });
  await setCategory(final.id, "FGD");
  const fs = Object.values(final.sessions)[0]!;
  await sign(final.tokens.UMUM!, fs, final.entries.u!);
  await setGatePolicy(final.id, fs, final.formIds.UMUM!, { mode: "IKUTI_JADWAL" }, actor);
  await requestFinalization(final.id, { version: (await getActivity(final.id)).version, reason: "Selesai", confirm: "FINAL", requestKey: randomUUID() }, actor);
  await runFinalizationOnce("seed-m8");

  const empty = await buildNonTraining({ name: "Sosialisasi Program Sintetis", start: wib(1), end: wib(1), mode: "SEKALI", participants: [{ key: "u", name: "Peserta Sosialisasi" }] });
  await setCategory(empty.id, "SOSIALISASI");

  process.stdout.write(
    JSON.stringify({
      rapat: { id: rapat.id, token: rapat.tokens.UMUM },
      training: { id: training.id },
      final: { id: final.id },
      empty: { id: empty.id, token: empty.tokens.UMUM },
    }),
  );
}

const mode = process.argv[2] ?? "seed";
(mode === "cleanup" ? wipeAll() : seed())
  .then(async () => {
    // Finalisasi pada seed menyalakan Chromium & worker merge → tutup agar proses seed selesai.
    const { closeRenderer } = await import("../../src/modules/documents/infrastructure/chromium-renderer");
    await closeRenderer();
    await db().$disconnect();
    process.exit(0);
  })
  .catch(async (e) => {
    console.error(e instanceof Error ? e.message : "seed gagal");
    await db().$disconnect();
    process.exit(1);
  });
