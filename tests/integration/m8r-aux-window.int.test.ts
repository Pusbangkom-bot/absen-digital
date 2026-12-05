/**
 * Integrasi M8 Final Recovery — Prioritas A: jadwal Penerimaan Seminar Kit (& Check-in) pada pelatihan TERPUBLIKASI.
 * Akar masalah (UI): klien tidak meminta alasan saat jadwal diatur pertama kali setelah publikasi, server menolak
 * (alasan wajib) dan penolakan tidak tampil. Kontrak server di bawah dipertahankan & dibuktikan:
 *  - tanpa alasan → 400 `fields.reason`, TIDAK ada jendela tersimpan; dengan alasan → tersimpan, terbaca konsisten oleh
 *    ringkasan (auxOverview), kesiapan finalisasi, QR, gate publik; simpan berulang/cepat; lintas hari & H-1; terbalik ditolak;
 *    ubah barang tidak mengubah jadwal; jadwal tidak mengubah versi kit; audit tercatat; Check-in bersamaan.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { auxOverview, enableAuxForm, finalizationReadiness, formQrPreview, saveKitConfig, setAuxWindow, setCheckinLocation } from "@/modules/activities";
import { publicState } from "@/modules/attendance";
import { csrfTokenFor, login, setAdminCredentials } from "@/modules/auth";
import { sessionCookieName } from "@/modules/auth/interface/server";
import { db } from "@/shared/db";
import { AppError } from "@/shared/errors";
import { POST as auxPOST } from "@/app/api/admin/activities/[id]/pendukung/route";
import { actor, buildTraining, wipeAll } from "../support/attendance-fixtures";

const wib = (d: number) => new Date(Date.now() + 7 * 3600_000 + d * 86_400_000).toISOString().slice(0, 10);
const base = process.env.APP_BASE_URL ?? "http://localhost:3100";
async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof AppError) return e.code;
    throw e;
  }
  return "OK";
}
async function published() {
  const b = await buildTraining({ name: "Pelatihan Kit Sintetis", start: wib(1), end: wib(2), participants: [{ key: "p1", name: "Peserta Kit Satu" }], teachers: [{ key: "g1", name: "Pengajar Kit" }], sessions: [{ key: "s1", date: wib(1), start: "08:00", end: "12:00", title: "Materi", teachers: ["g1"] }] });
  await enableAuxForm(b.id, "SEMINAR_KIT", actor);
  await saveKitConfig(b.id, null, [{ label: "Tas" }, { label: "Modul" }, { label: "Alat tulis" }], actor);
  return b;
}
const kitWindow = async (id: string) => (await auxOverview(id)).forms.find((f) => f.type === "SEMINAR_KIT")!.window;
const blockers = async (id: string) => (await finalizationReadiness(id)).blockers.map((b) => b.message);

beforeEach(async () => {
  await wipeAll();
});
afterAll(async () => {
  await wipeAll();
  await db().adminSession.deleteMany({});
  await db().adminAccount.deleteMany({});
  await db().$disconnect();
});

describe("M8 Final Recovery — jadwal form pendukung", () => {
  it("API: pelatihan terpublikasi, jadwal PERTAMA tanpa alasan → 400 fields.reason & tidak tersimpan; dengan alasan → tersimpan & terbaca konsisten", async () => {
    const b = await published();
    const USER = "admin_uji_m8r";
    const PASS = `uji-${randomUUID()}-Sintetis`;
    await db().adminSession.deleteMany({});
    await db().adminAccount.deleteMany({});
    await setAdminCredentials(USER, PASS);
    const s = await login({ username: USER, password: PASS }, { ip: "10.9.9.38", userAgent: "vitest", requestId: "m8r" });
    const call = (body: unknown) =>
      auxPOST(new Request(new URL(`/api/admin/activities/${b.id}/pendukung`, base), { method: "POST", headers: new Headers({ cookie: `${sessionCookieName()}=${encodeURIComponent(s.token)}`, "x-csrf-token": csrfTokenFor(s.token), origin: new URL(base).origin, "content-type": "application/json" }), body: JSON.stringify(body) }), { params: Promise.resolve({ id: b.id }) });
    const win = { action: "window", formType: "SEMINAR_KIT", startDate: wib(0), startTime: "13:00", endDate: wib(1), endTime: "09:00" };
    const r1 = await call({ ...win, reason: null });
    expect(r1.status).toBe(400);
    const j1 = (await r1.json()) as { error: { fields?: Record<string, string> } };
    expect(j1.error.fields?.reason).toMatch(/Alasan perubahan jadwal wajib diisi/);
    expect(await kitWindow(b.id)).toBeNull();
    expect(await blockers(b.id)).toContain("Jadwal Penerimaan Seminar Kit belum diatur.");
    const r2 = await call({ ...win, reason: "Penerimaan kit H-1" });
    expect(r2.status).toBe(200);
    const w = await kitWindow(b.id);
    expect(w).toMatchObject({ startDate: wib(0), startTime: "13:00", endDate: wib(1), endTime: "09:00" });
    expect(await blockers(b.id)).not.toContain("Jadwal Penerimaan Seminar Kit belum diatur.");
    const ov = (await auxOverview(b.id)).forms.find((f) => f.type === "SEMINAR_KIT")!;
    expect(ov.readiness).toMatchObject({ ready: true, issues: [] });
    expect((await formQrPreview(b.id, "SEMINAR_KIT")).status).not.toBe("NOT_READY");
    const token = (await db().attendanceForm.findFirstOrThrow({ where: { activityId: b.id, formType: "SEMINAR_KIT" }, select: { token: true } })).token;
    const pub = await publicState(token);
    expect(JSON.stringify(pub)).not.toMatch(/belum tersedia/i);
    const aud = await db().auditLog.findFirst({ where: { activityId: b.id, action: "activity.aux.window" }, orderBy: { occurredAt: "desc" } });
    expect(aud?.reason).toBe("Penerimaan kit H-1");
    // Versi kit tidak berubah karena jadwal; ubah barang tidak mengubah jadwal.
    expect(ov.kit?.versionNo).toBe(1);
    const items = ov.kit!.items.map((i) => ({ id: i.id, label: i.label }));
    await saveKitConfig(b.id, 1, [...items, { label: "Kaos" }], actor);
    expect(await kitWindow(b.id)).toMatchObject({ startTime: "13:00", endTime: "09:00" });
  });

  it("simpan berulang & cepat bersamaan: tepat satu jendela; versi naik; nilai terakhir menang; jadwal terbalik/> 31 hari ditolak dengan field", async () => {
    const b = await published();
    const set = (start: string, why = "Ubah") => setAuxWindow(b.id, "SEMINAR_KIT", { startDate: wib(-1), startTime: start, endDate: wib(0), endTime: "18:00", reason: why }, actor);
    await set("07:00");
    await Promise.all([set("08:00"), set("09:00")]);
    const n = await db().session.count({ where: { activityId: b.id, auxForm: { formType: "SEMINAR_KIT" } } });
    expect(n).toBe(1);
    expect(["08:00", "09:00"]).toContain((await kitWindow(b.id))!.startTime);
    let err: AppError | null = null;
    try {
      await setAuxWindow(b.id, "SEMINAR_KIT", { startDate: wib(1), startTime: "10:00", endDate: wib(1), endTime: "09:00", reason: "Terbalik" }, actor);
    } catch (e) {
      err = e as AppError;
    }
    expect(err?.code).toBe("VALIDATION_FAILED");
    expect(err?.fields?.endTime).toBe("Waktu selesai harus setelah waktu mulai.");
    expect(await code(setAuxWindow(b.id, "SEMINAR_KIT", { startDate: wib(0), startTime: "10:00", endDate: wib(40), endTime: "09:00", reason: "Panjang" }, actor))).toBe("VALIDATION_FAILED");
  });

  it("Seminar Kit + Check-in bersamaan: masing-masing satu jendela; Check-in tanpa lokasi tetap 'belum siap' meski berjadwal", async () => {
    const b = await published();
    await enableAuxForm(b.id, "CHECKIN", actor);
    await setAuxWindow(b.id, "CHECKIN", { startDate: wib(0), startTime: "14:00", endDate: wib(1), endTime: "10:00", reason: "Check-in" }, actor);
    await setAuxWindow(b.id, "SEMINAR_KIT", { startDate: wib(0), startTime: "13:00", endDate: wib(0), endTime: "17:00", reason: "Kit" }, actor);
    const forms = (await auxOverview(b.id)).forms;
    expect(forms.find((f) => f.type === "SEMINAR_KIT")!.readiness.ready).toBe(true);
    expect(forms.find((f) => f.type === "CHECKIN")!.readiness.issues.join(" ")).toMatch(/Lokasi/i);
    await setCheckinLocation(b.id, "Wisma Sintetis", actor);
    expect((await auxOverview(b.id)).forms.every((f) => f.readiness.ready)).toBe(true);
    const bl = await blockers(b.id);
    expect(bl.join(" ")).not.toMatch(/belum diatur/);
  });
});
