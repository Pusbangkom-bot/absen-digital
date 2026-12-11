/**
 * Pembentuk data SINTETIS M4 (dipakai uji integrasi, benchmark, dan penyemai E2E). Memakai layanan aplikasi asli.
 * Tanpa nama/NIP/tanda tangan asli.
 */
import { randomUUID } from "node:crypto";
import { addManual, createDraft, createSession, getActivity, publish, publishCheck, setGatePolicy, setNarasumberEnabled, setNonTrainingSchedule, setOptions, updateInfo } from "../../src/modules/activities";
import { db } from "../../src/shared/db";
import { encodePng } from "../../src/shared/image/png";
import { truncateEvidence } from "./evidence-reset";

export const actor = { sessionId: null, requestId: "m4-fixture" };

/** Tanggal WIB deterministik relatif terhadap jam saat uji berjalan (`YYYY-MM-DD`). */
export function wibDaysFromNow(offsetDays: number): string {
  return new Date(Date.now() + 7 * 3600_000 + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

/** Tanda tangan sintetis: kanvas transparan + goresan hitam; `seed` membuat goresan berbeda (hash berbeda). */
export function signaturePng(seed = 1, w = 600, h = 200): Buffer {
  const px = new Uint8Array(w * h * 4);
  for (let s = 0; s < 2 + (seed % 3); s++) {
    for (let x = 30; x < w - 30; x++) {
      const y = Math.round(h / 2 + Math.sin((x + s * 40 + seed * 7) / (22 + (seed % 9))) * (h / 4));
      for (let dy = -2; dy <= 2; dy++) {
        const i = ((y + dy) * w + x) * 4;
        px[i] = px[i + 1] = px[i + 2] = 0;
        px[i + 3] = 255;
      }
    }
  }
  return encodePng(w, h, px, 6);
}
export const signatureDataUrl = (seed = 1) => `data:image/png;base64,${signaturePng(seed).toString("base64")}`;

export type Person = { key: string; name: string; nip?: string | null; institution?: string; position?: string };
export type SessionSpec = { key: string; date: string; start: string; end: string; title: string; teachers?: string[] };

export type Built = {
  id: string;
  tokens: Record<string, string>;
  formIds: Record<string, string>;
  sessions: Record<string, string>;
  entries: Record<string, string>;
  /** Tanggal mulai/selesai kegiatan (`YYYY-MM-DD` WIB) untuk pemanggil uji yang menambah/mengubah sesi. */
  dates?: { start: string; end: string };
};

export async function ensureOrganizer(): Promise<string> {
  const o = await db().organizerUnit.findFirst({ where: { isActive: true }, select: { id: true } });
  if (o) return o.id;
  const created = await db().organizerUnit.create({ data: { name: "Unit Penyelenggara Sintetis M4", nameKey: "unit penyelenggara sintetis m4" }, select: { id: true } });
  return created.id;
}

async function tokensOf(id: string) {
  const forms = await db().attendanceForm.findMany({ where: { activityId: id }, select: { id: true, formType: true, token: true } });
  return { tokens: Object.fromEntries(forms.map((f) => [f.formType, f.token])), formIds: Object.fromEntries(forms.map((f) => [f.formType, f.id])) };
}

export async function publishActivity(id: string) {
  const ev = await publishCheck(id);
  const v = (await getActivity(id)).version;
  await publish(id, v, ev.ackKey, actor);
}

/** Pelatihan terpublikasi: peserta/pengajar manual (eksternal sintetis), sesi + penugasan. Opsi buka paksa semua sesi. */
export async function buildTraining(opts: { name?: string; start?: string; end?: string; participants: Person[]; teachers: Person[]; sessions: SessionSpec[]; forceOpen?: boolean; publish?: boolean }): Promise<Built> {
  const org = await ensureOrganizer();
  const { id } = await createDraft({ createKey: randomUUID(), categoryCode: "PELATIHAN" }, actor);
  const a = await getActivity(id);
  const startDate = opts.start ?? "2026-12-07";
  const endDate = opts.end ?? "2026-12-08";
  await updateInfo(id, a.version, { name: opts.name ?? "Pelatihan Microsoft Office Lanjutan (Sintetis)", organizerId: org, startDate, endDate, location: "Ruang Sintetis" }, null, actor);
  const entries: Record<string, string> = {};
  for (const [formType, list] of [["PESERTA", opts.participants], ["PENGAJAR", opts.teachers]] as const) {
    for (const p of list) {
      const r = await addManual(id, formType, { kind: "EXTERNAL", name: p.name, nip: p.nip ?? null, positionTitle: p.position ?? "Praktisi Simulasi", institution: p.institution ?? "Instansi Fiktif", rank: null, confirmPossibleDuplicate: true }, actor);
      entries[p.key] = r.id;
    }
  }
  const sessions: Record<string, string> = {};
  for (const s of opts.sessions) {
    const r = await createSession(id, { input: { date: s.date, start: s.start, end: s.end, title: s.title }, confirmWarnings: true, teacherEntryIds: (s.teachers ?? []).map((k) => entries[k]!) }, actor);
    sessions[s.key] = r.id;
  }
  if (opts.publish !== false) await publishActivity(id);
  const t = await tokensOf(id);
  if (opts.forceOpen) for (const sid of Object.values(sessions)) for (const fid of Object.values(t.formIds)) await setGatePolicy(id, sid, fid, { mode: "PAKSA_BUKA", reason: "Uji sintetis M4" }, actor);
  return { id, ...t, sessions, entries, dates: { start: startDate, end: endDate } };
}

/** Nonpelatihan terpublikasi (SEKALI/HARIAN), Lainnya opsional, peserta manual. Default `narasumber: false` untuk kompatibilitas fixture M4–M9.4. */
export async function buildNonTraining(opts: { name?: string; categoryCode?: "RAPAT_KOORDINASI" | "SOSIALISASI" | "FGD" | "PRODUKSI_KONTEN" | "LAINNYA"; activityForm?: string | null; start: string; end: string; mode: "SEKALI" | "HARIAN"; startTime?: string; endTime?: string; participants: Person[]; speakers?: Person[]; narasumber?: boolean; allowOther?: boolean; forceOpen?: boolean }): Promise<Built> {
  const org = await ensureOrganizer();
  const catCode = opts.categoryCode ?? "RAPAT_KOORDINASI";
  const { id } = await createDraft({ createKey: randomUUID(), categoryCode: catCode }, actor);
  let v = (await getActivity(id)).version;
  v = (await updateInfo(id, v, { name: opts.name ?? "Rapat Koordinasi Sintetis", organizerId: org, startDate: opts.start, endDate: opts.end, location: "Ruang Sintetis", ...(catCode === "LAINNYA" ? { activityForm: opts.activityForm ?? "Workshop Simulasi" } : {}) }, null, actor)).version;
  const wantNs = opts.narasumber ?? Boolean(opts.speakers?.length);
  if (!wantNs) v = (await setNarasumberEnabled(id, v, false, actor)).version;
  v = (await setNonTrainingSchedule(id, v, { mode: opts.mode, start: opts.startTime ?? "08:00", end: opts.endTime ?? "16:00" }, actor)).version;
  if (opts.allowOther) await setOptions(id, v, { allowOther: true }, actor);
  const entries: Record<string, string> = {};
  for (const p of opts.participants) {
    const r = await addManual(id, "UMUM", { kind: "EXTERNAL", name: p.name, nip: p.nip ?? null, positionTitle: p.position ?? "Praktisi Simulasi", institution: p.institution ?? "Instansi Fiktif", rank: null, confirmPossibleDuplicate: true }, actor);
    entries[p.key] = r.id;
  }
  for (const s of opts.speakers ?? []) {
    const r = await addManual(id, "NARASUMBER", { kind: "EXTERNAL", name: s.name, nip: s.nip ?? null, positionTitle: s.position ?? "Narasumber Simulasi", institution: s.institution ?? "Instansi Fiktif", rank: null, confirmPossibleDuplicate: true }, actor);
    entries[s.key] = r.id;
  }
  await publishActivity(id);
  const t = await tokensOf(id);
  const rows = await db().session.findMany({ where: { activityId: id }, orderBy: { startsAt: "asc" }, select: { id: true } });
  const sessions = Object.fromEntries(rows.map((r, i) => [`d${i + 1}`, r.id]));
  if (opts.forceOpen) {
    for (const sid of Object.values(sessions)) {
      await setGatePolicy(id, sid, t.formIds.UMUM!, { mode: "PAKSA_BUKA", reason: "Uji sintetis M4" }, actor);
      if (wantNs && t.formIds.NARASUMBER) await setGatePolicy(id, sid, t.formIds.NARASUMBER, { mode: "PAKSA_BUKA", reason: "Uji sintetis M9.5" }, actor);
    }
  }
  return { id, ...t, sessions, entries };
}

/**
 * Fixture docs `assets/fixtures/attendance-scenarios.json` (p1/p2 nama sama, g1/g2, s1–s4).
 * Memakai tanggal relatif di masa depan (+7/+8 hari WIB) agar deterministik di tanggal apa pun
 * saat `forceOpen = false` (seluruh sesi dijamin BELUM_DIBUKA tanpa tergantung jam sistem host).
 */
export async function buildScenarioFixture(forceOpen = true): Promise<Built> {
  const day1 = wibDaysFromNow(7);
  const day2 = wibDaysFromNow(8);
  return buildTraining({
    start: day1,
    end: day2,
    participants: [
      { key: "p1", name: "Peserta Simulasi A", institution: "Instansi Fiktif" },
      { key: "p2", name: "Peserta Simulasi A", institution: "Instansi Fiktif Lain" },
    ],
    teachers: [
      { key: "g1", name: "Pengajar Simulasi A", position: "Pengajar Simulasi" },
      { key: "g2", name: "Pengajar Simulasi B", position: "Pengajar Simulasi" },
    ],
    sessions: [
      { key: "s1", date: day1, start: "08:00", end: "10:15", title: "Mapel A", teachers: ["g1"] },
      { key: "s2", date: day1, start: "10:30", end: "12:00", title: "Mapel B", teachers: ["g1", "g2"] },
      { key: "s3", date: day1, start: "13:00", end: "15:15", title: "Mapel C", teachers: ["g2"] },
      { key: "s4", date: day2, start: "08:00", end: "10:15", title: "Mapel A", teachers: ["g1"] },
    ],
    forceOpen,
  });
}

/** Reset data M3/M4 (kehadiran append-only → TRUNCATE; hanya DB uji). */
export async function wipeAll() {
  await truncateEvidence(db());
  await db().personBulkBatch.deleteMany({});
  await db().rateLimitBucket.deleteMany({});
  await db().importRow.deleteMany({});
  await db().importBatch.deleteMany({});
  await db().sessionTeacher.deleteMany({});
  await db().sessionFormPolicy.deleteMany({});
  await db().rosterEntry.deleteMany({});
  await db().session.deleteMany({});
  await db().kitVersionItem.deleteMany({});
  await db().kitVersion.deleteMany({});
  await db().kitItem.deleteMany({});
  await db().attendanceForm.deleteMany({});
  await db().activity.updateMany({ data: { duplicatedFromId: null } });
  await db().activity.deleteMany({});
  await db().person.deleteMany({});
  await db().workUnit.deleteMany({});
  await db().organizerUnit.deleteMany({});
}
