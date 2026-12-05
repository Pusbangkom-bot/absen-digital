/**
 * Penyemai data SINTETIS E2E M8 Final Recovery (DB uji). `seed` mencetak JSON id SINTETIS; `cleanup` mengosongkan DB uji.
 * - kit: pelatihan TERPUBLIKASI, Seminar Kit aktif + 3 barang, TANPA jadwal (kondisi laporan PO); Check-in aktif dgn jadwal.
 * - mat1 / mat2 / mat5 / mat10 / mat20 / mat30: kegiatan untuk Monitoring Matriks dengan 1, 2, 5, 10, 20, 30 sesi
 *   (16 peserta; nama & unit panjang; sebagian TTD; sesi masa depan, dibatalkan).
 */
import { randomUUID } from "node:crypto";
import { cancelSession, enableAuxForm, getActivity, saveKitConfig, setAuxWindow, setCheckinLocation, setGatePolicy } from "../../src/modules/activities";
import { submitAttendance } from "../../src/modules/attendance";
import { db } from "../../src/shared/db";
import { actor, buildNonTraining, buildTraining, signatureDataUrl, wipeAll } from "../support/attendance-fixtures";

const wib = (d: number) => new Date(Date.now() + 7 * 3600_000 + d * 86_400_000).toISOString().slice(0, 10);
let n = 7300;
const LONG_UNIT = "Pusat Pengembangan Kompetensi Sumber Daya Manusia Bidang Legislatif Sekretariat Jenderal (Sintetis)";
const people = (k: number) =>
  Array.from({ length: k }, (_, i) => ({ key: `p${i + 1}`, name: i === 0 ? "Peserta Sintetis Dengan Nama Lengkap Yang Sangat Panjang Sekali Untuk Uji Tata Letak" : `Peserta Matriks ${String(i + 1).padStart(2, "0")}`, institution: i % 3 === 0 ? LONG_UNIT : "Instansi Sintetis" }));

async function matrix(sessions: number) {
  // Sesi harian; separuh awal sudah lewat (dibuka paksa lalu diikuti jadwal), sisanya masa depan.
  const past = Math.floor(sessions / 2);
  const b = await buildTraining({
    name: `Pelatihan Matriks ${sessions} Sesi (Sintetis)`,
    start: wib(-past),
    end: wib(sessions - past - 1),
    participants: people(16),
    teachers: [{ key: "g1", name: "Pengajar Matriks Satu" }, { key: "g2", name: "Pengajar Matriks Dua" }],
    sessions: Array.from({ length: sessions }, (_, i) => ({ key: `s${i + 1}`, date: wib(i - past), start: "00:00", end: "23:59", title: `Mata Pelatihan ${i + 1} — Topik Sintetis`, teachers: [i % 2 ? "g2" : "g1"] })),
  });
  const ids = Object.values(b.sessions);
  for (let i = 0; i <= past && i < ids.length; i++) {
    for (const f of [b.formIds.PESERTA!, b.formIds.PENGAJAR!]) await setGatePolicy(b.id, ids[i]!, f, { mode: "PAKSA_BUKA", reason: "Data uji matriks" }, actor);
    for (let p = 1; p <= 16; p++) if ((p + i) % 3 !== 0) await submitAttendance({ token: b.tokens.PESERTA!, sessionId: ids[i]!, entryId: b.entries[`p${p}`]!, idempotencyKey: randomUUID(), signature: signatureDataUrl(n++) });
    for (const f of [b.formIds.PESERTA!, b.formIds.PENGAJAR!]) await setGatePolicy(b.id, ids[i]!, f, { mode: "IKUTI_JADWAL" }, actor);
  }
  if (sessions >= 5) {
    const s = await db().session.findUniqueOrThrow({ where: { id: ids[ids.length - 1]! }, select: { version: true } });
    await cancelSession(b.id, ids[ids.length - 1]!, s.version, "Sesi dibatalkan (data uji)", actor);
  }
  return { id: b.id };
}

async function seed() {
  await wipeAll();
  const kit = await buildTraining({
    name: "Pelatihan Jadwal Seminar Kit (Sintetis)",
    start: wib(1),
    end: wib(2),
    participants: people(4),
    teachers: [{ key: "g1", name: "Pengajar Kit" }],
    sessions: [{ key: "s1", date: wib(1), start: "08:00", end: "12:00", title: "Materi Kit", teachers: ["g1"] }],
  });
  await enableAuxForm(kit.id, "SEMINAR_KIT", actor);
  await saveKitConfig(kit.id, null, [{ label: "Tas pelatihan" }], actor);
  await saveKitConfig(kit.id, 1, [{ label: "Tas pelatihan" }, { label: "Modul cetak" }], actor);
  const v2 = await db().kitVersionItem.findMany({ where: { version: { activityId: kit.id, versionNo: 2 } }, orderBy: { position: "asc" }, select: { itemId: true, label: true } });
  await saveKitConfig(kit.id, 2, [...v2.map((i) => ({ id: i.itemId, label: i.label })), { label: "Alat tulis" }], actor);
  await enableAuxForm(kit.id, "CHECKIN", actor);
  await setCheckinLocation(kit.id, "Wisma Sintetis", actor);
  await setAuxWindow(kit.id, "CHECKIN", { startDate: wib(0), startTime: "14:00", endDate: wib(1), endTime: "10:00", reason: "Jadwal check-in" }, actor);
  void getActivity;
  const out: Record<string, { id: string }> = { kit: { id: kit.id } };
  for (const s of [1, 2, 5, 10, 20, 30]) out[`mat${s}`] = await matrix(s);
  const non = await buildNonTraining({ name: "Rapat Matriks Harian (Sintetis)", start: wib(-2), end: wib(2), mode: "HARIAN", startTime: "00:00", endTime: "23:59", participants: people(16) });
  out.nonHarian = { id: non.id };
  process.stdout.write(JSON.stringify(out));
}

const mode = process.argv[2] ?? "seed";
(mode === "cleanup" ? wipeAll() : seed())
  .then(async () => {
    await db().$disconnect();
    process.exit(0);
  })
  .catch(async (e) => {
    console.error(e instanceof Error ? e.message : "seed gagal");
    await db().$disconnect();
    process.exit(1);
  });
