/**
 * Integrasi M6.1 — Seminar Kit & Check-in (aktivasi, kesiapan, versi kit, integritas v2, check-in), pemisahan metrik
 * pembelajaran, Hapus Tanda Tangan (pembatalan terkontrol), dan dokumen. DATA SINTETIS (DB uji).
 */
import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { addManual, auxOverview, deletePreview, disableAuxForm, duplicateActivity, enableAuxForm, getActivity, listRoster, saveKitConfig, setAuxWindow, setCheckinLocation, setGatePolicy } from "@/modules/activities";
import { publicIdentity, publicNames, publicState, submitAttendance, verifyIntegrity, voidAttendanceRecord } from "@/modules/attendance";
import { buildOperationalDocument, generateActivityDocument, loadDocumentSnapshot } from "@/modules/documents";
import { activityMonitoring, auxMonitoring, entryDetail } from "@/modules/monitoring";
import { db } from "@/shared/db";
import { AppError } from "@/shared/errors";
import { actor, buildNonTraining, buildTraining, signatureDataUrl, wipeAll, type Built } from "../support/attendance-fixtures";

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    if (err instanceof AppError) return err.code;
    throw err;
  }
  return "OK";
}
const today = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
const shift = (iso: string, d: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + d * 86_400_000).toISOString().slice(0, 10);
let seed = 900;

type Aux = Built & { kitToken: string; kitForm: string; checkToken: string; checkForm: string; kitWindow: string; checkWindow: string };

async function setup(open = true): Promise<Aux> {
  const b = await buildTraining({
    name: "Pelatihan Administrasi Sintetis M6.1",
    start: today(),
    end: shift(today(), 1),
    participants: [{ key: "p1", name: "Peserta Kit Satu" }, { key: "p2", name: "Peserta Kit Dua" }, { key: "p3", name: "Peserta Kit Tiga" }],
    teachers: [{ key: "g1", name: "Pengajar Sintetis" }],
    sessions: [
      { key: "s1", date: today(), start: "00:00", end: "23:59", title: "Mapel Satu", teachers: ["g1"] },
      { key: "s2", date: shift(today(), 1), start: "08:00", end: "10:00", title: "Mapel Dua", teachers: ["g1"] },
    ],
  });
  await enableAuxForm(b.id, "SEMINAR_KIT", actor);
  await enableAuxForm(b.id, "CHECKIN", actor);
  await saveKitConfig(b.id, null, [{ label: "Tas pelatihan" }, { label: "Buku catatan" }, { label: "Pulpen" }], actor);
  await setCheckinLocation(b.id, "Wisma Sintetis Blok A", actor);
  const kw = await setAuxWindow(b.id, "SEMINAR_KIT", { startDate: today(), startTime: "00:00", endDate: today(), endTime: "23:59", reason: "Atur jadwal kit" }, actor);
  const cw = await setAuxWindow(b.id, "CHECKIN", { startDate: shift(today(), -1), startTime: "14:00", endDate: today(), endTime: "23:59", reason: "Atur jadwal check-in" }, actor);
  const forms = await db().attendanceForm.findMany({ where: { activityId: b.id }, select: { id: true, formType: true, token: true } });
  const kit = forms.find((f) => f.formType === "SEMINAR_KIT")!;
  const chk = forms.find((f) => f.formType === "CHECKIN")!;
  if (!open) {
    await setGatePolicy(b.id, kw.sessionId, kit.id, { mode: "PAKSA_TUTUP", reason: "Uji tutup" }, actor);
  }
  return { ...b, kitToken: kit.token, kitForm: kit.id, checkToken: chk.token, checkForm: chk.id, kitWindow: kw.sessionId, checkWindow: cw.sessionId };
}

async function kitState(b: Aux) {
  const st = await publicState(b.kitToken);
  return { st, versionId: st.kit!.versionId, items: st.kit!.items };
}
const submitKit = (b: Aux, entry: string, items: string[], versionId: string, key = randomUUID(), sig = seed++) =>
  submitAttendance({ token: b.kitToken, sessionId: b.kitWindow, entryId: b.entries[entry]!, idempotencyKey: key, signature: signatureDataUrl(sig), kit: { versionId, items } });
const submitCheckin = (b: Aux, entry: string, key = randomUUID()) => submitAttendance({ token: b.checkToken, sessionId: b.checkWindow, entryId: b.entries[entry]!, idempotencyKey: key, signature: signatureDataUrl(seed++) });

beforeEach(async () => {
  await wipeAll();
});
afterAll(async () => {
  await wipeAll();
  await db().$disconnect();
});

describe("aktivasi, kesiapan, QR", () => {
  it("aktif setelah publikasi tanpa mengubah token lama; idempoten; tidak siap = tidak dibuka; nonpelatihan ditolak", async () => {
    const b = await buildTraining({ start: today(), end: today(), participants: [{ key: "p1", name: "P" }], teachers: [], sessions: [{ key: "s1", date: today(), start: "00:00", end: "23:59", title: "M" }] });
    const before = await db().attendanceForm.findMany({ where: { activityId: b.id }, select: { id: true, token: true } });
    const e1 = await enableAuxForm(b.id, "SEMINAR_KIT", actor);
    const e2 = await enableAuxForm(b.id, "SEMINAR_KIT", actor);
    expect(e2).toEqual({ formId: e1.formId, created: false });
    const after = await db().attendanceForm.findMany({ where: { activityId: b.id }, select: { id: true, token: true, formType: true } });
    for (const f of before) expect(after.find((x) => x.id === f.id)!.token).toBe(f.token);
    const kitToken = after.find((f) => f.formType === "SEMINAR_KIT")!.token;
    expect((await publicState(kitToken)).status).toBe("DITUTUP"); // belum siap → tidak pernah terbuka
    const ov = await auxOverview(b.id);
    expect(ov.forms[0]!.readiness.ready).toBe(false);
    expect(ov.forms[0]!.readiness.issues).toEqual(["Jadwal pengisian belum diatur.", "Daftar barang belum diatur."]);
    const w = await setAuxWindow(b.id, "SEMINAR_KIT", { startDate: today(), startTime: "00:00", endDate: today(), endTime: "23:59", reason: "x jadwal" }, actor);
    expect(await code(setGatePolicy(b.id, w.sessionId, e1.formId, { mode: "PAKSA_BUKA", reason: "coba buka" }, actor))).toBe("VALIDATION_FAILED");
    const n = await buildNonTraining({ start: today(), end: today(), mode: "SEKALI", participants: [{ key: "u", name: "U" }] });
    expect(await code(enableAuxForm(n.id, "CHECKIN", actor))).toBe("VALIDATION_FAILED");
    // Jendela pendukung tidak masuk jadwal/learning.
    expect((await getActivity(b.id)).counts.sessions).toBe(1);
  });

  it("nonaktif tanpa bukti → QR tidak tersedia; aktif lagi = token SAMA; dengan bukti → IN_USE", async () => {
    const b = await setup();
    await disableAuxForm(b.id, "CHECKIN", actor);
    expect(await code(publicState(b.checkToken))).toBe("FORM_NOT_FOUND");
    await enableAuxForm(b.id, "CHECKIN", actor);
    expect((await db().attendanceForm.findFirstOrThrow({ where: { activityId: b.id, formType: "CHECKIN" } })).token).toBe(b.checkToken);
    await submitCheckin(b, "p1");
    expect(await code(disableAuxForm(b.id, "CHECKIN", actor))).toBe("IN_USE");
    expect(await code(setCheckinLocation(b.id, "Lokasi Lain", actor))).toBe("IN_USE");
  });
});

describe("Seminar Kit", () => {
  it("≥1 barang; sebagian diterima; satu catatan aktif per peserta (centang berbeda tetap ditolak); retry identik aman; versi basi ditolak", async () => {
    const b = await setup();
    const { versionId, items, st } = await kitState(b);
    expect(st.status).toBe("TERBUKA");
    expect(st.form.title).toBe("PENERIMAAN SEMINAR KIT");
    expect(await code(submitKit(b, "p1", [], versionId))).toBe("VALIDATION_FAILED");
    expect(await code(submitKit(b, "p1", [randomUUID()], versionId))).toBe("KIT_VERSION_STALE");
    const key = randomUUID();
    const r1 = await submitKit(b, "p1", [items[0]!.id, items[2]!.id], versionId, key, 7);
    expect(r1.kit).toEqual({ checked: 2, total: 3 });
    const replay = await submitKit(b, "p1", [items[0]!.id, items[2]!.id], versionId, key, 7);
    expect(replay.replayed).toBe(true);
    expect(await code(submitKit(b, "p1", [items[0]!.id], versionId, key, 7))).toBe("IDEMPOTENCY_KEY_REUSED");
    expect(await code(submitKit(b, "p1", [items[1]!.id], versionId))).toBe("ALREADY_SIGNED");
    // Konfigurasi berubah → versi baru; versi lama ditolak (tanda tangan ulang).
    await saveKitConfig(b.id, 1, [{ id: items[0]!.id, label: "Tas pelatihan" }, { id: items[1]!.id, label: "Buku catatan" }, { label: "Name tag" }], actor);
    expect(await code(submitKit(b, "p2", [items[0]!.id], versionId))).toBe("KIT_VERSION_STALE");
    const v2 = await kitState(b);
    expect(v2.items.map((i) => i.label)).toEqual(["Tas pelatihan", "Buku catatan", "Name tag"]);
    await submitKit(b, "p2", v2.items.map((i) => i.id), v2.versionId);
    // Bukti lama tidak berubah & integritas v1/v2 valid.
    const old = await db().attendanceKitItem.findMany({ where: { record: { rosterEntryId: b.entries.p1!, formId: b.kitForm } }, orderBy: { position: "asc" } });
    expect(old.map((k) => [k.label, k.checked])).toEqual([["Tas pelatihan", true], ["Buku catatan", false], ["Pulpen", true]]);
    expect((await verifyIntegrity(b.id)).mismatched).toEqual([]);
    expect(await code(saveKitConfig(b.id, 1, [{ label: "X" }], actor))).toBe("VERSION_CONFLICT");
    expect(await code(saveKitConfig(b.id, 2, [{ label: "A" }, { label: "a " }], actor))).toBe("VALIDATION_FAILED");
    // Mutasi langsung bukti ditolak trigger.
    await expect(db().attendanceKitItem.updateMany({ where: { record: { formId: b.kitForm } }, data: { checked: true } })).rejects.toThrow();
  });

  it("monitoring kit: R/H, lengkap/sebagian relatif versi ditandatangani; rekap barang per ID (tidak berlaku ≠ tidak diterima); metrik pembelajaran tidak berubah", async () => {
    const b = await setup();
    const learnBefore = await activityMonitoring(b.id, { formType: "PESERTA" });
    const progBefore = (await listRoster(b.id, { formType: "PESERTA" })).items.map((i) => i.progress);
    const { versionId, items } = await kitState(b);
    await submitKit(b, "p1", items.map((i) => i.id), versionId);
    await submitKit(b, "p2", [items[0]!.id], versionId);
    await saveKitConfig(b.id, 1, [...items.map((i) => ({ id: i.id, label: i.label })), { label: "Name tag" }], actor);
    const v2 = await kitState(b);
    await submitKit(b, "p3", [v2.items[3]!.id], v2.versionId);
    await submitCheckin(b, "p1");
    const m = await auxMonitoring(b.id, "SEMINAR_KIT", { view: "list" });
    expect([m.metrics.R, m.metrics.H, m.kit!.complete, m.kit!.partial]).toEqual([3, 3, 1, 2]);
    expect(m.list!.items.find((i) => i.name === "Peserta Kit Satu")).toMatchObject({ status: "LENGKAP", received: { checked: 3, total: 3 } });
    const rekap = await auxMonitoring(b.id, "SEMINAR_KIT", { view: "items" });
    const nameTag = rekap.items!.rows.find((r) => r.label === "Name tag")!;
    expect([nameTag.applicable, nameTag.checked]).toEqual([1, 1]); // dua penerimaan v1 tidak menampilkan barang ini
    const tas = rekap.items!.rows.find((r) => r.label === "Tas pelatihan")!;
    expect([tas.applicable, tas.checked, tas.notConfirmed]).toEqual([3, 2, 1]);
    const c = await auxMonitoring(b.id, "CHECKIN", { view: "list" });
    expect([c.metrics.R, c.metrics.H, c.location]).toEqual([3, 1, "Wisma Sintetis Blok A"]);
    // Pembelajaran: penyebut, jumlah sesi & Compact Progress identik.
    const learnAfter = await activityMonitoring(b.id, { formType: "PESERTA" });
    expect(learnAfter.sessions.map((s) => [s.id, s.metrics.R, s.metrics.H])).toEqual(learnBefore.sessions.map((s) => [s.id, s.metrics.R, s.metrics.H]));
    expect((await listRoster(b.id, { formType: "PESERTA" })).items.map((i) => i.progress)).toEqual(progBefore);
    const aux = (await listRoster(b.id, { formType: "PESERTA" })).items.find((i) => i.name === "Peserta Kit Satu")!.aux;
    expect(aux).toEqual({ kit: "LENGKAP", checkin: "SUDAH" });
    // Peserta tambahan → otomatis berhak (penyebut naik di kedua form).
    await addManual(b.id, "PESERTA", { kind: "EXTERNAL", name: "Peserta Tambahan Kit", nip: null, positionTitle: "P", institution: "I", rank: null }, actor);
    expect((await auxMonitoring(b.id, "CHECKIN", { view: "list" })).metrics.R).toBe(4);
  });
});

describe("Check-in", () => {
  it("roster PESERTA bersama; pengajar & Lainnya tidak tersedia; satu catatan aktif; lokasi tampil", async () => {
    const b = await setup();
    const st = await publicState(b.checkToken);
    expect(st.form).toMatchObject({ title: "CHECK-IN BUNGALOW/WISMA", location: "Wisma Sintetis Blok A" });
    expect(st.kit).toBeUndefined();
    const names = await publicNames(b.checkToken, null, null);
    expect(names.items.map((n) => n.name).sort()).toEqual(["Peserta Kit Dua", "Peserta Kit Satu", "Peserta Kit Tiga"]);
    expect(await code(publicIdentity(b.checkToken, b.entries.g1!))).toBe("PARTICIPANT_MISMATCH");
    await submitCheckin(b, "p2");
    expect(await code(submitCheckin(b, "p2"))).toBe("ALREADY_SIGNED");
    expect(await code(submitAttendance({ token: b.checkToken, sessionId: b.checkWindow, other: { name: "Tamu", nip: null, positionTitle: "T", institution: "I" }, idempotencyKey: randomUUID(), signature: signatureDataUrl(1) }))).toBe("OTHER_DISABLED");
    expect(await code(submitAttendance({ token: b.checkToken, sessionId: b.sessions.s1!, entryId: b.entries.p1!, idempotencyKey: randomUUID(), signature: signatureDataUrl(2) }))).toBe("SESSION_MISMATCH");
  });
});

describe("Hapus Tanda Tangan (pembatalan terkontrol)", () => {
  it("satu catatan → VOIDED; bukti (PNG/hash/checklist) utuh; monitoring/progres/PDF memakai data terbaru; isi ulang saat terbuka; retry lama ditolak", async () => {
    const b = await setup();
    // Pembelajaran: peserta mengisi s1 (terbuka), pengajar s1 dibuka manual.
    const pesertaForm = b.formIds.PESERTA!;
    const keyLearn = randomUUID();
    await submitAttendance({ token: b.tokens.PESERTA, sessionId: b.sessions.s1!, entryId: b.entries.p1!, idempotencyKey: keyLearn, signature: signatureDataUrl(3) });
    const { versionId, items } = await kitState(b);
    const keyKit = randomUUID();
    await submitKit(b, "p1", [items[0]!.id], versionId, keyKit, 11);
    const learnRec = await db().attendanceRecord.findFirstOrThrow({ where: { formId: pesertaForm }, include: { signature: true } });
    const kitRec = await db().attendanceRecord.findFirstOrThrow({ where: { formId: b.kitForm }, include: { signature: true } });
    const pngShaBefore = createHash("sha256").update(kitRec.signature.png).digest("hex");
    expect(await code(voidAttendanceRecord(randomUUID(), { recordId: kitRec.id, reasonCode: "SALAH_NAMA" }, actor))).toBe("NOT_FOUND");
    const other = await buildTraining({ start: today(), end: today(), participants: [{ key: "x", name: "X" }], teachers: [], sessions: [{ key: "s", date: today(), start: "00:00", end: "23:59", title: "M" }] });
    expect(await code(voidAttendanceRecord(other.id, { recordId: kitRec.id, reasonCode: "SALAH_NAMA" }, actor))).toBe("NOT_FOUND");
    expect(await code(voidAttendanceRecord(b.id, { recordId: kitRec.id, reasonCode: "LAINNYA", reasonText: "" }, actor))).toBe("VALIDATION_FAILED");
    const res = await voidAttendanceRecord(b.id, { recordId: kitRec.id, reasonCode: "UJI_COBA" }, actor);
    expect(res).toMatchObject({ recordId: kitRec.id, formType: "SEMINAR_KIT", gateOpen: true });
    expect(await code(voidAttendanceRecord(b.id, { recordId: kitRec.id, reasonCode: "UJI_COBA" }, actor))).toBe("ALREADY_VOIDED");
    const after = await db().attendanceRecord.findUniqueOrThrow({ where: { id: kitRec.id }, include: { signature: true, kitItems: true } });
    expect(after.status).toBe("VOIDED");
    expect(createHash("sha256").update(after.signature.png).digest("hex")).toBe(pngShaBefore);
    expect(after.integritySha256).toBe(kitRec.integritySha256);
    expect(after.kitItems).toHaveLength(3);
    expect((await verifyIntegrity(b.id)).mismatched).toEqual([]);
    // Retry lama tidak pernah aktif kembali; isi ulang baru (TTD baru) diterima saat jendela terbuka.
    expect(await code(submitKit(b, "p1", [items[0]!.id], versionId, keyKit, 11))).toBe("ATTENDANCE_VOIDED");
    const again = await submitKit(b, "p1", [items[0]!.id, items[1]!.id], versionId);
    expect(again.kit).toEqual({ checked: 2, total: 3 });
    // Pembelajaran: hapus → H turun, progres n turun, PDF tanpa TTD.
    const m0 = await activityMonitoring(b.id, { formType: "PESERTA", sessionId: b.sessions.s1! });
    await voidAttendanceRecord(b.id, { recordId: learnRec.id, reasonCode: "SALAH_SESI" }, actor);
    const m1 = await activityMonitoring(b.id, { formType: "PESERTA", sessionId: b.sessions.s1! });
    expect(m1.sessions[0]!.metrics.H).toBe(m0.sessions[0]!.metrics.H - 1);
    expect((await listRoster(b.id, { formType: "PESERTA" })).items.find((i) => i.name === "Peserta Kit Satu")!.progress).toEqual({ kind: "COUNT", n: 0, N: 2, unit: "sesi" });
    const doc = buildOperationalDocument((await loadDocumentSnapshot(b.id, "PESERTA")).snapshot, "portrait");
    expect(doc.signatures).toBe(0);
    expect(doc.model.sections[0]!.rows).toHaveLength(3);
    expect(await code(submitAttendance({ token: b.tokens.PESERTA, sessionId: b.sessions.s1!, entryId: b.entries.p1!, idempotencyKey: keyLearn, signature: signatureDataUrl(3) }))).toBe("ATTENDANCE_VOIDED");
    // Bukti historis tetap → kegiatan tetap dilindungi dari penghapusan.
    expect((await deletePreview(b.id)).mode).toBe("PROTECTED");
    // UPDATE status langsung tanpa peristiwa pembatalan ditolak trigger; DELETE ditolak.
    const rec2 = await db().attendanceRecord.findFirstOrThrow({ where: { formId: b.kitForm, status: "ACTIVE" } });
    await expect(db().attendanceRecord.update({ where: { id: rec2.id }, data: { status: "VOIDED" } })).rejects.toThrow();
    await expect(db().attendanceRecord.delete({ where: { id: rec2.id } })).rejects.toThrow();
    await expect(db().attendanceVoid.deleteMany({})).rejects.toThrow();
    // Detail memuat ID catatan & dapat dihapus; audit tanpa teks alasan bebas.
    const d = await entryDetail(b.id, b.entries.p1!, actor);
    expect(d.canVoid).toBe(true);
    expect(d.records.map((r) => r.formType)).toEqual(["SEMINAR_KIT"]);
    const audit = await db().auditLog.findMany({ where: { activityId: b.id, action: "attendance.void" } });
    expect(audit).toHaveLength(2);
  });

  it("jendela tertutup tetap tertutup setelah hapus (tidak ada pembukaan otomatis); pembatalan bersamaan hanya satu yang berhasil", async () => {
    const b = await setup();
    const { versionId, items } = await kitState(b);
    await submitKit(b, "p1", [items[0]!.id], versionId);
    await setGatePolicy(b.id, b.kitWindow, b.kitForm, { mode: "PAKSA_TUTUP", reason: "Tutup uji" }, actor);
    const rec = await db().attendanceRecord.findFirstOrThrow({ where: { formId: b.kitForm } });
    const results = await Promise.allSettled([1, 2, 3].map(() => voidAttendanceRecord(b.id, { recordId: rec.id, reasonCode: "SALAH_NAMA" }, actor)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((results.find((r) => r.status === "fulfilled") as PromiseFulfilledResult<{ gateOpen: boolean }>).value.gateOpen).toBe(false);
    expect((await publicState(b.kitToken)).status).toBe("DITUTUP");
    expect(await code(submitKit(b, "p1", [items[0]!.id], versionId))).toBe("SESSION_NOT_OPEN");
  });

  it("Lainnya (nonpelatihan) & pengajar dapat dihapus satu catatan; Lainnya hilang dari PDF/monitoring aktif", async () => {
    const n = await buildNonTraining({ start: today(), end: today(), mode: "SEKALI", participants: [{ key: "u1", name: "Peserta U" }], allowOther: true, forceOpen: true });
    await submitAttendance({ token: n.tokens.UMUM, sessionId: n.sessions.d1!, other: { name: "Tamu Sintetis", nip: null, positionTitle: "T", institution: "I" }, idempotencyKey: randomUUID(), signature: signatureDataUrl(4) });
    const r = await db().attendanceRecord.findFirstOrThrow({ where: { activityId: n.id } });
    await voidAttendanceRecord(n.id, { recordId: r.id, reasonCode: "LAINNYA", reasonText: "Tamu salah kegiatan" }, actor);
    const doc = buildOperationalDocument((await loadDocumentSnapshot(n.id, "UMUM")).snapshot, "portrait");
    expect(doc.model.sections[0]!.rows.map((x) => x.cells.nama)).toEqual(["Peserta U"]);
    const mon = await activityMonitoring(n.id, { formType: "UMUM" });
    expect(mon.sessions[0]!.metrics.A).toBe(0);
    expect((await db().attendanceVoid.findFirstOrThrow({ where: { recordId: r.id } })).reasonText).toBe("Tamu salah kegiatan");
  });
});

describe("dokumen & duplikasi", () => {
  it("PDF Seminar Kit: judul, checklist per versi ditandatangani, baris belum mengisi = daftar berlaku kosong; Check-in: Lokasi; konsistensi monitoring; render sukses", async () => {
    const b = await setup();
    const { versionId, items } = await kitState(b);
    await submitKit(b, "p1", [items[1]!.id], versionId);
    await saveKitConfig(b.id, 1, [...items.map((i) => ({ id: i.id, label: i.label })), { label: "Name tag" }], actor);
    await submitCheckin(b, "p3");
    const kitDoc = buildOperationalDocument((await loadDocumentSnapshot(b.id, "SEMINAR_KIT")).snapshot, "portrait");
    const sec = kitDoc.model.sections[0]!;
    expect(sec.title).toBe("DAFTAR PENERIMAAN SEMINAR KIT");
    expect(sec.identity.map((x) => x.label)).toEqual(["Nama Kegiatan", "Penyelenggara", "Hari & Tanggal", "Waktu"]);
    expect(sec.identity[0]!.value).toBe("Penerimaan Seminar Kit Pelatihan Administrasi Sintetis M6.1");
    const signed = sec.rows.find((r) => r.signatureRef)!;
    expect(signed.kit).toEqual([{ label: "Tas pelatihan", checked: false }, { label: "Buku catatan", checked: true }, { label: "Pulpen", checked: false }]);
    const unsigned = sec.rows.find((r) => !r.signatureRef)!;
    expect(unsigned.kit!.map((k) => k.label)).toEqual(["Tas pelatihan", "Buku catatan", "Pulpen", "Name tag"]);
    expect(unsigned.kit!.every((k) => !k.checked)).toBe(true);
    const chk = buildOperationalDocument((await loadDocumentSnapshot(b.id, "CHECKIN")).snapshot, "landscape");
    expect(chk.model.sections[0]!.title).toBe("DAFTAR CHECK-IN");
    expect(chk.model.sections[0]!.identity.find((x) => x.label === "Lokasi")!.value).toBe("Wisma Sintetis Blok A");
    const m = await auxMonitoring(b.id, "CHECKIN", { view: "list" });
    expect([chk.tally[0]!.R, chk.tally[0]!.H]).toEqual([m.metrics.R, m.metrics.H]);
    const out = await generateActivityDocument(b.id, "SEMINAR_KIT", "landscape", actor);
    expect(out.pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(out.fileName).toMatch(/^Daftar-Hadir-Penerimaan-Seminar-Kit_Pelatihan-Administrasi-Sintetis-M6-1_/);
  }, 60_000);

  it("duplikasi menyalin konfigurasi (token & ID barang baru) tanpa catatan/riwayat", async () => {
    const b = await setup();
    const { versionId, items } = await kitState(b);
    await submitKit(b, "p1", [items[0]!.id], versionId);
    const d = await duplicateActivity(b.id, { createKey: randomUUID(), name: "Salinan Sintetis", shiftDays: 7 }, actor);
    const nf = await db().attendanceForm.findMany({ where: { activityId: d.id }, select: { token: true, formType: true, location: true, enabled: true } });
    expect(nf.map((f) => f.formType).sort()).toEqual(["CHECKIN", "PENGAJAR", "PESERTA", "SEMINAR_KIT"]);
    expect(nf.find((f) => f.formType === "SEMINAR_KIT")!.token).not.toBe(b.kitToken);
    expect(nf.find((f) => f.formType === "CHECKIN")!.location).toBe("Wisma Sintetis Blok A");
    const ov = await auxOverview(d.id);
    const kit = ov.forms.find((f) => f.type === "SEMINAR_KIT")!.kit!;
    expect(kit.versionNo).toBe(1);
    expect(kit.items.map((i) => i.label)).toEqual(items.map((i) => i.label));
    expect(kit.items.some((i) => items.some((o) => o.id === i.id))).toBe(false);
    expect(await db().attendanceRecord.count({ where: { activityId: d.id } })).toBe(0);
    expect(ov.forms.every((f) => f.window !== null)).toBe(true);
  });
});
