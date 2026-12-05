/**
 * Penyemai data SINTETIS E2E M6 (DB uji): pelatihan dengan TTD sintetis, riwayat buka/tutup manual, peserta
 * tambahan, pengajar rangkap; nonpelatihan harian (Lainnya) & sekali multi-hari; pelatihan tanpa penugasan
 * pengajar; kegiatan terhapus logis (uji 404) dan draf. Mode `seed` mencetak JSON id SINTETIS.
 */
import { randomUUID } from "node:crypto";
import { addManual, deleteActivity, getActivity, setGatePolicy } from "../../src/modules/activities";
import { submitAttendance } from "../../src/modules/attendance";
import { db } from "../../src/shared/db";
import { actor, buildNonTraining, buildTraining, signatureDataUrl, wipeAll, type Built } from "../support/attendance-fixtures";

let n = 1;
const sign = (b: Built, form: string, entryKey: string | null, s: string, other?: { name: string; nip: string | null; positionTitle: string; institution: string }) =>
  submitAttendance({ token: b.tokens[form], sessionId: b.sessions[s]!, entryId: entryKey ? b.entries[entryKey]! : null, other: other ?? null, idempotencyKey: randomUUID(), signature: signatureDataUrl(n++) });

const LONG_UNIT = "Pusat Pengembangan Kompetensi Sumber Daya Manusia Legislatif Sekretariat Jenderal (Sintetis)";

async function seed() {
  await wipeAll();
  const participants = Array.from({ length: 24 }, (_, i) => ({
    key: `p${i}`,
    name: i === 3 ? "Peserta Simulasi dengan Nama dan Gelar yang Sangat Panjang, S.Kom., M.T.I." : `Peserta Simulasi ${String.fromCharCode(65 + (i % 26))}`,
    nip: i % 5 === 0 ? null : `1990${String(1 + (i % 12)).padStart(2, "0")}012099031${String(i).padStart(3, "0")}`,
    institution: i % 4 === 0 ? LONG_UNIT : `Instansi Fiktif ${1 + (i % 3)}`,
    position: i % 6 === 0 ? "Pengembang Teknologi Pembelajaran Ahli Muda (Sintetis)" : "Analis Sintetis",
  }));
  const t = await buildTraining({
    name: "Pelatihan Microsoft Office Lanjutan untuk Peningkatan Kompetensi Administrasi Perkantoran (Sintetis)",
    start: "2026-12-07",
    end: "2026-12-09",
    participants,
    teachers: [
      { key: "g1", name: "Pengajar Simulasi A", position: "Widyaiswara Ahli Madya (Sintetis)" },
      { key: "g2", name: "Pengajar Simulasi B", position: "Widyaiswara Ahli Muda (Sintetis)" },
    ],
    sessions: [
      { key: "s1", date: "2026-12-07", start: "08:00", end: "10:15", title: "Microsoft Word Lanjutan", teachers: ["g1"] },
      { key: "s2", date: "2026-12-07", start: "10:30", end: "12:00", title: "Microsoft Excel Lanjutan", teachers: ["g1", "g2"] },
      { key: "s3", date: "2026-12-08", start: "08:00", end: "10:15", title: "Microsoft PowerPoint untuk Presentasi Eksekutif dan Laporan Pimpinan", teachers: ["g2"] },
      { key: "s4", date: "2026-12-08", start: "10:30", end: "12:00", title: "Microsoft Word Lanjutan", teachers: ["g1"] },
      { key: "s5", date: "2026-12-09", start: "08:00", end: "10:00", title: "Studi Kasus" },
      { key: "s6", date: "2026-12-09", start: "10:15", end: "12:00", title: "Evaluasi", teachers: ["g2"] },
      { key: "s7", date: "2026-12-09", start: "13:00", end: "14:00", title: "Penutupan", teachers: ["g1"] },
    ],
  });
  for (const s of ["s1", "s2"]) {
    await setGatePolicy(t.id, t.sessions[s]!, t.formIds.PESERTA!, { mode: "PAKSA_BUKA", reason: "Uji E2E sintetis" }, actor);
    await setGatePolicy(t.id, t.sessions[s]!, t.formIds.PENGAJAR!, { mode: "PAKSA_BUKA", reason: "Uji E2E sintetis" }, actor);
  }
  for (let i = 0; i < 20; i++) await sign(t, "PESERTA", `p${i}`, "s1");
  for (let i = 0; i < 9; i++) await sign(t, "PESERTA", `p${i}`, "s2");
  await sign(t, "PENGAJAR", "g1", "s1");
  await sign(t, "PENGAJAR", "g1", "s2");
  // Riwayat: s3 dibuka manual lalu ditutup manual (sebelum jadwal) → "pernah dibuka".
  await setGatePolicy(t.id, t.sessions.s3!, t.formIds.PESERTA!, { mode: "PAKSA_BUKA", reason: "Uji coba QR sebelum hari pelaksanaan" }, actor);
  await setGatePolicy(t.id, t.sessions.s3!, t.formIds.PESERTA!, { mode: "PAKSA_TUTUP", reason: "Uji coba selesai" }, actor);
  await addManual(t.id, "PESERTA", { kind: "EXTERNAL", name: "Peserta Tambahan Setelah Publikasi", nip: null, positionTitle: "Analis Sintetis", institution: "Instansi Fiktif 9", rank: null }, actor);

  const r = await buildNonTraining({
    name: "FGD Koordinasi Evaluasi Program Pengembangan Kompetensi (Sintetis)",
    start: "2026-12-07",
    end: "2026-12-08",
    mode: "HARIAN",
    participants: Array.from({ length: 10 }, (_, i) => ({ key: `u${i}`, name: `Peserta FGD ${String.fromCharCode(65 + i)}`, institution: i % 3 ? "Biro Sintetis Alfa" : LONG_UNIT })),
    allowOther: true,
    forceOpen: true,
  });
  for (let i = 0; i < 8; i++) await sign(r, "UMUM", `u${i}`, "d1");
  for (let i = 0; i < 4; i++) await sign(r, "UMUM", `u${i}`, "d2");
  await sign(r, "UMUM", null, "d1", { name: "Tamu Undangan Sintetis", nip: null, positionTitle: "Narasumber", institution: "Instansi Tamu" });

  const once = await buildNonTraining({ name: "Rapat Kerja Tahunan (Sintetis)", start: "2026-12-14", end: "2026-12-16", mode: "SEKALI", participants: [{ key: "a", name: "Peserta Rapat A" }, { key: "b", name: "Peserta Rapat B" }] });
  const noTeacher = await buildTraining({ name: "Pelatihan Analisis Kebijakan (Sintetis)", start: "2026-12-21", end: "2026-12-21", participants: [{ key: "a", name: "Peserta Kebijakan A" }], teachers: [{ key: "g", name: "Pengajar Belum Ditugaskan" }], sessions: [{ key: "s", date: "2026-12-21", start: "08:00", end: "10:00", title: "Pengantar Kebijakan" }] });
  const draft = await buildTraining({ name: "Draf Tidak Diterbitkan (Sintetis)", participants: [{ key: "x", name: "Peserta Draf" }], teachers: [], sessions: [{ key: "s", date: "2026-12-07", start: "08:00", end: "09:00", title: "Mapel Draf" }], publish: false });
  const gone = await buildTraining({ name: "Kegiatan Terhapus Logis (Sintetis)", start: "2026-12-22", end: "2026-12-22", participants: [{ key: "e", name: "Peserta Terhapus" }], teachers: [], sessions: [{ key: "s", date: "2026-12-22", start: "09:00", end: "11:00", title: "Diskusi" }] });
  await deleteActivity(gone.id, (await getActivity(gone.id)).version, "Uji 404 sintetis", "HAPUS", actor);

  process.stdout.write(
    JSON.stringify({
      training: { id: t.id, sessions: t.sessions },
      meeting: { id: r.id },
      once: { id: once.id },
      noTeacher: { id: noTeacher.id },
      draft: { id: draft.id },
      gone: { id: gone.id },
    }),
  );
}

const mode = process.argv[2] ?? "seed";
(mode === "cleanup" ? wipeAll() : seed())
  .then(() => db().$disconnect())
  .catch(async (err) => {
    console.error(err instanceof Error ? err.message : "seed gagal");
    await db().$disconnect();
    process.exit(1);
  });
