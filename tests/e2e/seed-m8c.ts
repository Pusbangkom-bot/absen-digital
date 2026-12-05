/**
 * Penyemai data SINTETIS E2E M8 Closeout (DB uji). `seed` mencetak JSON id/token SINTETIS; `cleanup` mengosongkan DB uji.
 * - one: Rapat Koordinasi HARIAN, 16 peserta, 5 sesi (hari ini sedang berlangsung) — 1 QR (skenario masukan PO, sintetis).
 * - two: pelatihan Peserta + Pengajar (sesi hari ini) — 2 QR.
 * - three: pelatihan + Seminar Kit (jendela besok → "belum dibuka") — 3 QR.
 * - four: pelatihan + Seminar Kit + Check-in (jendela hari ini) — 4 QR.
 * - Riwayat: 60 peristiwa admin sintetis (lintas halaman) + 1 peristiwa terlindungi.
 */
import { randomUUID } from "node:crypto";
import { enableAuxForm, saveKitConfig, setAuxWindow, setCheckinLocation } from "../../src/modules/activities";
import { submitAttendance } from "../../src/modules/attendance";
import { recordAudit } from "../../src/modules/audit";
import { db } from "../../src/shared/db";
import { actor, buildNonTraining, buildTraining, signatureDataUrl, wipeAll } from "../support/attendance-fixtures";

const wib = (d: number) => new Date(Date.now() + 7 * 3600_000 + d * 86_400_000).toISOString().slice(0, 10);
let n = 5200;
const people = (p: string, k: number) => Array.from({ length: k }, (_, i) => ({ key: `${p}${i + 1}`, name: `${p === "p" ? "Peserta" : "Pengajar"} Closeout ${String(i + 1).padStart(2, "0")}` }));

async function seed() {
  await wipeAll();
  const one = await buildNonTraining({ name: "Rakor Penyetaraan Dokumen Sintetis", start: wib(-2), end: wib(2), mode: "HARIAN", startTime: "00:00", endTime: "23:59", participants: people("p", 16) });
  await db().$executeRaw`UPDATE "activity" SET "category_id" = (SELECT "id" FROM "activity_category" WHERE "code" = 'RAPAT_KOORDINASI') WHERE "id" = ${one.id}::uuid`;
  const today = Object.values(one.sessions)[2]!;
  await submitAttendance({ token: one.tokens.UMUM!, sessionId: today, entryId: one.entries.p1!, idempotencyKey: randomUUID(), signature: signatureDataUrl(n++) });

  const two = await buildTraining({ name: "Pelatihan Dua QR Sintetis", start: wib(0), end: wib(0), participants: people("p", 4), teachers: people("g", 1), sessions: [{ key: "s1", date: wib(0), start: "00:00", end: "23:59", title: "Materi Pokok", teachers: ["g1"] }] });

  const three = await buildTraining({ name: "Pelatihan Tiga QR Sintetis", start: wib(1), end: wib(1), participants: people("p", 4), teachers: people("g", 1), sessions: [{ key: "s1", date: wib(1), start: "08:00", end: "12:00", title: "Materi Besok", teachers: ["g1"] }] });
  await enableAuxForm(three.id, "SEMINAR_KIT", actor);
  await saveKitConfig(three.id, null, [{ label: "Tas pelatihan" }, { label: "Modul" }], actor);
  await setAuxWindow(three.id, "SEMINAR_KIT", { startDate: wib(1), startTime: "07:00", endDate: wib(1), endTime: "09:00", reason: "Atur" }, actor);

  const four = await buildTraining({ name: "Pelatihan Empat QR Sintetis", start: wib(0), end: wib(1), participants: people("p", 6), teachers: people("g", 2), sessions: [{ key: "s1", date: wib(0), start: "00:00", end: "23:59", title: "Materi Hari Ini", teachers: ["g1"] }] });
  await enableAuxForm(four.id, "SEMINAR_KIT", actor);
  await enableAuxForm(four.id, "CHECKIN", actor);
  await saveKitConfig(four.id, null, [{ label: "Tas pelatihan" }], actor);
  await setCheckinLocation(four.id, "Wisma Sintetis", actor);
  await setAuxWindow(four.id, "SEMINAR_KIT", { startDate: wib(0), startTime: "00:00", endDate: wib(0), endTime: "23:59", reason: "Atur" }, actor);
  await setAuxWindow(four.id, "CHECKIN", { startDate: wib(0), startTime: "00:00", endDate: wib(1), endTime: "12:00", reason: "Atur" }, actor);
  const forms = await db().attendanceForm.findMany({ where: { activityId: four.id }, select: { formType: true, token: true } });
  const tok = Object.fromEntries(forms.map((f) => [f.formType, f.token]));

  const acts = ["activity.publish", "activity.gate.set", "document.download", "auth.login"];
  for (let i = 0; i < 60; i++) await recordAudit({ actorKind: "ADMIN", actorSessionId: "66666666-6666-4666-8666-666666666666", action: acts[i % acts.length]!, entityType: "activity", activityId: one.id });
  await recordAudit({ actorKind: "ADMIN", actorSessionId: "66666666-6666-4666-8666-666666666666", action: "retention.hold.place", entityType: "activity", activityId: one.id, reason: "Penahanan sintetis" });

  process.stdout.write(
    JSON.stringify({
      one: { id: one.id, token: one.tokens.UMUM },
      two: { id: two.id, peserta: two.tokens.PESERTA, pengajar: two.tokens.PENGAJAR },
      three: { id: three.id },
      four: { id: four.id, tokens: tok },
    }),
  );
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
