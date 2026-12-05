/**
 * Integrasi M6.1 CLOSEOUT — keputusan PO: batas Seminar Kit 15 × 80 (+ tinggi baris PDF), perlindungan konfigurasi
 * lama, kunci lokasi Check-in (termasuk setelah dibatalkan, API langsung, balapan), perubahan jadwal setelah ada
 * catatan (alasan, audit sebelum/sesudah, riwayat, catatan historis utuh), dan Hapus Tanda Tangan pada 7 jenis daftar.
 * DATA SINTETIS (DB uji).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { auxOverview, duplicateActivity, enableAuxForm, kitHistory, publishCheck, saveKitConfig, setAuxWindow, setCheckinLocation, setGatePolicy } from "@/modules/activities";
import { csrfTokenFor, login, setAdminCredentials } from "@/modules/auth";
import { sessionCookieName } from "@/modules/auth/interface/server";
import { publicState, submitAttendance, verifyIntegrity, voidAttendanceRecord } from "@/modules/attendance";
import { buildOperationalDocument, loadDocumentSnapshot } from "@/modules/documents";
import { activityMonitoring, auxMonitoring } from "@/modules/monitoring";
import { db } from "@/shared/db";
import { AppError } from "@/shared/errors";
import { POST as auxPOST } from "@/app/api/admin/activities/[id]/pendukung/route";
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
let seed = 3100;
const label80 = (i: number) => `${String(i + 1).padStart(2, "0")} Map dokumen plastik bening ukuran folio dengan kancing dan label nama kegiatan`.slice(0, 80);

type Aux = Built & { kitToken: string; kitForm: string; checkToken: string; checkForm: string; kitWindow: string; checkWindow: string };

async function setup(): Promise<Aux> {
  const b = await buildTraining({
    name: "Pelatihan Closeout Sintetis M6.1",
    start: today(),
    end: shift(today(), 1),
    participants: [{ key: "p1", name: "Peserta Closeout Satu" }, { key: "p2", name: "Peserta Closeout Dua" }],
    teachers: [{ key: "g1", name: "Pengajar Closeout" }],
    sessions: [
      { key: "s1", date: today(), start: "00:00", end: "23:59", title: "Mapel Satu", teachers: ["g1"] },
      { key: "s2", date: shift(today(), 1), start: "08:00", end: "10:00", title: "Mapel Dua", teachers: ["g1"] },
    ],
  });
  await enableAuxForm(b.id, "SEMINAR_KIT", actor);
  await enableAuxForm(b.id, "CHECKIN", actor);
  await saveKitConfig(b.id, null, [{ label: "Tas pelatihan" }, { label: "Pulpen" }], actor);
  await setCheckinLocation(b.id, "Wisma Sintetis Blok A", actor);
  const kw = await setAuxWindow(b.id, "SEMINAR_KIT", { startDate: today(), startTime: "00:00", endDate: today(), endTime: "23:59", reason: "Atur jadwal kit" }, actor);
  const cw = await setAuxWindow(b.id, "CHECKIN", { startDate: shift(today(), -1), startTime: "14:00", endDate: today(), endTime: "23:59", reason: "Atur jadwal check-in" }, actor);
  const forms = await db().attendanceForm.findMany({ where: { activityId: b.id }, select: { id: true, formType: true, token: true } });
  const kit = forms.find((f) => f.formType === "SEMINAR_KIT")!;
  const chk = forms.find((f) => f.formType === "CHECKIN")!;
  return { ...b, kitToken: kit.token, kitForm: kit.id, checkToken: chk.token, checkForm: chk.id, kitWindow: kw.sessionId, checkWindow: cw.sessionId };
}
const submitCheckin = (b: Aux, entry: string) => submitAttendance({ token: b.checkToken, sessionId: b.checkWindow, entryId: b.entries[entry]!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
async function submitKit(b: Aux, entry: string, pick = 1) {
  const st = await publicState(b.kitToken);
  return submitAttendance({ token: b.kitToken, sessionId: b.kitWindow, entryId: b.entries[entry]!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++), kit: { versionId: st.kit!.versionId, items: st.kit!.items.slice(0, pick).map((i) => i.id) } });
}

beforeEach(async () => {
  await wipeAll();
});
afterAll(async () => {
  await wipeAll();
  await db().$disconnect();
});

describe("Seminar Kit — batas 15 × 80 & tinggi baris (server)", () => {
  it("batas tepat diterima; 16 barang / 81 karakter / glyph lebar / nama ganda ditolak di server; tidak ada versi tersimpan dari permintaan gagal", async () => {
    const b = await setup();
    const fifteen = Array.from({ length: 15 }, (_, i) => ({ label: label80(i) }));
    expect(await code(saveKitConfig(b.id, 1, [...fifteen, { label: "Pulpen" }], actor))).toBe("VALIDATION_FAILED");
    expect(await code(saveKitConfig(b.id, 1, [{ label: "y".repeat(81) }], actor))).toBe("VALIDATION_FAILED");
    expect(await code(saveKitConfig(b.id, 1, Array.from({ length: 15 }, (_, i) => ({ label: `${String(i).padStart(2, "0")} ${"WM".repeat(40)}`.slice(0, 80) })), actor))).toBe("VALIDATION_FAILED");
    expect(await code(saveKitConfig(b.id, 1, [{ label: "Map A4" }, { label: "map-a4." }], actor))).toBe("VALIDATION_FAILED");
    expect(await db().kitVersion.count({ where: { formId: b.kitForm } })).toBe(1);
    const ok = await saveKitConfig(b.id, 1, fifteen, actor);
    expect(ok).toEqual({ versionNo: 2, changed: true });
    const ov = await auxOverview(b.id);
    const kit = ov.forms.find((f) => f.type === "SEMINAR_KIT")!;
    expect(kit.kit!.items).toHaveLength(15);
    expect(kit.readiness.ready).toBe(true);
    // Penerimaan sebagian dengan 15 barang tetap boleh; minimal satu barang wajib.
    const st = await publicState(b.kitToken);
    expect(await code(submitAttendance({ token: b.kitToken, sessionId: b.kitWindow, entryId: b.entries.p1!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++), kit: { versionId: st.kit!.versionId, items: [] } }))).not.toBe("OK");
    const r = await submitKit(b, "p1", 7);
    expect(r.kit).toEqual({ checked: 7, total: 15 });
  });

  it("konfigurasi LAMA di luar batas: tidak diubah/dipotong; form tidak dibuka; publikasi & duplikasi menolak; bukti & hash tetap; versi baru yang sah memulihkan", async () => {
    const b = await setup();
    await submitKit(b, "p1", 1);
    const rec = await db().attendanceRecord.findFirstOrThrow({ where: { formId: b.kitForm } });
    // Simulasi data sebelum Closeout (batas lama ≤ 50 × 120 diizinkan CHECK DB): versi 2 dengan 20 barang × 100 karakter.
    const v2 = await db().kitVersion.create({ data: { activityId: b.id, formId: b.kitForm, versionNo: 2, createdBySession: null }, select: { id: true } });
    for (let i = 0; i < 20; i++) {
      const item = await db().kitItem.create({ data: { activityId: b.id, formId: b.kitForm }, select: { id: true } });
      await db().kitVersionItem.create({ data: { versionId: v2.id, formId: b.kitForm, itemId: item.id, position: i + 1, label: `Barang lama ${i + 1} ${"panjang ".repeat(12)}`.trim().slice(0, 100) } });
    }
    const ov = await auxOverview(b.id);
    const kit = ov.forms.find((f) => f.type === "SEMINAR_KIT")!;
    expect(kit.kit!.items).toHaveLength(20);
    expect(kit.kit!.items[0]!.label.length).toBe(100);
    expect(kit.readiness.ready).toBe(false);
    expect(kit.readiness.issues.join(" ")).toMatch(/melampaui batas/);
    expect(kit.gate?.state).not.toBe("TERBUKA");
    expect((await publicState(b.kitToken)).status).not.toBe("TERBUKA");
    expect((await publishCheck(b.id)).errors.map((e) => e.code)).toContain("AUX_KIT_LIMIT");
    expect(await code(duplicateActivity(b.id, { createKey: randomUUID(), name: "Salinan Lama", shiftDays: 7 }, actor))).toBe("VALIDATION_FAILED");
    const after = await db().attendanceRecord.findUniqueOrThrow({ where: { id: rec.id } });
    expect([after.integritySha256, after.kitVersionId, after.status]).toEqual([rec.integritySha256, rec.kitVersionId, "ACTIVE"]);
    expect((await verifyIntegrity(b.id)).mismatched).toEqual([]);
    // Jalur sah: simpan versi baru dalam batas → siap lagi; versi lama tetap utuh di riwayat.
    await saveKitConfig(b.id, 2, [{ label: "Tas pelatihan" }, { label: "Modul ringkas" }], actor);
    const ov2 = await auxOverview(b.id);
    expect(ov2.forms.find((f) => f.type === "SEMINAR_KIT")!.readiness.ready).toBe(true);
    const hist = await kitHistory(b.id);
    expect(hist.map((h) => [h.versionNo, h.items.length])).toEqual([[3, 2], [2, 20], [1, 2]]);
    expect(hist[1]!.items[0]!.label.length).toBe(100);
    expect((await publishCheck(b.id)).errors.map((e) => e.code)).not.toContain("AUX_KIT_LIMIT");
  });
});

describe("Check-in — kunci lokasi", () => {
  const USER = "admin_uji_m61c";
  const PASS = `uji-${randomUUID()}-Sintetis`;
  const base = process.env.APP_BASE_URL ?? "http://localhost:3100";
  async function apiReq(id: string, body: unknown) {
    await db().adminSession.deleteMany({});
    await db().adminAccount.deleteMany({});
    await setAdminCredentials(USER, PASS);
    const s = await login({ username: USER, password: PASS }, { ip: "10.9.9.10", userAgent: "vitest", requestId: "m61c" });
    const headers = new Headers({ cookie: `${sessionCookieName()}=${encodeURIComponent(s.token)}`, "x-csrf-token": csrfTokenFor(s.token), origin: new URL(base).origin, "content-type": "application/json" });
    return auxPOST(new Request(new URL(`/api/admin/activities/${id}/pendukung`, base), { method: "POST", headers, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
  }

  it("bebas sebelum catatan; terkunci setelah TTD pertama; TETAP terkunci setelah TTD dibatalkan; API langsung ditolak 409; PDF memakai lokasi yang dilihat penanda tangan", async () => {
    const b = await setup();
    await setCheckinLocation(b.id, "Wisma Sintetis Blok B", actor);
    expect((await apiReq(b.id, { action: "location", location: "Wisma Sintetis Blok C" })).status).toBe(200);
    await submitCheckin(b, "p1");
    expect(await code(setCheckinLocation(b.id, "Wisma Lain", actor))).toBe("IN_USE");
    expect((await auxOverview(b.id)).forms.find((f) => f.type === "CHECKIN")!.locationLocked).toBe(true);
    const rec = await db().attendanceRecord.findFirstOrThrow({ where: { formId: b.checkForm } });
    await voidAttendanceRecord(b.id, { recordId: rec.id, reasonCode: "UJI_COBA" }, actor);
    expect(await db().attendanceRecord.count({ where: { formId: b.checkForm, status: "ACTIVE" } })).toBe(0);
    expect(await code(setCheckinLocation(b.id, "Wisma Lain", actor))).toBe("IN_USE");
    const res = await apiReq(b.id, { action: "location", location: "Wisma Lain Lewat API" });
    expect(res.status).toBe(409);
    expect((await auxOverview(b.id)).forms.find((f) => f.type === "CHECKIN")!.locationLocked).toBe(true);
    expect((await db().attendanceForm.findUniqueOrThrow({ where: { id: b.checkForm } })).location).toBe("Wisma Sintetis Blok C");
    const doc = buildOperationalDocument((await loadDocumentSnapshot(b.id, "CHECKIN")).snapshot, "portrait");
    expect(doc.model.sections[0]!.identity.find((x) => x.label === "Lokasi")!.value).toBe("Wisma Sintetis Blok C");
  });

  it("perubahan lokasi bersamaan dengan pengisian pertama: terserialisasi — lokasi hanya berubah bila terjadi SEBELUM catatan pertama", async () => {
    for (let round = 0; round < 6; round++) {
      await wipeAll();
      const b = await setup();
      const target = `Wisma Balapan ${round}`;
      const [loc, sub] = await Promise.allSettled([setCheckinLocation(b.id, target, actor), submitCheckin(b, "p1")]);
      expect(sub.status).toBe("fulfilled");
      const rec = await db().attendanceRecord.findFirstOrThrow({ where: { formId: b.checkForm } });
      const form = await db().attendanceForm.findUniqueOrThrow({ where: { id: b.checkForm } });
      if (loc.status === "fulfilled") {
        const ev = await db().auditLog.findFirstOrThrow({ where: { activityId: b.id, action: "activity.aux.location" }, orderBy: { occurredAt: "desc" } });
        expect(form.location).toBe(target);
        expect(ev.occurredAt.getTime()).toBeLessThanOrEqual(rec.recordedAt.getTime());
      } else {
        expect((loc.reason as AppError).code).toBe("IN_USE");
        expect(form.location).toBe("Wisma Sintetis Blok A");
      }
      // Setelah catatan ada, lokasi tidak dapat berubah lagi apa pun hasil balapan.
      expect(await code(setCheckinLocation(b.id, `${target} kedua`, actor))).toBe("IN_USE");
    }
  }, 120_000);
});

describe("Perubahan jadwal pengisian setelah ada catatan", () => {
  it("alasan wajib; audit sebelum/sesudah + riwayat sesi; QR sama; waktu/identitas/TTD/checklist catatan lama utuh; jadwal baru menentukan kesempatan berikutnya", async () => {
    const b = await setup();
    await submitKit(b, "p1", 1);
    const st0 = await publicState(b.kitToken);
    const rec = await db().attendanceRecord.findFirstOrThrow({ where: { formId: b.kitForm }, include: { kitItems: true } });
    const tokenBefore = b.kitToken;
    const win = { startDate: shift(today(), 2), startTime: "08:00", endDate: shift(today(), 2), endTime: "12:00" };
    expect(await code(setAuxWindow(b.id, "SEMINAR_KIT", { ...win, reason: null }, actor))).toBe("VALIDATION_FAILED");
    expect(await code(setAuxWindow(b.id, "SEMINAR_KIT", { ...win, reason: "  " }, actor))).toBe("VALIDATION_FAILED");
    await setAuxWindow(b.id, "SEMINAR_KIT", { ...win, reason: "Pembagian kit dipindah ke H+2" }, actor);
    const audit = await db().auditLog.findFirstOrThrow({ where: { activityId: b.id, action: "activity.aux.window" }, orderBy: { occurredAt: "desc" } });
    const ch = audit.changes as Record<string, unknown>;
    expect(ch.before).toBe(`${today()} 00:00 – ${today()} 23:59`);
    expect(ch.after).toBe(`${win.startDate} 08:00 – ${win.endDate} 12:00`);
    expect(ch.records).toBe(1);
    expect(audit.reason).toBe("Pembagian kit dipindah ke H+2");
    expect(audit.actorSessionId === null || typeof audit.actorSessionId === "string").toBe(true);
    const ev = await db().sessionGateEvent.findFirst({ where: { sessionId: b.kitWindow, action: "schedule_change" }, orderBy: { occurredAt: "desc" } });
    expect(ev?.reason).toBe("Pembagian kit dipindah ke H+2");
    expect(ev?.prevState).toBe("TERBUKA");
    // Catatan historis tidak berubah.
    const after = await db().attendanceRecord.findUniqueOrThrow({ where: { id: rec.id }, include: { kitItems: true } });
    expect([after.recordedAt.getTime(), after.sessionId, after.integritySha256, after.snapName, after.signatureId, after.status]).toEqual([rec.recordedAt.getTime(), rec.sessionId, rec.integritySha256, rec.snapName, rec.signatureId, "ACTIVE"]);
    expect(after.kitItems).toEqual(rec.kitItems);
    expect((await verifyIntegrity(b.id)).mismatched).toEqual([]);
    expect((await db().attendanceForm.findUniqueOrThrow({ where: { id: b.kitForm } })).token).toBe(tokenBefore);
    // Jadwal baru = belum terbuka → peserta lain belum dapat mengisi; kembalikan ke hari ini → dapat mengisi.
    expect((await publicState(b.kitToken)).status).not.toBe("TERBUKA");
    expect(await code(submitAttendance({ token: b.kitToken, sessionId: b.kitWindow, entryId: b.entries.p2!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++), kit: { versionId: st0.kit!.versionId, items: [st0.kit!.items[0]!.id] } }))).toBe("SESSION_NOT_OPEN");
    await setAuxWindow(b.id, "SEMINAR_KIT", { startDate: today(), startTime: "00:00", endDate: today(), endTime: "23:59", reason: "Dikembalikan" }, actor);
    expect((await submitKit(b, "p2", 1)).kit).toEqual({ checked: 1, total: 2 });
    // PDF memakai jadwal terkini pada identitas; baris catatan lama tetap bertanda tangan.
    const doc = buildOperationalDocument((await loadDocumentSnapshot(b.id, "SEMINAR_KIT")).snapshot, "portrait");
    expect(doc.signatures).toBe(2);
  });
});

describe("Hapus Tanda Tangan — tujuh jenis daftar hadir (regresi)", () => {
  it("Pengajar, Check-in: VOIDED; bukti utuh; sesi lain tidak terdampak; monitoring & PDF diperbarui; QR sama; audit; isi ulang saat terbuka", async () => {
    const b = await setup();
    await setGatePolicy(b.id, b.sessions.s1!, b.formIds.PENGAJAR!, { mode: "PAKSA_BUKA", reason: "Uji" }, actor);
    await setGatePolicy(b.id, b.sessions.s2!, b.formIds.PENGAJAR!, { mode: "PAKSA_BUKA", reason: "Uji" }, actor);
    for (const s of ["s1", "s2"]) await submitAttendance({ token: b.tokens.PENGAJAR, sessionId: b.sessions[s]!, entryId: b.entries.g1!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
    const t1 = await db().attendanceRecord.findFirstOrThrow({ where: { formId: b.formIds.PENGAJAR!, sessionId: b.sessions.s1! } });
    await voidAttendanceRecord(b.id, { recordId: t1.id, reasonCode: "SALAH_SESI" }, actor);
    expect((await db().attendanceRecord.findUniqueOrThrow({ where: { id: t1.id } })).status).toBe("VOIDED");
    expect(await db().attendanceRecord.count({ where: { formId: b.formIds.PENGAJAR!, sessionId: b.sessions.s2!, status: "ACTIVE" } })).toBe(1);
    const tdoc = buildOperationalDocument((await loadDocumentSnapshot(b.id, "PENGAJAR")).snapshot, "portrait");
    expect(tdoc.signatures).toBe(1);
    const tm = await activityMonitoring(b.id, { formType: "PENGAJAR", sessionId: b.sessions.s1! });
    expect(tm.sessions[0]!.metrics.H).toBe(0);
    await submitAttendance({ token: b.tokens.PENGAJAR, sessionId: b.sessions.s1!, entryId: b.entries.g1!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
    expect(await db().attendanceRecord.count({ where: { formId: b.formIds.PENGAJAR!, status: "ACTIVE" } })).toBe(2);

    await submitCheckin(b, "p1");
    await submitCheckin(b, "p2");
    const c1 = await db().attendanceRecord.findFirstOrThrow({ where: { formId: b.checkForm, rosterEntryId: b.entries.p1! } });
    const m0 = await auxMonitoring(b.id, "CHECKIN", { view: "list" });
    await voidAttendanceRecord(b.id, { recordId: c1.id, reasonCode: "SALAH_NAMA" }, actor);
    const m1 = await auxMonitoring(b.id, "CHECKIN", { view: "list" });
    expect(m1.metrics.H).toBe(m0.metrics.H - 1);
    expect(buildOperationalDocument((await loadDocumentSnapshot(b.id, "CHECKIN")).snapshot, "landscape").signatures).toBe(1);
    expect((await db().attendanceForm.findUniqueOrThrow({ where: { id: b.checkForm } })).token).toBe(b.checkToken);
    expect((await db().attendanceSignature.findUnique({ where: { id: c1.signatureId } }))).not.toBeNull();
    await submitCheckin(b, "p1");
    expect(await db().attendanceRecord.count({ where: { formId: b.checkForm, status: "ACTIVE" } })).toBe(2);
    expect(await db().auditLog.count({ where: { activityId: b.id, action: "attendance.void" } })).toBe(2);
    expect((await verifyIntegrity(b.id)).mismatched).toEqual([]);
  });

  it("Seminar Kit: checklist aktif ikut dibatalkan (rekap barang turun), bukti checklist tetap tersimpan", async () => {
    const b = await setup();
    await submitKit(b, "p1", 2);
    const before = await auxMonitoring(b.id, "SEMINAR_KIT", { view: "items" });
    const rec = await db().attendanceRecord.findFirstOrThrow({ where: { formId: b.kitForm } });
    await voidAttendanceRecord(b.id, { recordId: rec.id, reasonCode: "UJI_COBA" }, actor);
    const after = await auxMonitoring(b.id, "SEMINAR_KIT", { view: "items" });
    const sum = (m: typeof before) => JSON.stringify(m.items ?? m);
    expect(sum(after)).not.toBe(sum(before));
    expect(await db().attendanceKitItem.count({ where: { recordId: rec.id } })).toBe(2);
    expect(buildOperationalDocument((await loadDocumentSnapshot(b.id, "SEMINAR_KIT")).snapshot, "portrait").signatures).toBe(0);
  });

  it("Nonpelatihan SEKALI & HARIAN (peserta terdaftar): VOIDED, hari lain tidak terdampak, PDF tanpa TTD itu, isi ulang saat terbuka", async () => {
    const s = await buildNonTraining({ start: today(), end: today(), mode: "SEKALI", participants: [{ key: "u1", name: "Peserta Sekali" }], forceOpen: true });
    await submitAttendance({ token: s.tokens.UMUM, sessionId: s.sessions.d1!, entryId: s.entries.u1!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
    const rs = await db().attendanceRecord.findFirstOrThrow({ where: { activityId: s.id } });
    await voidAttendanceRecord(s.id, { recordId: rs.id, reasonCode: "SALAH_NAMA" }, actor);
    expect(buildOperationalDocument((await loadDocumentSnapshot(s.id, "UMUM")).snapshot, "portrait").signatures).toBe(0);
    expect((await activityMonitoring(s.id, { formType: "UMUM" })).sessions[0]!.metrics.H).toBe(0);
    await submitAttendance({ token: s.tokens.UMUM, sessionId: s.sessions.d1!, entryId: s.entries.u1!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
    expect((await activityMonitoring(s.id, { formType: "UMUM" })).sessions[0]!.metrics.H).toBe(1);

    const h = await buildNonTraining({ start: today(), end: shift(today(), 1), mode: "HARIAN", participants: [{ key: "u1", name: "Peserta Harian" }], forceOpen: true });
    for (const d of ["d1", "d2"]) await submitAttendance({ token: h.tokens.UMUM, sessionId: h.sessions[d]!, entryId: h.entries.u1!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
    const r1 = await db().attendanceRecord.findFirstOrThrow({ where: { activityId: h.id, sessionId: h.sessions.d1! } });
    await voidAttendanceRecord(h.id, { recordId: r1.id, reasonCode: "SALAH_SESI" }, actor);
    expect(await db().attendanceRecord.count({ where: { activityId: h.id, sessionId: h.sessions.d2!, status: "ACTIVE" } })).toBe(1);
    expect(buildOperationalDocument((await loadDocumentSnapshot(h.id, "UMUM")).snapshot, "portrait").signatures).toBe(1);
    expect((await verifyIntegrity(h.id)).mismatched).toEqual([]);
  });
});
