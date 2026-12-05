/**
 * Integrasi M5 — kontrak metrik monitoring (R/H/B/A/T/P), status sel, Monitoring Center, salin daftar, detail
 * identitas on demand, dan Hapus Kegiatan (permanen/logis/dilindungi, balapan dengan submit). DATA SINTETIS.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { addFromMaster, addManual, cancelSession, deleteActivity, deletePreview, duplicateActivity, getActivity, listActivities, activitySummary, setGatePolicy, updateInfo } from "@/modules/activities";
import { publicState, submitAttendance } from "@/modules/attendance";
import { createPerson, deletePerson } from "@/modules/master-data";
import { activityMonitoring, entryDetail, metrics, missingNames, monitoringCenter } from "@/modules/monitoring";
import { db } from "@/shared/db";
import { AppError } from "@/shared/errors";
import { actor, buildNonTraining, buildScenarioFixture, buildTraining, signatureDataUrl, wipeAll, type Built } from "../support/attendance-fixtures";
import { forceFinalForTest } from "../support/final-fixture";

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    if (err instanceof AppError) return err.code;
    throw err;
  }
  return "OK";
}
const sign = (b: Built, form: string, entry: string | null, session: string, other?: { name: string; nip: string | null; positionTitle: string; institution: string }) =>
  submitAttendance({ token: b.tokens[form], sessionId: b.sessions[session]!, entryId: entry ? b.entries[entry]! : null, other: other ?? null, idempotencyKey: randomUUID(), signature: signatureDataUrl(Math.floor(Math.random() * 999)) });

beforeEach(async () => {
  await wipeAll();
});
afterAll(async () => {
  await wipeAll();
  await db().$disconnect();
});

describe("kontrak metrik (domain)", () => {
  it("R/H/B/A/T/P: contoh 30/27/3 → 90%; R=0 → —; tidak layak dihitung → B & P —; tidak pernah > 100%", () => {
    expect(metrics({ R: 30, H: 27, A: 3 }, true)).toMatchObject({ B: 3, T: 30, P: 0.9 });
    expect(metrics({ R: 31, H: 27, A: 3 }, true).P!).toBeCloseTo(0.8710, 3);
    expect(metrics({ R: 0, H: 0, A: 4 }, true)).toMatchObject({ B: 0, P: null, T: 4 });
    expect(metrics({ R: 5, H: 0, A: 0 }, false)).toMatchObject({ B: null, P: null });
    const odd = metrics({ R: 2, H: 3, A: 0 }, true);
    expect(odd.P).toBeLessThanOrEqual(1);
    expect(odd.anomaly).toBe(1);
  });
});

describe("monitoring per kegiatan", () => {
  it("peserta & pengajar per sesi; peserta tambahan menambah penyebut sesi lampau; T = query independen", async () => {
    const b = await buildScenarioFixture(true);
    await sign(b, "PESERTA", "p1", "s1");
    await sign(b, "PENGAJAR", "g1", "s2");
    let m = await activityMonitoring(b.id, { formType: "PESERTA", sessionId: b.sessions.s1 });
    const s1 = m.sessions.find((s) => s.id === b.sessions.s1)!;
    expect(s1.metrics).toMatchObject({ R: 2, H: 1, B: 1, A: 0, T: 1, P: 0.5 });
    expect(m.list!.counts).toEqual({ ALL: 2, SUDAH: 1, BELUM: 1 });
    expect(JSON.stringify(m)).not.toMatch(/nip/i);
    // Pengajar: penyebut = penugasan sesi (s2 punya 2 pengajar).
    const t = await activityMonitoring(b.id, { formType: "PENGAJAR", sessionId: b.sessions.s2 });
    expect(t.sessions.find((s) => s.id === b.sessions.s2)!.metrics).toMatchObject({ R: 2, H: 1, B: 1, P: 0.5 });
    expect(t.sessions.find((s) => s.id === b.sessions.s1)!.metrics).toMatchObject({ R: 1, H: 0, B: 1 });
    // Peserta tambahan oleh admin setelah publikasi → tercantum di seluruh sesi (DEC-113).
    await addManual(b.id, "PESERTA", { kind: "EXTERNAL", name: "Peserta Terlambat Sintetis", nip: null, positionTitle: "Praktisi", institution: "Instansi Fiktif", rank: null }, actor);
    m = await activityMonitoring(b.id, { formType: "PESERTA", sessionId: b.sessions.s1 });
    expect(m.sessions.find((s) => s.id === b.sessions.s1)!.metrics).toMatchObject({ R: 3, H: 1, B: 2 });
    expect(m.list!.items.find((i) => i.name === "Peserta Terlambat Sintetis")).toMatchObject({ status: "BELUM", late: true });
    // Konsistensi dengan query independen.
    const indep = await db().attendanceRecord.count({ where: { sessionId: b.sessions.s1, formId: b.formIds.PESERTA, status: "ACTIVE" } });
    expect(m.sessions.find((s) => s.id === b.sessions.s1)!.metrics.T).toBe(indep);
    // Agregat = jumlah H dan R (bukan rata-rata persentase).
    const sum = m.sessions.filter((s) => s.countable);
    expect(m.overall.H).toBe(sum.reduce((n, s) => n + s.metrics.H, 0));
    expect(m.overall.R).toBe(sum.reduce((n, s) => n + s.metrics.R, 0));
  });

  it("belum dibuka / ditutup manual sebelum jadwal / dibatalkan → bukan 'belum mengisi' (— )", async () => {
    const b = await buildScenarioFixture(false);
    await setGatePolicy(b.id, b.sessions.s2!, b.formIds.PESERTA!, { mode: "PAKSA_TUTUP" }, actor);
    await cancelSession(b.id, b.sessions.s3!, (await db().session.findUniqueOrThrow({ where: { id: b.sessions.s3! } })).version, "Batal uji", actor);
    const m = await activityMonitoring(b.id, { formType: "PESERTA" });
    const by = (k: string) => m.sessions.find((s) => s.id === b.sessions[k])!;
    expect(by("s1")).toMatchObject({ availability: "BELUM_DIBUKA", countable: false });
    expect(by("s1").metrics).toMatchObject({ B: null, P: null });
    expect(by("s2").availability).toBe("DITUTUP_BELUM_DIBUKA");
    expect(by("s3")).toMatchObject({ availability: "DIBATALKAN", countable: false });
    expect(m.selectionReason).toBe("FIRST");
    const s3 = await activityMonitoring(b.id, { formType: "PESERTA", sessionId: b.sessions.s3 });
    expect(s3.list!.items.every((i) => i.status === "DIBATALKAN")).toBe(true);
    expect(await code(missingNames(b.id, "PESERTA", b.sessions.s1!))).toBe("VALIDATION_FAILED");
    expect(m.pollMs).toBe(30_000);
    // Sesi dibuka → interval 15 s; dipilih otomatis (sesi terbuka paling awal).
    await setGatePolicy(b.id, b.sessions.s4!, b.formIds.PESERTA!, { mode: "PAKSA_BUKA", reason: "uji" }, actor);
    const m2 = await activityMonitoring(b.id, { formType: "PESERTA" });
    expect(m2.pollMs).toBe(15_000);
    expect(m2.selectedSessionId).toBe(b.sessions.s4);
    expect(m2.selectionReason).toBe("EARLIEST_OPEN");
  });

  it("matriks: pengajar tidak ditugaskan, footer = seluruh roster (bukan halaman), kolom bertahap; mapel sama beda jam = kolom berbeda", async () => {
    const b = await buildScenarioFixture(true);
    await sign(b, "PENGAJAR", "g1", "s1");
    const mx = await activityMonitoring(b.id, { formType: "PENGAJAR", view: "matrix" });
    const g1 = mx.matrix!.rows.find((r) => r.name === "Pengajar Simulasi A")!;
    const st = (sid: string) => g1.cells.find((c) => c.sessionId === b.sessions[sid])!.status;
    expect([st("s1"), st("s2"), st("s3"), st("s4")]).toEqual(["SUDAH", "BELUM", "TIDAK_DITUGASKAN", "BELUM"]);
    expect(g1.filled).toBe(1);
    expect(g1.relevant).toBe(3);
    // Banyak peserta & sesi: paging orang 25, kolom 8.
    const people = Array.from({ length: 30 }, (_, i) => ({ key: `p${i}`, name: `Peserta Matriks ${String(i).padStart(2, "0")}` }));
    const sessions = Array.from({ length: 10 }, (_, i) => ({ key: `s${i}`, date: "2026-12-07", start: `${String(7 + i).padStart(2, "0")}:00`, end: `${String(7 + i).padStart(2, "0")}:45`, title: i < 2 ? "Mapel Sama" : `Mapel ${i}` }));
    const big = await buildTraining({ participants: people, teachers: [], sessions, forceOpen: true });
    for (let i = 0; i < 27; i++) await sign(big, "PESERTA", `p${i}`, "s0");
    const p1 = await activityMonitoring(big.id, { formType: "PESERTA", view: "matrix", page: 1 });
    expect(p1.matrix!.rows).toHaveLength(25);
    expect(p1.matrix!.columns).toHaveLength(6);
    expect(p1.matrix!.colPageCount).toBe(2);
    expect(p1.sessions.find((s) => s.id === big.sessions.s0)!.metrics).toMatchObject({ R: 30, H: 27, B: 3, P: 0.9 });
    const c2 = await activityMonitoring(big.id, { formType: "PESERTA", view: "matrix", colPage: 2, page: 2 });
    expect(c2.matrix!.columns).toHaveLength(4);
    expect(c2.matrix!.rows).toHaveLength(5);
    // Salin daftar: SELURUH yang belum mengisi (lintas halaman), urut administratif, tanpa NIP.
    const miss = await missingNames(big.id, "PESERTA", big.sessions.s0!);
    expect(miss.names).toHaveLength(3);
    expect(miss.names).toEqual(["Peserta Matriks 27", "Peserta Matriks 28", "Peserta Matriks 29"]);
    // Filter nama tidak mengubah statistik sesi.
    const f = await activityMonitoring(big.id, { formType: "PESERTA", sessionId: big.sessions.s0, q: "Matriks 0", filter: "BELUM" });
    expect(f.list!.total).toBe(0);
    expect(f.list!.counts).toEqual({ ALL: 30, SUDAH: 27, BELUM: 3 });
    expect(f.sessions.find((s) => s.id === big.sessions.s0)!.metrics.R).toBe(30);
  });

  it("Lainnya: A terpisah dari penyebut; R=0 + Lainnya → P —; identitas Lainnya di hari berikutnya tetap A; flag read-only", async () => {
    const n = await buildNonTraining({ start: "2026-12-07", end: "2026-12-08", mode: "HARIAN", participants: [{ key: "u", name: "Peserta Rapat Terdaftar" }], allowOther: true, forceOpen: true });
    await sign(n, "UMUM", "u", "d1");
    const o = { name: "Tamu Monitoring", nip: null, positionTitle: "Tamu", institution: "Instansi Tamu" };
    await sign(n, "UMUM", null, "d1", o);
    await sign(n, "UMUM", null, "d1", { ...o });
    const m = await activityMonitoring(n.id, { sessionId: n.sessions.d1 });
    expect(m.formType).toBe("UMUM");
    expect(m.sessions[0]!.metrics).toMatchObject({ R: 1, H: 1, B: 0, A: 2, T: 3, P: 1 });
    expect(m.others!).toHaveLength(2);
    expect(m.others!.filter((x) => x.possibleDuplicate)).toHaveLength(1);
    const tamu = m.others![0]!.entryId;
    await submitAttendance({ token: n.tokens.UMUM, sessionId: n.sessions.d2!, entryId: tamu, idempotencyKey: randomUUID(), signature: signatureDataUrl(77) });
    const d2 = await activityMonitoring(n.id, { sessionId: n.sessions.d2 });
    expect(d2.sessions[1]!.metrics).toMatchObject({ R: 1, H: 0, A: 1, P: 0 });
    const only = await buildNonTraining({ start: "2026-12-07", end: "2026-12-07", mode: "SEKALI", participants: [], allowOther: true, forceOpen: true });
    await sign(only, "UMUM", null, "d1", o);
    const mo = await activityMonitoring(only.id, {});
    expect(mo.sessions[0]!.metrics).toMatchObject({ R: 0, H: 0, A: 1, T: 1, P: null });
  });

  it("detail identitas on demand: NIP utuh + catatan; tanpa TTD; akses diaudit tanpa NIP; entri kegiatan lain ditolak", async () => {
    const b = await buildTraining({ participants: [{ key: "p", name: "Peserta Detail", nip: "199001012099031002" }], teachers: [], sessions: [{ key: "s", date: "2026-12-07", start: "08:00", end: "09:00", title: "Mapel D" }], forceOpen: true });
    await sign(b, "PESERTA", "p", "s");
    const d = await entryDetail(b.id, b.entries.p!, actor);
    expect(d.nip).toBe("199001012099031002");
    expect(d.records).toHaveLength(1);
    expect(JSON.stringify(d)).not.toMatch(/png|signature|sha256|integrity/i);
    const audit = await db().auditLog.findFirstOrThrow({ where: { action: "monitoring.identity.view" } });
    expect(JSON.stringify({ ...audit, id: String(audit.id) })).not.toContain("199001012099031002");
    const other = await buildScenarioFixture(true);
    expect(await code(entryDetail(other.id, b.entries.p!, actor))).toBe("NOT_FOUND");
  });
});

describe("Monitoring Center", () => {
  it("KPI pada cakupan filter yang sama; draf & terhapus tidak dimonitor; filter nama kegiatan; urutan aktif dulu", async () => {
    const a = await buildScenarioFixture(true);
    await sign(a, "PESERTA", "p1", "s1");
    await buildScenarioFixture(false); // terpublikasi, belum dibuka
    await buildTraining({ name: "Draf Tidak Dimonitor", participants: [{ key: "x", name: "X" }], teachers: [], sessions: [{ key: "s", date: "2026-12-07", start: "08:00", end: "09:00", title: "M" }], publish: false });
    const c = await monitoringCenter({});
    expect(c.total).toBe(2);
    expect(c.items[0]!.id).toBe(a.id);
    expect(c.items[0]!.openPairs).toBe(8); // 4 sesi × 2 form
    expect(c.kpi.openPairs).toBe(8);
    expect(c.kpi.records).toBe(1);
    // Belum mengisi = Σ(R − H) atas pasangan terbuka: peserta 4×2 − 1 + pengajar (1+2+1+1) = 12.
    expect(c.kpi.missingActive).toBe(12);
    expect(c.pollMs).toBe(15_000);
    expect(c.items.map((i) => i.name)).not.toContain("Draf Tidak Dimonitor");
    // Hapus logis kegiatan terpublikasi tanpa catatan → hilang dari Monitoring/daftar/ringkasan.
    const b = c.items[1]!;
    await deleteActivity(b.id, (await getActivity(b.id)).version, "Uji hapus logis", "HAPUS", actor);
    const c2 = await monitoringCenter({});
    expect(c2.total).toBe(1);
    expect((await listActivities({})).items.map((i) => i.id)).not.toContain(b.id);
    expect((await activitySummary()).total).toBe(2);
    expect((await monitoringCenter({ q: "tidak ada yang cocok" })).total).toBe(0);
  });
});

describe("Hapus Kegiatan (M5 §10)", () => {
  it("draf: hapus permanen konfigurasi (anak dihapus), master tidak tersentuh, alasan wajib, audit", async () => {
    const person = await createPerson("EXTERNAL", { name: "Orang Master Draf", nip: null, positionTitle: "Analis", workUnitId: null, institution: "Lembaga", rank: null, confirmPossibleDuplicate: true }, actor);
    const d = await buildTraining({ participants: [{ key: "x", name: "Peserta Draf" }], teachers: [{ key: "g", name: "Pengajar Draf" }], sessions: [{ key: "s", date: "2026-12-07", start: "08:00", end: "09:00", title: "M", teachers: ["g"] }], publish: false });
    await addFromMaster(d.id, "PESERTA", [person.id], actor);
    const pv = await deletePreview(d.id);
    expect(pv).toMatchObject({ mode: "PERMANENT", records: 0, confirmationText: null });
    const v = (await getActivity(d.id)).version;
    expect(await code(deleteActivity(d.id, v, "  ", null, actor))).toBe("VALIDATION_FAILED");
    expect(await code(deleteActivity(d.id, v - 1, "Uji", null, actor))).toBe("VERSION_CONFLICT");
    expect(await deleteActivity(d.id, v, "Draf uji tidak dipakai", null, actor)).toEqual({ mode: "PERMANENT" });
    expect(await db().activity.count({ where: { id: d.id } })).toBe(0);
    expect(await db().rosterEntry.count({ where: { activityId: d.id } })).toBe(0);
    expect(await db().person.count({ where: { id: person.id } })).toBe(1);
    expect(await db().auditLog.count({ where: { action: "activity.delete_permanent", activityId: d.id } })).toBe(1);
  });

  it("terpublikasi tanpa catatan: hapus LOGIS (tombstone), QR/tautan nonaktif, token tidak berubah, akses admin & mutasi ditolak, master tetap terlindungi", async () => {
    const person = await createPerson("EXTERNAL", { name: "Orang Master Publik", nip: null, positionTitle: "Analis", workUnitId: null, institution: "Lembaga", rank: null, confirmPossibleDuplicate: true }, actor);
    const b = await buildScenarioFixture(true);
    await addFromMaster(b.id, "PESERTA", [person.id], actor);
    const tokenBefore = (await db().attendanceForm.findMany({ where: { activityId: b.id }, orderBy: { formType: "asc" } })).map((f) => f.token);
    const pv = await deletePreview(b.id);
    // M8 (Master Prompt M8 §4.3): ketik HAPUS digantikan satu konfirmasi eksplisit + alasan wajib.
    expect(pv).toMatchObject({ mode: "LOGICAL", confirmationText: null });
    const v = (await getActivity(b.id)).version;
    expect(await code(deleteActivity(b.id, v, "", null, actor))).toBe("VALIDATION_FAILED");
    expect(await deleteActivity(b.id, v, "Kegiatan batal", "HAPUS", actor)).toEqual({ mode: "LOGICAL" });
    const row = await db().activity.findUniqueOrThrow({ where: { id: b.id } });
    expect(row.deletedAt).not.toBeNull();
    expect((await db().attendanceForm.findMany({ where: { activityId: b.id }, orderBy: { formType: "asc" } })).map((f) => f.token)).toEqual(tokenBefore);
    expect(await code(getActivity(b.id))).toBe("NOT_FOUND");
    expect(await code(publicState(b.tokens.PESERTA))).toBe("FORM_NOT_FOUND");
    expect(await code(sign(b, "PESERTA", "p1", "s1"))).toBe("FORM_NOT_FOUND");
    expect(await code(activityMonitoring(b.id, {}))).toBe("NOT_FOUND");
    expect(await code(updateInfo(b.id, row.version, { name: "X" }, "x", actor))).toBe("NOT_FOUND");
    expect(await code(duplicateActivity(b.id, { createKey: randomUUID(), name: "Dup", shiftDays: null }, actor))).toBe("NOT_FOUND");
    expect(await code(deletePreview(b.id))).toBe("NOT_FOUND");
    // Master tetap terlindungi karena pernah dipakai pada kegiatan terpublikasi (DEC-100).
    expect(await code(deletePerson(person.id, (await db().person.findUniqueOrThrow({ where: { id: person.id } })).version, actor))).toBe("IN_USE");
    expect(await db().auditLog.count({ where: { action: "activity.delete_logical", activityId: b.id } })).toBe(1);
  });

  it("dilindungi: ada catatan (termasuk Lainnya/pengajar) atau FINAL → ditolak tanpa tombol commit; catatan & TTD utuh", async () => {
    const b = await buildScenarioFixture(true);
    await sign(b, "PENGAJAR", "g1", "s1");
    const pv = await deletePreview(b.id);
    expect(pv.mode).toBe("PROTECTED");
    expect(pv.records).toBe(1);
    expect(await code(deleteActivity(b.id, (await getActivity(b.id)).version, "Coba hapus", "HAPUS", actor))).toBe("IN_USE");
    const n = await buildNonTraining({ start: "2026-12-07", end: "2026-12-07", mode: "SEKALI", participants: [], allowOther: true, forceOpen: true });
    await sign(n, "UMUM", null, "d1", { name: "Tamu Dilindungi", nip: null, positionTitle: "Tamu", institution: "Instansi" });
    expect((await deletePreview(n.id)).mode).toBe("PROTECTED");
    const f = await buildScenarioFixture(false);
    await forceFinalForTest(f.id);
    expect((await deletePreview(f.id)).mode).toBe("PROTECTED");
    expect(await db().attendanceRecord.count()).toBe(2);
    expect(await db().attendanceSignature.count()).toBe(2);
  });

  it("balapan hapus vs submit (kedua urutan, 6 putaran): tidak pernah keduanya sukses; tanpa catatan/TTD yatim", async () => {
    for (let i = 0; i < 6; i++) {
      await wipeAll();
      const b = await buildScenarioFixture(true);
      const v = (await getActivity(b.id)).version;
      const ops = [sign(b, "PESERTA", "p1", "s1"), deleteActivity(b.id, v, "Balapan uji", "HAPUS", actor)];
      const [s, d] = await Promise.allSettled(i % 2 ? ops : [...ops].reverse()).then((r) => (i % 2 ? r : [...r].reverse()));
      const records = await db().attendanceRecord.count();
      const deleted = !!(await db().activity.findUniqueOrThrow({ where: { id: b.id } })).deletedAt;
      expect(s!.status === "fulfilled" && d!.status === "fulfilled").toBe(false);
      if (s!.status === "fulfilled") {
        expect(records).toBe(1);
        expect(deleted).toBe(false);
        expect((d as PromiseRejectedResult).reason.code).toBe("IN_USE");
      } else {
        expect(records).toBe(0);
        expect(deleted).toBe(true);
      }
      expect(await db().attendanceSignature.count()).toBe(records);
    }
  });

  it("hapus ganda serentak → satu sukses, satu ditolak; kegiatan lain & tokennya tidak terdampak", async () => {
    const a = await buildScenarioFixture(false);
    const other = await buildScenarioFixture(true);
    const otherTokens = await db().attendanceForm.findMany({ where: { activityId: other.id }, select: { token: true } });
    const v = (await getActivity(a.id)).version;
    const r = await Promise.allSettled([deleteActivity(a.id, v, "Ganda 1", "HAPUS", actor), deleteActivity(a.id, v, "Ganda 2", "HAPUS", actor)]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect((await db().attendanceForm.findMany({ where: { activityId: other.id }, select: { token: true } })).map((t) => t.token).sort()).toEqual(otherTokens.map((t) => t.token).sort());
    expect((await publicState(other.tokens.PESERTA)).status).toBe("TERBUKA");
  });
});
