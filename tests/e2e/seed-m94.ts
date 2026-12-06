/**
 * Seed sintetis M9.4 untuk E2E Playwright (`tests/e2e/m94-browser-print-archive.spec.ts`).
 * Hanya menyentuh DB uji `absen_test` melalui `TEST_DATABASE_URL`.
 */
import "dotenv/config";
import { randomUUID } from "node:crypto";
import { enableAuxForm, saveKitConfig, setAuxWindow, setCheckinLocation, setGatePolicy } from "@/modules/activities";
import { publicState, submitAttendance } from "@/modules/attendance";
import { db } from "@/shared/db";
import { actor, buildTraining, signatureDataUrl, wipeAll } from "../support/attendance-fixtures";

const wib = (d: number) => new Date(Date.now() + 7 * 3600_000 + d * 86_400_000).toISOString().slice(0, 10);

async function main() {
  const mode = process.argv[2] ?? "seed";
  if (mode === "cleanup") {
    await wipeAll();
    await db().$disconnect();
    return;
  }
  await wipeAll();
  const b = await buildTraining({
    name: "Pelatihan M94 Browser Print E2E (Sintetis)",
    start: wib(-2),
    end: wib(-1),
    participants: [
      { key: "p1", name: "Peserta E2E Satu", nip: "199001012099051001" },
      { key: "p2", name: "Peserta E2E Dua", nip: "199001012099051002" },
      { key: "p3", name: "Peserta E2E Tiga (Belum Hadir)", nip: "199001012099051003" },
    ],
    teachers: [{ key: "g1", name: "Pengajar E2E Satu", nip: "198001012005011001" }],
    sessions: [
      { key: "s1", date: wib(-2), start: "08:00", end: "10:00", title: "Mapel E2E Satu", teachers: ["g1"] },
      { key: "s2", date: wib(-1), start: "08:00", end: "10:00", title: "Mapel E2E Dua", teachers: ["g1"] },
    ],
    forceOpen: true,
  });
  await enableAuxForm(b.id, "SEMINAR_KIT", actor);
  await enableAuxForm(b.id, "CHECKIN", actor);
  await saveKitConfig(b.id, null, [{ label: "Tas Pelatihan E2E" }, { label: "Modul Cetak E2E" }], actor);
  await setCheckinLocation(b.id, "Wisma E2E Sintetis", actor);
  const kw = await setAuxWindow(b.id, "SEMINAR_KIT", { startDate: wib(-2), startTime: "07:00", endDate: wib(-2), endTime: "09:00", reason: "E2E" }, actor);
  const cw = await setAuxWindow(b.id, "CHECKIN", { startDate: wib(-3), startTime: "14:00", endDate: wib(-2), endTime: "09:00", reason: "E2E" }, actor);
  const auxForms = await db().attendanceForm.findMany({ where: { activityId: b.id, formType: { in: ["SEMINAR_KIT", "CHECKIN"] } } });
  const kit = auxForms.find((f) => f.formType === "SEMINAR_KIT")!;
  const chk = auxForms.find((f) => f.formType === "CHECKIN")!;
  await setGatePolicy(b.id, kw.sessionId, kit.id, { mode: "PAKSA_BUKA", reason: "E2E" }, actor);
  await setGatePolicy(b.id, cw.sessionId, chk.id, { mode: "PAKSA_BUKA", reason: "E2E" }, actor);
  const st = await publicState(kit.token);
  await submitAttendance({ token: kit.token, sessionId: kw.sessionId, entryId: b.entries.p1!, idempotencyKey: randomUUID(), signature: signatureDataUrl(701), kit: { versionId: st.kit!.versionId, items: [st.kit!.items[0]!.id] } });
  await submitAttendance({ token: chk.token, sessionId: cw.sessionId, entryId: b.entries.p1!, idempotencyKey: randomUUID(), signature: signatureDataUrl(702) });
  for (const [s, f] of [
    [kw.sessionId, kit.id],
    [cw.sessionId, chk.id],
  ] as const) {
    await setGatePolicy(b.id, s, f, { mode: "IKUTI_JADWAL" }, actor);
  }
  await submitAttendance({ token: b.tokens.PESERTA!, sessionId: b.sessions.s1!, entryId: b.entries.p1!, idempotencyKey: randomUUID(), signature: signatureDataUrl(703) });
  await submitAttendance({ token: b.tokens.PESERTA!, sessionId: b.sessions.s1!, entryId: b.entries.p2!, idempotencyKey: randomUUID(), signature: signatureDataUrl(704) });
  await submitAttendance({ token: b.tokens.PENGAJAR!, sessionId: b.sessions.s1!, entryId: b.entries.g1!, idempotencyKey: randomUUID(), signature: signatureDataUrl(705) });
  for (const s of ["s1", "s2"]) {
    for (const f of ["PESERTA", "PENGAJAR"]) {
      await setGatePolicy(b.id, b.sessions[s]!, b.formIds[f]!, { mode: "IKUTI_JADWAL" }, actor);
    }
  }
  process.stdout.write(JSON.stringify({ activityId: b.id, pesertaToken: b.tokens.PESERTA! }));
  await db().$disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
