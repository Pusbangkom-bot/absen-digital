/**
 * Integrasi M3 Activity Management & Scheduling terhadap PostgreSQL uji (absen_test). Seluruh data SINTETIS.
 * Tidak ada transaksi kehadiran/TTD (M4) — kontrak & invariant diuji dengan skema dan layanan M3.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  addFromMaster,
  addManual,
  addUnit,
  cancelSession,
  changeCategory,
  commitScheduleImport,
  createDraft,
  createSession,
  deleteDraft,
  duplicateActivity,
  formQrPreview,
  getActivity,
  getScheduleImport,
  listActivities,
  listRoster,
  listSessions,
  previewScheduleImport,
  previewUnitAdd,
  publish,
  publishCheck,
  refreshFromMaster,
  refreshPreview,
  removeEntry,
  setFormTolerance,
  setGatePolicy,
  setNonTrainingSchedule,
  setOptions,
  setSessionTeachers,
  updateInfo,
  updateSession,
  promoteToMaster,
  activitySummary,
} from "@/modules/activities";
import { createOrganizer, createPerson, createWorkUnit, deletePerson, findReferencesForTest, resetActivities, setPersonStatus, updatePerson } from "./activities-support";
import { db } from "@/shared/db";
import { administrativeSortKey } from "@/shared/domain/administrative-sort";
import { AppError } from "@/shared/errors";
import { customWorkbook, synthNip } from "../support/xlsx-fixtures";
import { forceFinalForTest } from "../support/final-fixture";

const actor = { sessionId: null, requestId: "int-m3" };

async function code(p: Promise<unknown>): Promise<{ code: string; message: string; fields?: Record<string, string> }> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    return { code: (err as AppError).code, message: (err as AppError).message, ...((err as AppError).fields ? { fields: (err as AppError).fields } : {}) };
  }
  throw new Error("diharapkan AppError");
}

async function resetAll() {
  await resetActivities();
  await db().importRow.deleteMany({});
  await db().importBatch.deleteMany({});
  await db().person.deleteMany({});
  await db().workUnit.deleteMany({});
  await db().organizerUnit.deleteMany({});
}

let org: { id: string };
let unitA: { id: string; name: string };
let unitB: { id: string; name: string };
let people: Array<{ id: string; name: string; nip: string | null }>;

async function seedMaster() {
  await createOrganizer({ name: "Unit Penyelenggara Sintetis A" }, actor);
  org = (await db().organizerUnit.findFirstOrThrow({ select: { id: true } }))!;
  unitA = await createWorkUnit("Biro Sintetis A", actor);
  unitB = await createWorkUnit("Biro Sintetis B", actor);
  people = [];
  const mk = async (kind: "INTERNAL" | "EXTERNAL", name: string, nip: string | null, unit: { id: string } | null, rank: string | null, title = "Analis Kebijakan") => {
    const p = await createPerson(kind, { name, nip, positionTitle: title, workUnitId: unit?.id ?? null, institution: kind === "EXTERNAL" ? "Lembaga Sintetis" : null, rank, confirmPossibleDuplicate: true }, actor);
    people.push({ id: p.id, name: p.name, nip: p.nip });
    return p;
  };
  await mk("INTERNAL", "Ahmad Sintetis", synthNip("1975-01-01", 1), unitA, "IV/a", "Kepala Badan Keahlian");
  await mk("INTERNAL", "Budi Sintetis", synthNip("1980-01-01", 2), unitA, "III/c");
  await mk("INTERNAL", "Citra Sintetis", "19800101", unitA, "IX");
  await mk("INTERNAL", "Dodi Sintetis", synthNip("1990-01-01", 4), unitB, "III/a");
  await mk("EXTERNAL", "Eka Eksternal", null, null, null, "Narasumber");
  await mk("EXTERNAL", "Fajar Eksternal", "012345", null, "IV/b", "Dosen");
  await mk("INTERNAL", "Gita Sintetis", synthNip("1985-01-01", 7), unitA, "II/a");
}

async function newTraining(opts: { name?: string; start?: string; end?: string } = {}) {
  const { id } = await createDraft({ createKey: randomUUID(), categoryCode: "PELATIHAN" }, actor);
  const a = await getActivity(id);
  const r = await updateInfo(id, a.version, { name: opts.name ?? "Pelatihan Sintetis", organizerId: org.id, startDate: opts.start ?? "2026-12-07", endDate: opts.end ?? "2026-12-08", location: "Ruang Sintetis" }, null, actor);
  return { id, version: r.version };
}

async function ver(id: string) {
  return (await getActivity(id)).version;
}

beforeAll(async () => {
  await resetAll();
});
beforeEach(async () => {
  await resetAll();
  await seedMaster();
});
afterAll(async () => {
  await resetAll();
  await db().$disconnect();
});

describe("draf & token (AC-03, AC-29)", () => {
  it("pembuatan idempoten (klik ganda paralel → satu draf); pelatihan 2 form, nonpelatihan 1 form; token unik 256 bit", async () => {
    const key = randomUUID();
    const [a, b, c] = await Promise.all([1, 2, 3].map(() => createDraft({ createKey: key, categoryCode: "PELATIHAN" }, actor)));
    expect(new Set([a!.id, b!.id, c!.id]).size).toBe(1);
    expect(await db().activity.count()).toBe(1);
    const forms = await db().attendanceForm.findMany({ where: { activityId: a!.id } });
    expect(forms.map((f) => f.formType).sort()).toEqual(["PENGAJAR", "PESERTA"]);
    for (const f of forms) expect(f.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const nt = await createDraft({ createKey: randomUUID(), categoryCode: "RAPAT_KOORDINASI" }, actor);
    expect((await db().attendanceForm.findMany({ where: { activityId: nt.id } })).map((f) => f.formType).sort()).toEqual(["NARASUMBER", "UMUM"]);
    expect(new Set((await db().attendanceForm.findMany()).map((f) => f.token)).size).toBe(4);
  });

  it("autosave: versi naik; versi lama ditolak (dua perangkat); draf parsial boleh", async () => {
    const { id } = await createDraft({ createKey: randomUUID(), categoryCode: "PELATIHAN" }, actor);
    const v1 = await ver(id);
    const r = await updateInfo(id, v1, { name: "Draf Sebagian", wizardStep: 2 }, null, actor);
    expect(r.version).toBe(v1 + 1);
    expect((await code(updateInfo(id, v1, { name: "Perangkat lain" }, null, actor))).code).toBe("VERSION_CONFLICT");
    const a = await getActivity(id);
    expect(a).toMatchObject({ name: "Draf Sebagian", wizardStep: 2, startDate: null, organizer: null, status: "DRAF" });
    expect((await code(updateInfo(id, a.version, { startDate: "2026-12-08", endDate: "2026-12-07" }, null, actor))).fields?.endDate).toBeTruthy();
  });

  it("ganti kategori lintas jenis butuh konfirmasi reset; token lama diganti; dalam jenis sama tanpa reset", async () => {
    const { id } = await newTraining();
    await addFromMaster(id, "PESERTA", [people[1]!.id], actor);
    const before = await db().attendanceForm.findMany({ where: { activityId: id } });
    const e = await code(changeCategory(id, await ver(id), "RAPAT_KOORDINASI", false, actor));
    expect(e.fields?.category).toBe("CONFIRM_RESET");
    await changeCategory(id, await ver(id), "RAPAT_KOORDINASI", true, actor);
    const after = await db().attendanceForm.findMany({ where: { activityId: id } });
    expect(after.map((f) => f.formType).sort()).toEqual(["NARASUMBER", "UMUM"]);
    expect(after.some((f) => before.some((b) => b.token === f.token))).toBe(false);
    expect(await db().rosterEntry.count({ where: { activityId: id } })).toBe(0);
    const tokenUmum = after.find((f) => f.formType === "UMUM")!.token;
    await changeCategory(id, await ver(id), "FGD", false, actor);
    expect((await db().attendanceForm.findFirstOrThrow({ where: { activityId: id, formType: "UMUM" } })).token).toBe(tokenUmum);
  });

  it("hapus draf: anak dihapus dalam transaksi, master & audit tetap; kegiatan terpublikasi tidak dapat dihapus", async () => {
    const { id } = await newTraining();
    await addFromMaster(id, "PESERTA", [people[1]!.id], actor);
    await createSession(id, { input: { date: "2026-12-07", start: "08:00", end: "10:00", title: "Mapel A" } }, actor);
    await deleteDraft(id, await ver(id), actor);
    expect(await db().activity.count({ where: { id } })).toBe(0);
    expect(await db().person.count()).toBe(people.length);
    expect(await db().auditLog.count({ where: { activityId: id, action: "activity.draft.delete" } })).toBe(1);
    const p = await newTraining();
    await addFromMaster(p.id, "PESERTA", [people[1]!.id], actor);
    await createSession(p.id, { input: { date: "2026-12-07", start: "08:00", end: "10:00", title: "Mapel A" } }, actor);
    await publish(p.id, await ver(p.id), (await publishCheck(p.id)).ackKey, actor);
    expect((await code(deleteDraft(p.id, await ver(p.id), actor))).code).toBe("IN_USE");
  });
});

describe("roster, snapshot, massal (AC-28, AC-30)", () => {
  it("tambah dari master: hanya aktif, lewati yang sudah ada, NIP sama di form ditolak; snapshot = fungsi master", async () => {
    const { id } = await newTraining();
    await setPersonStatus(people[6]!.id, 1, "INACTIVE", null, actor);
    const r = await addFromMaster(id, "PESERTA", [people[0]!.id, people[1]!.id, people[6]!.id], actor);
    expect(r).toMatchObject({ added: 2, skippedInactive: 1, skippedExisting: 0, afterPublish: false });
    const again = await addFromMaster(id, "PESERTA", [people[0]!.id], actor);
    expect(again).toMatchObject({ added: 0, skippedExisting: 1 });
    const e = await db().rosterEntry.findFirstOrThrow({ where: { personId: people[0]!.id } });
    const master = await db().person.findUniqueOrThrow({ where: { id: people[0]!.id } });
    expect(e.snapPositionLevel).toBe("ESELON_I"); // Kepala Badan Keahlian (DEC-102)
    expect(e.sortKey).toBe(administrativeSortKey({ id: "", name: master.fullName, nip: master.nip, kind: "INTERNAL", positionTitle: master.positionTitle, positionLevel: master.positionLevel, rankGrade: master.rankGrade, birthDate: master.birthDate?.toISOString().slice(0, 10) ?? null }));
    expect(e.sortKey).toBe(master.sortKey);
    // Orang yang sama boleh menjadi peserta dan pengajar (form berbeda).
    expect((await addFromMaster(id, "PENGAJAR", [people[0]!.id], actor)).added).toBe(1);
  });

  it("perubahan master TIDAK memutasi roster; refresh manual: pratinjau, alasan, versi, audit", async () => {
    const { id } = await newTraining();
    await addFromMaster(id, "PESERTA", [people[1]!.id], actor);
    const e = await db().rosterEntry.findFirstOrThrow({ where: { activityId: id } });
    const p = await db().person.findUniqueOrThrow({ where: { id: people[1]!.id } });
    await updatePerson(p.id, p.version, { name: "Budi Sintetis, S.H.", nip: p.nip, positionTitle: "Kepala Bagian Sintetis", workUnitId: unitA.id, rank: "III/d" }, actor);
    expect((await db().rosterEntry.findUniqueOrThrow({ where: { id: e.id } })).snapName).toBe("Budi Sintetis");
    const pv = await refreshPreview(id, e.id);
    expect(pv.changed).toEqual(expect.arrayContaining(["name", "positionTitle", "positionLevel", "rank"]));
    expect((await code(refreshFromMaster(id, e.id, e.version, "", actor))).code).toBe("VALIDATION_FAILED");
    await refreshFromMaster(id, e.id, e.version, "Koreksi gelar sesuai SK", actor);
    const after = await db().rosterEntry.findUniqueOrThrow({ where: { id: e.id } });
    expect(after).toMatchObject({ snapName: "Budi Sintetis, S.H.", snapPositionLevel: "ESELON_III", version: e.version + 1 });
    expect((await code(refreshFromMaster(id, e.id, e.version, "ulang", actor))).code).toBe("VERSION_CONFLICT");
    expect(await db().auditLog.count({ where: { activityId: id, action: "activity.roster.refresh_snapshot" } })).toBe(1);
  });

  it("massal per unit: hanya aktif, pratinjau jumlah, lewati yang sudah ada, validasi ulang, tanpa grup tersimpan", async () => {
    const { id } = await newTraining();
    await addFromMaster(id, "PESERTA", [people[1]!.id], actor);
    await setPersonStatus(people[6]!.id, 1, "INACTIVE", null, actor);
    const pv = await previewUnitAdd(id, "PESERTA", unitA.id);
    expect(pv).toMatchObject({ totalActive: 3, alreadyRegistered: 1, netNew: 2 });
    expect(pv.items.find((i) => i.id === people[1]!.id)?.registered).toBe(true);
    expect((await code(addUnit(id, "PESERTA", unitA.id, 5, actor))).code).toBe("VERSION_CONFLICT");
    const r = await addUnit(id, "PESERTA", unitA.id, 2, actor);
    expect(r).toMatchObject({ added: 2, skippedExisting: 1, unitName: "Biro Sintetis A" });
    const tables = await db().$queryRaw<Array<{ n: bigint }>>`SELECT count(*) n FROM information_schema.tables WHERE table_schema = current_schema() AND table_name ILIKE '%group%'`;
    expect(tables[0]!.n).toBe(0n);
    const audit = await db().auditLog.findFirstOrThrow({ where: { activityId: id, action: "activity.roster.add_unit" } });
    expect(audit.changes).toMatchObject({ added: 2, unitName: "Biro Sintetis A" });
  });

  it("manual: validasi master (NIP 6–32), NIP master ditolak, tanpa NIP mirip → konfirmasi, tidak auto-create master; promosi terpisah", async () => {
    const { id } = await newTraining();
    const e1 = await code(addManual(id, "PESERTA", { kind: "INTERNAL", name: "", nip: "12345", positionTitle: "", workUnitId: unitA.id, rank: "III/z" }, actor));
    expect(e1.fields).toMatchObject({ name: expect.any(String), nip: expect.stringMatching(/6–32/), positionTitle: expect.any(String), rank: expect.any(String) });
    expect((await code(addManual(id, "PESERTA", { kind: "INTERNAL", name: "Siapa", nip: people[1]!.nip, positionTitle: "Analis", workUnitId: unitA.id, rank: null }, actor))).fields?.nip).toMatch(/master/);
    const before = await db().person.count();
    const m = await addManual(id, "PESERTA", { kind: "EXTERNAL", name: "Narasumber Manual", nip: null, positionTitle: "Praktisi", institution: "Komunitas Sintetis", rank: null }, actor);
    expect(await db().person.count()).toBe(before);
    expect((await code(addManual(id, "PESERTA", { kind: "EXTERNAL", name: "narasumber  MANUAL", nip: null, positionTitle: "Praktisi", institution: "Komunitas Sintetis", rank: null }, actor))).code).toBe("DUPLICATE");
    await addManual(id, "PESERTA", { kind: "EXTERNAL", name: "narasumber  MANUAL", nip: null, positionTitle: "Praktisi", institution: "Komunitas Sintetis", rank: null, confirmPossibleDuplicate: true }, actor);
    const n = await addManual(id, "PESERTA", { kind: "INTERNAL", name: "Manual Ber-NIP", nip: "00123456", positionTitle: "Analis", workUnitId: unitB.id, rank: "9" }, actor);
    const row = await db().rosterEntry.findUniqueOrThrow({ where: { id: n.id } });
    expect(row).toMatchObject({ snapNip: "00123456", snapRankScheme: "PPPK", snapRankGrade: "IX", origin: "MANUAL", personId: null });
    expect((await code(addManual(id, "PESERTA", { kind: "INTERNAL", name: "Lain", nip: "00123456", positionTitle: "Analis", workUnitId: unitB.id, rank: null }, actor))).fields?.nip).toMatch(/sudah terdaftar/);
    // Promosi ke master: tindakan terpisah; entri tertaut.
    const r = await promoteToMaster(id, m.id, 1, false, actor);
    expect(await db().person.count()).toBe(before + 1);
    expect(await db().rosterEntry.findUniqueOrThrow({ where: { id: m.id } })).toMatchObject({ origin: "MASTER", personId: r.personId });
  });

  it("daftar roster: urutan administratif default & nama A–Z; pencarian NIP; hitungan internal/eksternal/manual", async () => {
    const { id } = await newTraining();
    await addFromMaster(id, "PESERTA", people.map((p) => p.id), actor);
    await addManual(id, "PESERTA", { kind: "EXTERNAL", name: "Zaki Manual", nip: null, positionTitle: "Praktisi", institution: "Komunitas", rank: null }, actor);
    const admin = await listRoster(id, { formType: "PESERTA" });
    expect(admin.items[0]!.name).toBe("Ahmad Sintetis");
    expect(admin.breakdown).toEqual({ total: 8, internal: 5, external: 2, manual: 1, other: 0 });
    const byName = await listRoster(id, { formType: "PESERTA", sort: "name" });
    expect(byName.items.map((i) => i.name)).toEqual([...byName.items.map((i) => i.name)].sort((a, b) => a.localeCompare(b, "id")));
    expect((await listRoster(id, { formType: "PESERTA", q: "012345" })).items.map((i) => i.name)).toEqual(["Fajar Eksternal"]);
    // Eksternal tidak lengkap (tanpa NIP/golongan) setelah kelompok lengkap.
    const names = admin.items.map((i) => i.name);
    expect(names.indexOf("Eka Eksternal")).toBeGreaterThan(names.indexOf("Gita Sintetis"));
  });

  it("FK RESTRICT: master yang dirujuk roster tidak dapat dihapus permanen (findReferences)", async () => {
    const { id } = await newTraining();
    await addFromMaster(id, "PESERTA", [people[3]!.id], actor);
    expect((await findReferencesForTest(people[3]!.id)).length).toBeGreaterThan(0);
    expect((await code(deletePerson(people[3]!.id, 1, actor))).code).toBe("IN_USE");
  });
});

describe("jadwal & pengajar (AC-04)", () => {
  it("identik diblok; mapel sama slot beda = peringatan + konfirmasi → dua ID; ≥3 pengajar; pengajar multi-sesi", async () => {
    const { id } = await newTraining();
    await addFromMaster(id, "PENGAJAR", [people[0]!.id, people[1]!.id, people[4]!.id], actor);
    const teachers = (await listRoster(id, { formType: "PENGAJAR" })).items.map((t) => t.id);
    const s1 = await createSession(id, { input: { date: "2026-12-07", start: "08:00", end: "10:15", title: "Microsoft Word" }, teacherEntryIds: teachers }, actor);
    expect((await code(createSession(id, { input: { date: "2026-12-07", start: "08:00", end: "10:15", title: " microsoft  WORD " } }, actor))).message).toMatch(/identik/);
    const w = await code(createSession(id, { input: { date: "2026-12-07", start: "10:30", end: "12:00", title: "Microsoft Word" } }, actor));
    expect(w.code).toBe("DUPLICATE");
    const s2 = await createSession(id, { input: { date: "2026-12-07", start: "10:30", end: "12:00", title: "Microsoft Word" }, confirmWarnings: true, teacherEntryIds: [teachers[0]!] }, actor);
    expect(s2.id).not.toBe(s1.id);
    const list = await listSessions(id);
    expect(list.sessions[0]!.teachers).toHaveLength(3);
    expect(list.sessions[1]!.teachers.map((t) => t.rosterEntryId)).toEqual([teachers[0]]);
    expect(list.analysis.warnings.some((x) => x.type === "SAME_TITLE_SAME_DAY")).toBe(true);
    // Edit mempertahankan ID; urutan stabil.
    await updateSession(id, s1.id, 1, { input: { date: "2026-12-08", start: "08:00", end: "10:15", title: "Microsoft Word" } }, actor);
    expect((await listSessions(id)).sessions.map((s) => s.id)).toEqual([s2.id, s1.id]);
  });

  it("penugasan hanya roster PENGAJAR kegiatan yang sama (lintas kegiatan & lintas jenis ditolak; juga di tingkat DB)", async () => {
    const a = await newTraining({ name: "A" });
    const b = await newTraining({ name: "B" });
    await addFromMaster(a.id, "PESERTA", [people[1]!.id], actor);
    await addFromMaster(b.id, "PENGAJAR", [people[0]!.id], actor);
    const pesertaA = (await listRoster(a.id, { formType: "PESERTA" })).items[0]!.id;
    const pengajarB = (await listRoster(b.id, { formType: "PENGAJAR" })).items[0]!.id;
    const s = await createSession(a.id, { input: { date: "2026-12-07", start: "08:00", end: "10:00", title: "X" } }, actor);
    expect((await code(setSessionTeachers(a.id, s.id, [pesertaA], null, actor))).message).toMatch(/pengajar aktif/);
    expect((await code(setSessionTeachers(a.id, s.id, [pengajarB], null, actor))).message).toMatch(/pengajar aktif/);
    await expect(db().sessionTeacher.create({ data: { activityId: a.id, sessionId: s.id, rosterEntryId: pengajarB } })).rejects.toThrow();
    await expect(db().sessionTeacher.create({ data: { activityId: a.id, sessionId: s.id, rosterEntryId: pesertaA } })).rejects.toThrow();
    // IDOR: sesi kegiatan A lewat kegiatan B.
    expect((await code(updateSession(b.id, s.id, 1, { input: { date: "2026-12-07", start: "08:00", end: "09:00", title: "Y" } }, actor))).code).toBe("NOT_FOUND");
    expect((await code(removeEntry(b.id, pesertaA, 1, null, actor))).code).toBe("NOT_FOUND");
  });

  it("nonpelatihan: SEKALI 1 sesi kontinu; HARIAN 1 sesi/hari dengan jam per hari; 1 form; tanpa mapel/pengajar", async () => {
    const { id } = await createDraft({ createKey: randomUUID(), categoryCode: "SOSIALISASI" }, actor);
    await updateInfo(id, await ver(id), { name: "Sosialisasi Sintetis", organizerId: org.id, startDate: "2026-12-07", endDate: "2026-12-09" }, null, actor);
    await setNonTrainingSchedule(id, await ver(id), { mode: "SEKALI", start: "08:00", end: "12:00" }, actor);
    let s = await db().session.findMany({ where: { activityId: id } });
    expect(s).toHaveLength(1);
    expect(s[0]!.startsAt.toISOString()).toBe("2026-12-07T01:00:00.000Z");
    expect(s[0]!.endsAt.toISOString()).toBe("2026-12-09T05:00:00.000Z");
    await setNonTrainingSchedule(id, await ver(id), { mode: "HARIAN", start: "08:00", end: "12:00", perDay: { "2026-12-08": { start: "13:00", end: "16:00" } } }, actor);
    s = await db().session.findMany({ where: { activityId: id }, orderBy: { startsAt: "asc" } });
    expect(s.map((x) => [x.localDate.toISOString().slice(0, 10), x.startTime, x.title])).toEqual([["2026-12-07", "08:00", null], ["2026-12-08", "13:00", null], ["2026-12-09", "08:00", null]]);
    expect((await code(createSession(id, { input: { date: "2026-12-07", start: "08:00", end: "09:00", title: "X" } }, actor))).message).toMatch(/frekuensi/);
    expect((await code(addFromMaster(id, "PENGAJAR", [people[0]!.id], actor))).message).toMatch(/tidak sesuai/);
  });
});

describe("publikasi (AC-29, DEC-112)", () => {
  it("gate memblok; peringatan wajib diakui (ackKey); publikasi idempoten; klik ganda paralel aman", async () => {
    const { id } = await newTraining();
    const ev0 = await publishCheck(id);
    expect(ev0.errors.map((e) => e.code)).toEqual(expect.arrayContaining(["SESSIONS", "PARTICIPANTS"]));
    expect((await code(publish(id, await ver(id), null, actor))).code).toBe("VALIDATION_FAILED");
    await addFromMaster(id, "PESERTA", [people[1]!.id], actor);
    await createSession(id, { input: { date: "2026-12-07", start: "08:00", end: "10:00", title: "Mapel A" } }, actor);
    const ev = await publishCheck(id);
    expect(ev.errors).toEqual([]);
    expect(ev.warnings.map((w) => w.code)).toEqual(["TEACHER_MISSING"]);
    expect((await code(publish(id, await ver(id), "salah", actor))).fields?.publish).toBe("ACK_REQUIRED");
    const v = await ver(id);
    const results = await Promise.allSettled([1, 2, 3].map(() => publish(id, v, ev.ackKey, actor)));
    const ok = results.filter((r) => r.status === "fulfilled").map((r) => (r as PromiseFulfilledResult<{ status: string }>).value.status);
    expect(ok.filter((s) => s === "PUBLISHED")).toHaveLength(1);
    expect(await db().auditLog.count({ where: { activityId: id, action: "activity.publish" } })).toBe(1);
    const a = await getActivity(id);
    expect(a).toMatchObject({ status: "DIPUBLIKASIKAN", organizerName: "Unit Penyelenggara Sintetis A" });
    expect(a.publishedAt).not.toBeNull();
  });

  it("nonpelatihan tanpa peserta hanya bila Lainnya aktif; Lainnya hanya nonpelatihan", async () => {
    const { id } = await createDraft({ createKey: randomUUID(), categoryCode: "RAPAT_KOORDINASI" }, actor);
    await updateInfo(id, await ver(id), { name: "Rapat Sintetis", organizerId: org.id, startDate: "2026-12-07", endDate: "2026-12-07" }, null, actor);
    await setNonTrainingSchedule(id, await ver(id), { mode: "SEKALI", start: "09:00", end: "11:00" }, actor);
    expect((await publishCheck(id)).errors.map((e) => e.code)).toContain("PARTICIPANTS");
    await setOptions(id, await ver(id), { allowOther: true }, actor);
    const ev = await publishCheck(id);
    expect(ev.errors).toEqual([]);
    await publish(id, await ver(id), ev.ackKey, actor);
    // Toggle Lainnya setelah publikasi diaudit; frekuensi terkunci.
    await setOptions(id, await ver(id), { allowOther: false }, actor);
    expect((await code(setOptions(id, await ver(id), { attendanceMode: "HARIAN" }, actor))).message).toMatch(/terkunci/);
    const t = await newTraining();
    expect((await code(setOptions(t.id, t.version, { allowOther: true }, actor))).message).toMatch(/nonpelatihan/);
    await expect(db().activity.update({ where: { id: t.id }, data: { allowOther: true } })).rejects.toThrow();
  });
});

describe("pascapublikasi DEC-107 (AC-27) & kontrol buka/tutup (AC-10)", () => {
  it("tambah peserta/pengajar setelah publikasi: token byte-identik, roster lama utuh, after_publish, pengajar hanya pada penugasan", async () => {
    const { id } = await newTraining();
    await addFromMaster(id, "PESERTA", [people[1]!.id, people[3]!.id], actor);
    await addFromMaster(id, "PENGAJAR", [people[0]!.id], actor);
    const t0 = (await listRoster(id, { formType: "PENGAJAR" })).items[0]!.id;
    const s1 = await createSession(id, { input: { date: "2026-12-07", start: "08:00", end: "10:00", title: "Pagi" }, teacherEntryIds: [t0] }, actor);
    const s2 = await createSession(id, { input: { date: "2026-12-08", start: "08:00", end: "10:00", title: "Besok" }, teacherEntryIds: [t0] }, actor);
    await publish(id, await ver(id), (await publishCheck(id)).ackKey, actor);
    const tokens = (await db().attendanceForm.findMany({ where: { activityId: id }, orderBy: { formType: "asc" } })).map((f) => f.token);
    const oldRoster = await db().rosterEntry.findMany({ where: { activityId: id }, orderBy: { id: "asc" } });
    const r = await addFromMaster(id, "PESERTA", [people[5]!.id], actor);
    expect(r).toMatchObject({ added: 1, afterPublish: true });
    await addManual(id, "PESERTA", { kind: "EXTERNAL", name: "Peserta Terlupa", nip: null, positionTitle: "Staf", institution: "Mitra", rank: null }, actor);
    await addFromMaster(id, "PENGAJAR", [people[4]!.id], actor);
    const t1 = (await listRoster(id, { formType: "PENGAJAR" })).items.find((x) => x.name === "Eka Eksternal")!.id;
    // Penugasan ke sesi lampau (s1 berakhir 2026-12-07 10:00 WIB; jam DB uji saat ini setelahnya) wajib alasan.
    const now = (await db().$queryRaw<Array<{ now: Date }>>`SELECT now()`)[0]!.now;
    const s1Past = now >= new Date("2026-12-07T03:00:00Z");
    if (s1Past) expect((await code(setSessionTeachers(id, s1.id, [t0, t1], null, actor))).fields?.reason).toBeTruthy();
    await setSessionTeachers(id, s1.id, [t0, t1], "Pengajar pendamping terlupa dicatat", actor);
    expect((await db().attendanceForm.findMany({ where: { activityId: id }, orderBy: { formType: "asc" } })).map((f) => f.token)).toEqual(tokens);
    const stillOld = await db().rosterEntry.findMany({ where: { id: { in: oldRoster.map((o) => o.id) } }, orderBy: { id: "asc" } });
    expect(stillOld).toEqual(oldRoster);
    const added = await db().rosterEntry.findMany({ where: { activityId: id, addedAfterPublish: true } });
    expect(added).toHaveLength(3);
    const sessions = await listSessions(id);
    expect(sessions.sessions.find((s) => s.id === s1.id)!.teachers.map((t) => t.rosterEntryId)).toEqual([t0, t1]);
    expect(sessions.sessions.find((s) => s.id === s2.id)!.teachers.map((t) => t.rosterEntryId)).toEqual([t0]); // tidak otomatis di sesi lain
    const audits = await db().auditLog.findMany({ where: { activityId: id, action: { startsWith: "activity.roster.add" } } });
    expect(audits.filter((a) => (a.changes as { after_publish?: boolean }).after_publish === true)).toHaveLength(3);
    // Pengeluaran setelah publikasi = status + alasan (tanpa hard delete).
    const e = added[0]!;
    expect((await code(removeEntry(id, e.id, e.version, null, actor))).fields?.reason).toBeTruthy();
    await removeEntry(id, e.id, e.version, "Salah pilih orang", actor);
    expect(await db().rosterEntry.findUniqueOrThrow({ where: { id: e.id } })).toMatchObject({ status: "REMOVED", removedReason: "Salah pilih orang" });
  });

  it("override per sesi × form independen (peserta ≠ pengajar, tidak bocor ke sesi lain); reopen sesi lampau wajib alasan; Ikuti Jadwal reset", async () => {
    const { id } = await newTraining({ start: "2026-01-05", end: "2026-01-06" });
    await addFromMaster(id, "PESERTA", [people[1]!.id], actor);
    const s1 = await createSession(id, { input: { date: "2026-01-05", start: "08:00", end: "10:00", title: "Pagi" } }, actor);
    const s2 = await createSession(id, { input: { date: "2026-01-06", start: "08:00", end: "10:00", title: "Besok" } }, actor);
    const forms = await db().attendanceForm.findMany({ where: { activityId: id } });
    const peserta = forms.find((f) => f.formType === "PESERTA")!;
    const pengajar = forms.find((f) => f.formType === "PENGAJAR")!;
    expect((await code(setGatePolicy(id, s1.id, peserta.id, { mode: "PAKSA_BUKA", reason: "x" }, actor))).message).toMatch(/setelah kegiatan dipublikasikan/);
    await publish(id, await ver(id), (await publishCheck(id)).ackKey, actor);
    expect((await code(setGatePolicy(id, s1.id, peserta.id, { mode: "PAKSA_BUKA" }, actor))).fields?.reason).toBeTruthy();
    const g = await setGatePolicy(id, s1.id, peserta.id, { mode: "PAKSA_BUKA", reason: "Peserta hadir pagi belum mengisi" }, actor);
    expect(g).toMatchObject({ state: "TERBUKA", manual: true, reopenedPast: true });
    const list = await listSessions(id);
    const gate = (sid: string, fid: string) => list.sessions.find((s) => s.id === sid)!.gates.find((x) => x.formId === fid)!;
    expect(gate(s1.id, peserta.id).state).toBe("TERBUKA");
    expect(gate(s1.id, pengajar.id).state).toBe("DITUTUP");
    expect(gate(s2.id, peserta.id).state).toBe("DITUTUP");
    expect(await db().auditLog.count({ where: { activityId: id, action: "activity.gate.reopen_past" } })).toBe(1);
    await setGatePolicy(id, s1.id, peserta.id, { mode: "IKUTI_JADWAL" }, actor);
    expect((await listSessions(id)).sessions.find((s) => s.id === s1.id)!.gates.find((x) => x.formId === peserta.id)!.state).toBe("DITUTUP");
    // Pasangan sesi×form lintas kegiatan ditolak di DB (FK komposit).
    const other = await newTraining({ name: "Lain" });
    const otherForm = await db().attendanceForm.findFirstOrThrow({ where: { activityId: other.id, formType: "PESERTA" } });
    expect((await code(setGatePolicy(id, s1.id, otherForm.id, { mode: "PAKSA_TUTUP" }, actor))).code).toBe("NOT_FOUND");
    await expect(db().sessionFormPolicy.create({ data: { activityId: id, sessionId: s1.id, formId: otherForm.id, formType: "PESERTA" } })).rejects.toThrow();
    // Toleransi form 0–120.
    expect((await code(setFormTolerance(id, await ver(id), peserta.id, 121, 0, actor))).code).toBe("VALIDATION_FAILED");
    await setFormTolerance(id, await ver(id), peserta.id, 15, 30, actor);
    // Sesi dibatalkan tidak terbuka walau dipaksa; pembatalan wajib alasan.
    expect((await code(cancelSession(id, s2.id, 1, null, actor))).fields?.reason).toBeTruthy();
    await cancelSession(id, s2.id, 1, "Mapel ditiadakan", actor);
    expect((await code(setGatePolicy(id, s2.id, peserta.id, { mode: "PAKSA_BUKA", reason: "coba" }, actor))).message).toMatch(/dibatalkan/);
    expect(await db().session.count({ where: { id: s2.id } })).toBe(1);
  });
});

describe("impor jadwal Excel (AC-04, TD-M3-02)", () => {
  const NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const head = `<row r="1"><c r="A1" t="str"><v>Tanggal</v></c><c r="B1" t="str"><v>Waktu Mulai</v></c><c r="C1" t="str"><v>Waktu Selesai</v></c><c r="D1" t="str"><v>Mata Pelatihan</v></c></row>`;
  const row = (r: number, date: string, start: string, end: string, title: string) =>
    `<row r="${r}">${date.startsWith("n:") ? `<c r="A${r}"><v>${date.slice(2)}</v></c>` : `<c r="A${r}" t="str"><v>${date}</v></c>`}${start.startsWith("n:") ? `<c r="B${r}"><v>${start.slice(2)}</v></c>` : `<c r="B${r}" t="str"><v>${start}</v></c>`}<c r="C${r}" t="str"><v>${end}</v></c><c r="D${r}" t="str"><v>${title}</v></c></row>`;
  const book = (rows: string, date1904 = false) =>
    customWorkbook({
      sheets: [{ name: "Jadwal", xml: `<worksheet xmlns="${NS}"><sheetData>${head}${rows}</sheetData></worksheet>` }],
      workbookXml: `<workbook xmlns="${NS}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${date1904 ? `<workbookPr date1904="1"/>` : ""}<sheets><sheet name="Jadwal" sheetId="1" r:id="S1"/></sheets></workbook>`,
    });

  it("serial 1900/1904, teks ISO & Indonesia, pecahan jam → pratinjau tanpa menulis sesi; commit atomik menambah sesi", async () => {
    const { id } = await newTraining();
    await createSession(id, { input: { date: "2026-12-07", start: "13:00", end: "15:00", title: "Sudah Ada" } }, actor);
    const before = await db().session.count({ where: { activityId: id } });
    const { batchId } = await previewScheduleImport(id, { fileName: "jadwal.xlsx", bytes: book([row(2, "n:46363", "n:0.3333333333", "10:15", "Word"), row(3, "7 Desember 2026", "10:30", "12:00", "Word"), row(4, "2026-12-08", "08:00", "10:00", "Excel")].join("")) }, actor);
    expect(await db().session.count({ where: { activityId: id } })).toBe(before);
    const pv = await getScheduleImport(id, batchId);
    expect(pv).toMatchObject({ counts: { NEW: 3, ERROR: 0, DUPLICATE_IN_FILE: 0, CONFLICT: 0 }, canCommit: true, warnings: 2 });
    expect(pv.rows[0]!.value).toEqual({ date: "2026-12-07", start: "08:00", end: "10:15", title: "Word" });
    expect((await code(commitScheduleImport(id, batchId, { acknowledgeWarnings: false }, actor))).fields?.acknowledgeWarnings).toBeTruthy();
    expect(await commitScheduleImport(id, batchId, { acknowledgeWarnings: true }, actor)).toEqual({ created: 3 });
    expect(await db().session.count({ where: { activityId: id } })).toBe(before + 3);
    expect(await db().importRow.count({ where: { batchId } })).toBe(0);
    // 1904.
    const b2 = await previewScheduleImport(id, { fileName: "jadwal.xlsx", bytes: book(row(2, `n:${46363 - 1462 + 1}`, "13:00", "14:00", "Satu Sembilan Nol Empat"), true) }, actor);
    expect((await getScheduleImport(id, b2.batchId)).rows[0]!.value?.date).toBe("2026-12-08");
  });

  it("satu baris jam terbalik / di luar rentang / ganda / identik dengan jadwal → seluruh impor ditahan, 0 tersimpan", async () => {
    const { id } = await newTraining();
    await createSession(id, { input: { date: "2026-12-07", start: "08:00", end: "10:00", title: "Ada" } }, actor);
    const { batchId } = await previewScheduleImport(id, {
      fileName: "jadwal.xlsx",
      bytes: book([row(2, "2026-12-07", "13:00", "14:00", "Valid"), row(3, "2026-12-07", "12:00", "11:00", "Terbalik"), row(4, "2026-12-20", "08:00", "09:00", "Luar"), row(5, "2026-12-08", "08:00", "09:00", "Ganda"), row(6, "2026-12-08", "08:00", "09:00", "ganda"), row(7, "2026-12-07", "08:00", "10:00", "ada"), row(8, "07/12/2026", "08:00", "09:00", "Ambigu")].join("")),
    }, actor);
    const pv = await getScheduleImport(id, batchId);
    expect(pv.counts).toEqual({ NEW: 1, ERROR: 3, DUPLICATE_IN_FILE: 2, CONFLICT: 1 });
    expect(pv.canCommit).toBe(false);
    expect((await code(commitScheduleImport(id, batchId, { acknowledgeWarnings: true }, actor))).code).toBe("IMPORT_BLOCKED");
    expect(await db().session.count({ where: { activityId: id } })).toBe(1);
  });

  it("kedaluwarsa & batch kegiatan lain ditolak; berkas berbahaya ditolak", async () => {
    const a = await newTraining({ name: "A" });
    const b = await newTraining({ name: "B" });
    const { batchId } = await previewScheduleImport(a.id, { fileName: "jadwal.xlsx", bytes: book(row(2, "2026-12-07", "08:00", "09:00", "X")) }, actor);
    expect((await code(getScheduleImport(b.id, batchId))).code).toBe("NOT_FOUND");
    expect((await code(commitScheduleImport(b.id, batchId, { acknowledgeWarnings: true }, actor))).code).toBe("NOT_FOUND");
    await db().importBatch.update({ where: { id: batchId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await code(commitScheduleImport(a.id, batchId, { acknowledgeWarnings: true }, actor))).code).toBe("IMPORT_EXPIRED");
    const xxe = customWorkbook({ sheets: [{ name: "J", xml: `<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><worksheet/>` }] });
    expect((await code(previewScheduleImport(a.id, { fileName: "j.xlsx", bytes: xxe }, actor))).message).toMatch(/DOCTYPE/);
    expect((await code(previewScheduleImport(a.id, { fileName: "j.csv", bytes: Buffer.from("a,b") }, actor))).code).toBe("UNSUPPORTED_FILE");
  });
});

describe("duplikasi (AC-21)", () => {
  it("menyalin konfigurasi/roster/manual/jadwal/penugasan ke DRAF baru; ID & token baru; nonaktif dikecualikan; asal utuh; tanggal wajib ditinjau", async () => {
    const { id } = await newTraining();
    await addFromMaster(id, "PESERTA", [people[1]!.id, people[3]!.id], actor);
    await addManual(id, "PESERTA", { kind: "EXTERNAL", name: "Manual Disalin", nip: null, positionTitle: "Praktisi", institution: "Mitra", rank: null }, actor);
    await addFromMaster(id, "PENGAJAR", [people[0]!.id, people[6]!.id], actor);
    const tch = (await listRoster(id, { formType: "PENGAJAR" })).items;
    const s = await createSession(id, { input: { date: "2026-12-07", start: "08:00", end: "10:00", title: "Mapel" }, teacherEntryIds: tch.map((t) => t.id) }, actor);
    await publish(id, await ver(id), (await publishCheck(id)).ackKey, actor);
    const forms = await db().attendanceForm.findMany({ where: { activityId: id } });
    const peserta = forms.find((f) => f.formType === "PESERTA")!;
    await setGatePolicy(id, s.id, peserta.id, { mode: "PAKSA_TUTUP" }, actor);
    await setFormTolerance(id, await ver(id), peserta.id, 10, 5, actor);
    await setPersonStatus(people[3]!.id, 1, "INACTIVE", null, actor);
    await setPersonStatus(people[6]!.id, 1, "INACTIVE", null, actor);
    const srcBefore = JSON.stringify(await db().activity.findUniqueOrThrow({ where: { id }, include: { forms: true, sessions: true, roster: true } }));
    const key = randomUUID();
    const d = await duplicateActivity(id, { createKey: key, name: "Pelatihan Sintetis (Salinan)", shiftDays: 7 }, actor);
    expect((await duplicateActivity(id, { createKey: key, name: "x", shiftDays: 0 }, actor)).id).toBe(d.id); // idempoten
    expect(d.exceptions.map((e) => e.type).sort()).toEqual(["PERSON_INACTIVE", "PERSON_INACTIVE", "TEACHER_NOT_COPIED"]);
    const copy = await getActivity(d.id);
    expect(copy).toMatchObject({ status: "DRAF", datesReviewed: false, startDate: "2026-12-14", endDate: "2026-12-15", duplicatedFrom: { id } });
    const nForms = await db().attendanceForm.findMany({ where: { activityId: d.id } });
    expect(nForms.some((f) => forms.some((o) => o.token === f.token || o.id === f.id))).toBe(false);
    expect(nForms.find((f) => f.formType === "PESERTA")).toMatchObject({ openBeforeMin: 10, closeAfterMin: 5 });
    expect(await db().sessionFormPolicy.count({ where: { activityId: d.id } })).toBe(0);
    const nSessions = await listSessions(d.id);
    expect(nSessions.sessions).toHaveLength(1);
    expect(nSessions.sessions[0]).toMatchObject({ localDate: "2026-12-14", startTime: "08:00" });
    expect(nSessions.sessions[0]!.id).not.toBe(s.id);
    expect(nSessions.sessions[0]!.teachers).toHaveLength(1);
    expect((await listRoster(d.id, { formType: "PESERTA" })).items.map((i) => i.name).sort()).toEqual(["Budi Sintetis", "Manual Disalin"]);
    expect((await publishCheck(d.id)).errors.map((e) => e.code)).toContain("DATES_REVIEW");
    await updateInfo(d.id, await ver(d.id), { datesReviewed: true }, null, actor);
    expect((await publishCheck(d.id)).errors.map((e) => e.code)).not.toContain("DATES_REVIEW");
    expect(JSON.stringify(await db().activity.findUniqueOrThrow({ where: { id }, include: { forms: true, sessions: true, roster: true } }))).toBe(srcBefore.replace(/"version":\d+/, (m) => m));
  });
});

describe("kontrak snapshot & FINAL (AC-30, OD-12)", () => {
  it("nama penyelenggara di-snapshot saat publikasi; ganti nama master tidak mengubah kegiatan", async () => {
    const { id } = await newTraining();
    await addFromMaster(id, "PESERTA", [people[1]!.id], actor);
    await createSession(id, { input: { date: "2026-12-07", start: "08:00", end: "10:00", title: "A" } }, actor);
    await publish(id, await ver(id), (await publishCheck(id)).ackKey, actor);
    const o = await db().organizerUnit.findUniqueOrThrow({ where: { id: org.id } });
    await db().organizerUnit.update({ where: { id: org.id }, data: { name: "Nama Baru Penyelenggara", nameKey: "nama baru penyelenggara", version: o.version + 1 } });
    expect((await getActivity(id)).organizerName).toBe("Unit Penyelenggara Sintetis A");
  });
  it("FINAL (kontrak skema M7): kegiatan final menolak perubahan apa pun di M3", async () => {
    const { id } = await newTraining();
    await addFromMaster(id, "PESERTA", [people[1]!.id], actor);
    await createSession(id, { input: { date: "2026-12-07", start: "08:00", end: "10:00", title: "A" } }, actor);
    await publish(id, await ver(id), (await publishCheck(id)).ackKey, actor);
    await forceFinalForTest(id);
    expect((await code(updateInfo(id, await ver(id), { name: "X" }, "alasan uji", actor))).message).toMatch(/final/);
    expect((await code(addFromMaster(id, "PESERTA", [people[3]!.id], actor))).message).toMatch(/final/);
    const s = await listSessions(id);
    expect(s.sessions[0]!.gates.every((g) => g.state === "FINAL")).toBe(true);
  });
});

describe("daftar, dashboard, QR", () => {
  it("daftar: filter kategori/status/penyelenggara/tanggal, paginasi server; hitungan nyata", async () => {
    for (let i = 0; i < 23; i++) await createDraft({ createKey: randomUUID(), categoryCode: i % 2 ? "RAPAT_KOORDINASI" : "PELATIHAN" }, actor);
    const t = await newTraining({ name: "Pelatihan Bertanggal" });
    await addFromMaster(t.id, "PESERTA", [people[1]!.id, people[2]!.id], actor);
    const all = await listActivities({ page: 1 });
    expect(all).toMatchObject({ total: 24, pageSize: 20, pageCount: 2 });
    expect((await listActivities({ page: 2 })).items).toHaveLength(4);
    expect((await listActivities({ category: "RAPAT_KOORDINASI" })).total).toBe(11);
    expect((await listActivities({ q: "bertanggal" })).items[0]).toMatchObject({ name: "Pelatihan Bertanggal", participants: 2, status: "DRAF" });
    expect((await listActivities({ organizerId: org.id })).total).toBe(1);
    expect((await listActivities({ from: "2026-12-08", to: "2026-12-31" })).total).toBe(1);
    expect((await listActivities({ from: "2027-01-01" })).total).toBe(0);
    const sum = await activitySummary();
    expect(sum).toMatchObject({ total: 24, drafts: 24 });
  });

  it("QR pratinjau: URL /h/{token} dari APP_BASE_URL; token stabil setelah edit/tambah; tidak ada rute publik", async () => {
    const { id } = await newTraining();
    const q1 = await formQrPreview(id, "PESERTA");
    expect(q1.url).toMatch(/^http:\/\/localhost:3100\/h\/[A-Za-z0-9_-]{43}$/);
    await updateInfo(id, await ver(id), { name: "Nama Baru" }, null, actor);
    await addFromMaster(id, "PESERTA", [people[1]!.id], actor);
    expect((await formQrPreview(id, "PESERTA")).url).toBe(q1.url);
    expect((await formQrPreview(id, "PENGAJAR")).url).not.toBe(q1.url);
    expect((await code(formQrPreview(id, "UMUM"))).code).toBe("NOT_FOUND");
    // Token tidak pernah masuk audit.
    const tokens = (await db().attendanceForm.findMany()).map((f) => f.token);
    const audits = JSON.stringify(await db().auditLog.findMany({ select: { changes: true, reason: true } }));
    for (const t of tokens) expect(audits.includes(t)).toBe(false);
  });
});
