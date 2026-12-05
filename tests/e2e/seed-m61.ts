/**
 * Penyemai data SINTETIS E2E M6.1 (DB uji): pelatihan dengan Seminar Kit (dua versi, lengkap/sebagian) & Check-in,
 * satu sesi pembelajaran terbuka dengan TTD sintetis, pelatihan tanpa form pendukung, dan draf di langkah Absensi.
 * Mode `seed` mencetak JSON id/token SINTETIS (hanya DB uji lokal; tidak disimpan ke dokumen).
 */
import { randomUUID } from "node:crypto";
import { enableAuxForm, saveKitConfig, setAuxWindow, setCheckinLocation, setGatePolicy } from "../../src/modules/activities";
import { publicState, submitAttendance } from "../../src/modules/attendance";
import { db } from "../../src/shared/db";
import { actor, buildTraining, signatureDataUrl, wipeAll } from "../support/attendance-fixtures";

const today = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
const shift = (iso: string, d: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + d * 86_400_000).toISOString().slice(0, 10);
const LONG_UNIT = "Pusat Pengembangan Kompetensi Sumber Daya Manusia Legislatif Sekretariat Jenderal (Sintetis)";
let n = 300;

async function seed() {
  await wipeAll();
  const d0 = today();
  const participants = Array.from({ length: 12 }, (_, i) => ({
    key: `p${i}`,
    name: i === 2 ? "Peserta Simulasi dengan Nama dan Gelar yang Sangat Panjang, S.Kom., M.T.I." : `Peserta Kit ${String.fromCharCode(65 + i)}`,
    nip: i % 4 === 0 ? null : `1991${String(1 + (i % 12)).padStart(2, "0")}012099031${String(i).padStart(3, "0")}`,
    institution: i % 3 === 0 ? LONG_UNIT : `Instansi Fiktif ${1 + (i % 3)}`,
    position: "Analis Sintetis",
  }));
  const t = await buildTraining({
    name: "Pelatihan Kepemimpinan Administrator Angkatan Sintetis",
    start: d0,
    end: shift(d0, 2),
    participants,
    teachers: [{ key: "g1", name: "Pengajar Simulasi A" }],
    sessions: [
      { key: "s1", date: d0, start: "00:00", end: "23:59", title: "Kepemimpinan Strategis", teachers: ["g1"] },
      { key: "s2", date: shift(d0, 1), start: "08:00", end: "10:00", title: "Manajemen Perubahan", teachers: ["g1"] },
    ],
  });
  await enableAuxForm(t.id, "SEMINAR_KIT", actor);
  await enableAuxForm(t.id, "CHECKIN", actor);
  await saveKitConfig(t.id, null, [{ label: "Tas pelatihan" }, { label: "Buku catatan" }, { label: "Pulpen" }, { label: "Name tag" }], actor);
  await setCheckinLocation(t.id, "Wisma Diklat Sintetis Blok Melati", actor);
  await setAuxWindow(t.id, "SEMINAR_KIT", { startDate: d0, startTime: "00:00", endDate: d0, endTime: "23:59", reason: "Jadwal uji sintetis" }, actor);
  await setAuxWindow(t.id, "CHECKIN", { startDate: shift(d0, -1), startTime: "14:00", endDate: shift(d0, 1), endTime: "10:00", reason: "Jadwal uji sintetis" }, actor);
  const forms = await db().attendanceForm.findMany({ where: { activityId: t.id }, select: { id: true, formType: true, token: true } });
  const kit = forms.find((f) => f.formType === "SEMINAR_KIT")!;
  const chk = forms.find((f) => f.formType === "CHECKIN")!;
  const kitWindow = (await db().session.findFirstOrThrow({ where: { auxFormId: kit.id } })).id;
  const chkWindow = (await db().session.findFirstOrThrow({ where: { auxFormId: chk.id } })).id;
  const kitSubmit = async (entry: string, pick: (ids: string[]) => string[]) => {
    const st = await publicState(kit.token);
    const ids = st.kit!.items.map((i) => i.id);
    await submitAttendance({ token: kit.token, sessionId: kitWindow, entryId: t.entries[entry]!, idempotencyKey: randomUUID(), signature: signatureDataUrl(n++), kit: { versionId: st.kit!.versionId, items: pick(ids) } });
  };
  await kitSubmit("p0", (ids) => ids);
  await kitSubmit("p1", (ids) => ids);
  await kitSubmit("p2", (ids) => [ids[0]!, ids[2]!]);
  await kitSubmit("p3", (ids) => [ids[1]!]);
  const cur = (await publicState(kit.token)).kit!;
  await saveKitConfig(t.id, 1, [...cur.items.map((i) => ({ id: i.id, label: i.label })), { label: "Flashdisk berisi materi pelatihan dan modul pembelajaran mandiri (sintetis)" }], actor);
  await kitSubmit("p4", (ids) => ids);
  await kitSubmit("p5", (ids) => ids.slice(0, 3));
  for (const e of ["p0", "p1", "p6"]) await submitAttendance({ token: chk.token, sessionId: chkWindow, entryId: t.entries[e]!, idempotencyKey: randomUUID(), signature: signatureDataUrl(n++) });
  await setGatePolicy(t.id, t.sessions.s1!, t.formIds.PESERTA!, { mode: "PAKSA_BUKA", reason: "Uji E2E sintetis" }, actor);
  for (const e of ["p0", "p1", "p2", "p3", "p4"]) await submitAttendance({ token: t.tokens.PESERTA, sessionId: t.sessions.s1!, entryId: t.entries[e]!, idempotencyKey: randomUUID(), signature: signatureDataUrl(n++) });

  const plain = await buildTraining({ name: "Pelatihan Tanpa Administrasi Pendukung (Sintetis)", start: d0, end: d0, participants: [{ key: "a", name: "Peserta Biasa A" }], teachers: [], sessions: [{ key: "s", date: d0, start: "08:00", end: "10:00", title: "Pengantar" }] });
  const draft = await buildTraining({ name: "Draf Pelatihan dengan Administrasi Pendukung (Sintetis)", start: d0, end: d0, participants: [{ key: "x", name: "Peserta Draf" }], teachers: [], sessions: [{ key: "s", date: d0, start: "08:00", end: "09:00", title: "Mapel Draf" }], publish: false });
  await db().activity.update({ where: { id: draft.id }, data: { wizardStep: 4 } });

  process.stdout.write(JSON.stringify({ training: { id: t.id }, kitToken: kit.token, checkToken: chk.token, plain: { id: plain.id }, draft: { id: draft.id } }));
}

const mode = process.argv[2] ?? "seed";
(mode === "cleanup" ? wipeAll() : seed())
  .then(() => db().$disconnect())
  .catch(async (err) => {
    console.error(err instanceof Error ? err.message : "seed gagal");
    await db().$disconnect();
    process.exit(1);
  });
