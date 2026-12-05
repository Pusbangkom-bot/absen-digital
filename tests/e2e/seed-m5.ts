/**
 * Penyemai data SINTETIS E2E M5 (DB uji): beberapa kegiatan dengan sesi terbuka, nama/unit panjang, banyak sesi
 * (matriks), pengajar tidak ditugaskan, peserta tambahan setelah publikasi, Lainnya ber-flag, serta kegiatan untuk
 * uji hapus (draf, terpublikasi kosong, dilindungi). Mode `seed` mencetak JSON id/token SINTETIS.
 */
import { randomUUID } from "node:crypto";
import { addManual, setGatePolicy } from "../../src/modules/activities";
import { submitAttendance } from "../../src/modules/attendance";
import { createPerson } from "../../src/modules/master-data";
import { db } from "../../src/shared/db";
import { actor, buildNonTraining, buildTraining, signatureDataUrl, wipeAll, type Built } from "../support/attendance-fixtures";

const sign = (b: Built, form: string, entryKey: string | null, s: string, other?: { name: string; nip: string | null; positionTitle: string; institution: string }) =>
  submitAttendance({ token: b.tokens[form], sessionId: b.sessions[s]!, entryId: entryKey ? b.entries[entryKey]! : null, other: other ?? null, idempotencyKey: randomUUID(), signature: signatureDataUrl(Math.floor(Math.random() * 900) + 1) });

const LONG_UNIT = "Pusat Pengembangan Kompetensi Sumber Daya Manusia Legislatif Sekretariat Jenderal (Sintetis)";

async function seed() {
  await wipeAll();
  // Pelatihan utama: 30 peserta (beberapa nama/unit panjang), 3 pengajar, 10 sesi (matriks 2 kelompok kolom).
  const participants = Array.from({ length: 30 }, (_, i) => ({
    key: `p${i}`,
    name: i === 3 ? "Peserta Simulasi dengan Nama dan Gelar yang Sangat Panjang, S.Kom., M.T.I." : `Peserta Simulasi ${String.fromCharCode(65 + (i % 26))}${i >= 26 ? i : ""}`,
    nip: i % 5 === 0 ? null : `1990${String(1 + (i % 12)).padStart(2, "0")}012099031${String(i).padStart(3, "0")}`,
    institution: i % 4 === 0 ? LONG_UNIT : `Instansi Fiktif ${1 + (i % 3)}`,
    position: i % 6 === 0 ? "Pengembang Teknologi Pembelajaran Ahli Muda (Sintetis)" : "Analis Sintetis",
  }));
  const sessions = [
    { key: "s1", date: "2026-12-07", start: "08:00", end: "10:15", title: "Microsoft Word Lanjutan", teachers: ["g1"] },
    { key: "s2", date: "2026-12-07", start: "10:30", end: "12:00", title: "Microsoft Excel Lanjutan", teachers: ["g1", "g2"] },
    { key: "s3", date: "2026-12-07", start: "13:00", end: "15:15", title: "Microsoft Excel Lanjutan", teachers: ["g2"] },
    { key: "s4", date: "2026-12-08", start: "08:00", end: "10:15", title: "Microsoft PowerPoint untuk Presentasi Eksekutif dan Laporan Pimpinan", teachers: ["g3"] },
    { key: "s5", date: "2026-12-08", start: "10:30", end: "12:00", title: "Visualisasi Data", teachers: ["g3"] },
    { key: "s6", date: "2026-12-08", start: "13:00", end: "15:00", title: "Studi Kasus I", teachers: ["g1"] },
    { key: "s7", date: "2026-12-09", start: "08:00", end: "10:00", title: "Studi Kasus II", teachers: ["g2"] },
    { key: "s8", date: "2026-12-09", start: "10:15", end: "12:00", title: "Evaluasi Harian", teachers: ["g1"] },
    { key: "s9", date: "2026-12-09", start: "13:00", end: "14:30", title: "Praktik Mandiri", teachers: ["g3"] },
    { key: "s10", date: "2026-12-09", start: "14:45", end: "16:00", title: "Penutupan", teachers: ["g1"] },
  ];
  const t = await buildTraining({
    name: "Pelatihan Microsoft Office Lanjutan untuk Peningkatan Kompetensi Administrasi Perkantoran (Sintetis)",
    start: "2026-12-07",
    end: "2026-12-09",
    participants,
    teachers: [
      { key: "g1", name: "Pengajar Simulasi A", position: "Widyaiswara Ahli Madya (Sintetis)" },
      { key: "g2", name: "Pengajar Simulasi B", position: "Widyaiswara Ahli Muda (Sintetis)" },
      { key: "g3", name: "Pengajar Simulasi C", position: "Praktisi (Sintetis)" },
    ],
    sessions,
  });
  // s1 & s2 dibuka (peserta & pengajar), s3 ditutup manual sebelum jadwal, s5 dibuka kembali dibatalkan? (tetap belum dibuka).
  for (const s of ["s1", "s2"]) {
    await setGatePolicy(t.id, t.sessions[s]!, t.formIds.PESERTA!, { mode: "PAKSA_BUKA", reason: "Uji E2E sintetis" }, actor);
    await setGatePolicy(t.id, t.sessions[s]!, t.formIds.PENGAJAR!, { mode: "PAKSA_BUKA", reason: "Uji E2E sintetis" }, actor);
  }
  for (let i = 0; i < 27; i++) await sign(t, "PESERTA", `p${i}`, "s1");
  for (let i = 0; i < 12; i++) await sign(t, "PESERTA", `p${i}`, "s2");
  await sign(t, "PENGAJAR", "g1", "s1");
  await sign(t, "PENGAJAR", "g1", "s2");
  // Peserta tambahan setelah publikasi (penyebut sesi lampau berubah).
  const late = await addManual(t.id, "PESERTA", { kind: "EXTERNAL", name: "Peserta Tambahan Setelah Publikasi", nip: null, positionTitle: "Analis Sintetis", institution: "Instansi Fiktif 9", rank: null }, actor);

  // Rapat nonpelatihan harian dengan Lainnya + flag.
  await createPerson("EXTERNAL", { name: "Tamu Master Sintetis", nip: "777777777001", positionTitle: "Peneliti", workUnitId: null, institution: "Lembaga Sintetis", rank: null, confirmPossibleDuplicate: true }, actor);
  const r = await buildNonTraining({
    name: "Rapat Koordinasi Evaluasi Program Pengembangan Kompetensi (Sintetis)",
    start: "2026-12-07",
    end: "2026-12-08",
    mode: "HARIAN",
    participants: Array.from({ length: 15 }, (_, i) => ({ key: `u${i}`, name: `Peserta Rapat ${String.fromCharCode(65 + i)}`, institution: i % 3 ? "Biro Sintetis Alfa" : LONG_UNIT })),
    allowOther: true,
    forceOpen: true,
  });
  for (let i = 0; i < 14; i++) await sign(r, "UMUM", `u${i}`, "d1");
  await sign(r, "UMUM", null, "d1", { name: "Tamu Undangan Sintetis", nip: null, positionTitle: "Narasumber", institution: "Instansi Tamu" });
  await sign(r, "UMUM", null, "d1", { name: "Tamu Undangan Sintetis", nip: null, positionTitle: "Narasumber", institution: "Instansi Tamu" });
  await sign(r, "UMUM", null, "d1", { name: "Tamu Ber-NIP Master", nip: "777777777001", positionTitle: "Peneliti", institution: "Lembaga Sintetis" });

  // Kegiatan terjadwal (belum dibuka).
  await buildTraining({ name: "Pelatihan Analisis Kebijakan (Sintetis)", start: "2026-12-14", end: "2026-12-15", participants: [{ key: "a", name: "Peserta Kebijakan A" }, { key: "b", name: "Peserta Kebijakan B" }], teachers: [], sessions: [{ key: "s", date: "2026-12-14", start: "08:00", end: "10:00", title: "Pengantar Kebijakan" }] });
  // Untuk uji hapus: draf, terpublikasi kosong, dilindungi (= pelatihan utama).
  const draft = await buildTraining({ name: "Draf Uji Hapus (Sintetis)", participants: [{ key: "x", name: "Peserta Draf" }], teachers: [], sessions: [{ key: "s", date: "2026-12-07", start: "08:00", end: "09:00", title: "Mapel Draf" }], publish: false });
  const empty = await buildTraining({ name: "FGD Pengembangan Kompetensi — Uji Hapus Logis (Sintetis)", start: "2026-12-20", end: "2026-12-20", participants: [{ key: "e", name: "Peserta FGD" }], teachers: [], sessions: [{ key: "s", date: "2026-12-20", start: "09:00", end: "11:00", title: "Diskusi" }] });

  process.stdout.write(
    JSON.stringify({
      training: { id: t.id, peserta: t.tokens.PESERTA, sessions: t.sessions, entries: t.entries, late: late.id },
      meeting: { id: r.id, umum: r.tokens.UMUM, sessions: r.sessions },
      draft: { id: draft.id },
      empty: { id: empty.id, peserta: empty.tokens.PESERTA },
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
