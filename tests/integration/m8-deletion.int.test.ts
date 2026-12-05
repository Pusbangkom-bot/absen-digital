/**
 * Integrasi M8 (Master Prompt M8 §3, §4, §6) — DATA SINTETIS, DB uji.
 *  - Jenis kegiatan: enam kategori aktif, Bentuk Kegiatan (Kegiatan Lainnya), pemetaan kategori lama.
 *  - Hapus Kegiatan seragam (mode uji coba dipensiunkan): nol catatan AKTIF → boleh; VOIDED bukan penghalang; FINAL →
 *    Buka Kembali; job aktif menghalangi; grant dicabut atomik; arsip tetap; QR/PDF/monitoring/daftar menyaring;
 *    balapan submit/void/hapus; API + CSRF; trigger DB menegakkan aturan yang sama; tombstone permanen.
 *  - KI-M7-01: penolakan append-only dengan pesan benar untuk setiap tabel bukti.
 *  - KI-M7-02: masa berlaku akses isi ulang ditegakkan di DB (1/6/12/24 jam).
 */
import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  activitySummary,
  changeCategory,
  createDraft,
  deleteActivity,
  deletePreview,
  duplicateActivity,
  enableAuxForm,
  getActivity,
  listActivities,
  publishCheck,
  reopenActivity,
  saveKitConfig,
  setAuxWindow,
  setCheckinLocation,
  setGatePolicy,
  updateInfo,
} from "@/modules/activities";
import { archiveCenter, archiveOverview, cancelFinalization, downloadArchive, requestFinalization, runFinalizationOnce } from "@/modules/archive";
import { correctionState, createGrant, publicState, submitAttendance, voidAttendanceRecord } from "@/modules/attendance";
import { csrfTokenFor, login, setAdminCredentials } from "@/modules/auth";
import { sessionCookieName } from "@/modules/auth/interface/server";
import { documentCenter, generateActivityDocument } from "@/modules/documents";
import { monitoringCenter } from "@/modules/monitoring";
import { db } from "@/shared/db";
import { AppError } from "@/shared/errors";
import { POST as activityPOST } from "@/app/api/admin/activities/[id]/route";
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
const wib = (d: number) => new Date(Date.now() + 7 * 3600_000 + d * 86_400_000).toISOString().slice(0, 10);
let seed = 18_000;
const version = async (id: string) => (await getActivity(id)).version;
const del = async (id: string, reason = "Kegiatan tidak diperlukan") => deleteActivity(id, (await deletePreview(id)).version, reason, null, actor);
const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));

async function today(opts: { allowOther?: boolean } = {}) {
  return buildNonTraining({ name: "Rapat Hapus Sintetis", start: wib(0), end: wib(0), mode: "SEKALI", participants: [{ key: "u", name: "Peserta Hapus Satu" }, { key: "v", name: "Peserta Hapus Dua" }], allowOther: opts.allowOther, forceOpen: true });
}
const sid = (b: Built) => Object.values(b.sessions)[0]!;
async function sign(b: Built, entry: string) {
  await submitAttendance({ token: b.tokens.UMUM!, sessionId: sid(b), entryId: b.entries[entry]!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
}
async function voidAll(id: string) {
  for (const r of await db().attendanceRecord.findMany({ where: { activityId: id, status: "ACTIVE" } })) await voidAttendanceRecord(id, { recordId: r.id, reasonCode: "SALAH_SESI" }, actor);
}

beforeEach(async () => {
  await wipeAll();
});
afterAll(async () => {
  await wipeAll();
  await db().adminSession.deleteMany({});
  await db().adminAccount.deleteMany({});
  await db().$disconnect();
});

describe("M8.1 — jenis kegiatan", () => {
  it("enam kategori aktif; kategori lama ditolak untuk input baru; Kegiatan Lainnya wajib Bentuk Kegiatan; pencarian & label", async () => {
    for (const c of ["PELATIHAN", "RAPAT_KOORDINASI", "SOSIALISASI", "FGD", "PRODUKSI_KONTEN", "LAINNYA"] as const) expect(await code(createDraft({ createKey: randomUUID(), categoryCode: c }, actor))).toBe("OK");
    for (const old of ["RAPAT", "BENCHMARKING", "PENDAMPINGAN", "PODCAST_VIDEO", "SOSIALISASI_SEMINAR"]) expect(await code(createDraft({ createKey: randomUUID(), categoryCode: old as never }, actor))).toBe("VALIDATION_FAILED");
    const { id } = await createDraft({ createKey: randomUUID(), categoryCode: "LAINNYA" }, actor);
    await updateInfo(id, await version(id), { name: "Kunjungan Kerja Sintetis" }, null, actor);
    expect((await publishCheck(id)).errors.map((e) => e.code)).toContain("ACTIVITY_FORM");
    expect(await code(updateInfo(id, await version(id), { activityForm: "x".repeat(101) }, null, actor))).toBe("VALIDATION_FAILED");
    // Unicode & teks mirip HTML disimpan apa adanya (di-escape saat ditampilkan/dicetak).
    await updateInfo(id, await version(id), { activityForm: "  Studi   Banding <b>Ñusantara</b>  " }, null, actor);
    const a = await getActivity(id);
    expect(a.activityForm).toBe("Studi Banding <b>Ñusantara</b>");
    expect(a.category.label).toBe("Kegiatan Lainnya · Studi Banding <b>Ñusantara</b>");
    expect((await publishCheck(id)).errors.map((e) => e.code)).not.toContain("ACTIVITY_FORM");
    expect((await listActivities({ q: "Ñusantara" })).items.map((i) => i.id)).toEqual([id]);
    // Bentuk Kegiatan hanya untuk Kegiatan Lainnya; berganti kategori → dikosongkan.
    await changeCategory(id, await version(id), "FGD", false, actor);
    expect((await getActivity(id)).activityForm).toBeNull();
    expect(await code(updateInfo(id, await version(id), { activityForm: "Benchmarking" }, null, actor))).toBe("VALIDATION_FAILED");
  });

  it("kategori lama tetap pada kegiatan lama (tidak ditulis ulang); tampil & difilter lewat kategori baku; duplikasi memakai kategori aktif", async () => {
    const r = await buildNonTraining({ name: "Rapat Lama Sintetis", start: wib(1), end: wib(1), mode: "SEKALI", participants: [{ key: "u", name: "U" }] });
    const b = await buildNonTraining({ name: "Benchmarking Lama Sintetis", start: wib(2), end: wib(2), mode: "SEKALI", participants: [{ key: "u", name: "U" }] });
    // Simulasi data lama: kategori sumber RAPAT / BENCHMARKING (DB uji).
    await db().$executeRaw`UPDATE "activity" SET "category_id" = (SELECT "id" FROM "activity_category" WHERE "code" = 'RAPAT') WHERE "id" = ${r.id}::uuid`;
    await db().$executeRaw`UPDATE "activity" SET "category_id" = (SELECT "id" FROM "activity_category" WHERE "code" = 'BENCHMARKING') WHERE "id" = ${b.id}::uuid`;
    const ar = await getActivity(r.id);
    expect([ar.category.code, ar.category.sourceCode, ar.category.label, ar.category.legacy]).toEqual(["RAPAT_KOORDINASI", "RAPAT", "Rapat Koordinasi", true]);
    const ab = await getActivity(b.id);
    expect([ab.category.code, ab.category.label]).toEqual(["LAINNYA", "Kegiatan Lainnya · Benchmarking"]);
    expect((await listActivities({ category: "RAPAT_KOORDINASI" })).items.map((i) => i.id)).toEqual([r.id]);
    expect((await listActivities({ category: "LAINNYA" })).items.map((i) => i.id)).toEqual([b.id]);
    expect((await listActivities({ category: "RAPAT" })).items.map((i) => i.id)).toEqual([r.id]); // URL lama tetap bekerja
    expect((await listActivities({ category: "TIDAK_ADA" })).total).toBe(2); // tak dikenal → diabaikan
    const d = (await duplicateActivity(b.id, { createKey: randomUUID(), name: "Salinan Benchmarking", shiftDays: 7 }, actor)) as { id: string };
    const dd = await getActivity(d.id);
    expect([dd.category.sourceCode, dd.activityForm, dd.category.legacy]).toEqual(["LAINNYA", "Benchmarking", false]);
    expect((await db().activity.findUniqueOrThrow({ where: { id: b.id }, include: { category: true } })).category.code).toBe("BENCHMARKING");
  });
});

describe("M8.2 — Hapus Kegiatan seragam", () => {
  it("draf baru → permanen; terpublikasi tanpa catatan → logis, QR & PDF tidak tersedia, hilang dari daftar/monitoring/dashboard/Pusat Dokumen; master tetap", async () => {
    const persons0 = await db().person.count();
    const { id: draft } = await createDraft({ createKey: randomUUID(), categoryCode: "FGD" }, actor);
    expect((await deletePreview(draft)).mode).toBe("PERMANENT");
    expect((await del(draft)).mode).toBe("PERMANENT");
    expect(await db().activity.count({ where: { id: draft } })).toBe(0);
    const b = await today();
    const pv = await deletePreview(b.id);
    expect([pv.mode, pv.blockers, pv.confirmationText]).toEqual(["LOGICAL", [], null]);
    const sum0 = await activitySummary();
    expect((await del(b.id)).mode).toBe("LOGICAL");
    expect(await code(publicState(b.tokens.UMUM!))).toBe("FORM_NOT_FOUND");
    expect(await code(getActivity(b.id))).toBe("NOT_FOUND");
    expect(await code(generateActivityDocument(b.id, "UMUM", "portrait", actor))).toBe("NOT_FOUND");
    expect((await listActivities({})).items.map((i) => i.id)).not.toContain(b.id);
    expect((await monitoringCenter({})).items.map((i) => i.id)).not.toContain(b.id);
    expect((await documentCenter({})).items.map((i) => i.id)).not.toContain(b.id);
    expect((await activitySummary()).total).toBe(sum0.total - 1);
    expect(await db().person.count()).toBe(persons0);
    // Tombstone permanen: tidak dapat dibatalkan, dihapus ulang, atau diduplikasi.
    await expect(db().$executeRaw`UPDATE "activity" SET "deleted_at" = NULL WHERE "id" = ${b.id}::uuid`).rejects.toThrow(/activity_delete_guard/);
    expect(await code(del(b.id))).toBe("NOT_FOUND");
    expect(await code(duplicateActivity(b.id, { createKey: randomUUID(), name: "x", shiftDays: 0 }, actor))).toBe("NOT_FOUND");
  });

  it("tanda tangan aktif → ditolak dengan rincian; setelah dihapus TTD-nya → LANGSUNG dapat dihapus (tanpa langkah lain); bukti tetap utuh", async () => {
    const b = await today({ allowOther: true });
    await sign(b, "u");
    await submitAttendance({ token: b.tokens.UMUM!, sessionId: sid(b), other: { name: "Tamu Hapus Sintetis", nip: null, positionTitle: "Narasumber", institution: "Instansi Fiktif" }, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
    const pv = await deletePreview(b.id);
    expect(pv.mode).toBe("PROTECTED");
    expect(pv.blockers[0]).toMatchObject({ code: "ACTIVE_RECORDS", action: "monitoring", detail: [{ formType: "UMUM", active: 2, sessions: 1 }] });
    expect(await code(del(b.id))).toBe("IN_USE");
    // DB menegakkan aturan yang sama (walau aplikasi dilewati).
    await expect(db().$executeRaw`UPDATE "activity" SET "deleted_at" = now() WHERE "id" = ${b.id}::uuid`).rejects.toThrow(/activity_delete_guard/);
    await voidAll(b.id);
    const hashes0 = (await db().attendanceRecord.findMany({ where: { activityId: b.id }, orderBy: { id: "asc" }, select: { id: true, integritySha256: true, status: true } })).map((r) => `${r.id}:${r.integritySha256}:${r.status}`);
    expect((await deletePreview(b.id)).mode).toBe("LOGICAL");
    expect((await del(b.id, "Pengujian selesai")).mode).toBe("LOGICAL");
    const hashes1 = (await db().attendanceRecord.findMany({ where: { activityId: b.id }, orderBy: { id: "asc" }, select: { id: true, integritySha256: true, status: true } })).map((r) => `${r.id}:${r.integritySha256}:${r.status}`);
    expect(hashes1).toEqual(hashes0);
    expect(await db().attendanceSignature.count({ where: { record: { activityId: b.id } } })).toBe(2);
    const audit = await db().auditLog.findFirstOrThrow({ where: { activityId: b.id, action: "activity.delete_logical" } });
    expect(audit.reason).toBe("Pengujian selesai");
    expect(json(audit)).not.toMatch(/data:image|base64|[0-9]{18}/);
  });

  it("pelatihan empat jenis daftar hadir: satu jenis masih aktif → ditolak dengan rincian jenisnya; semua dibatalkan → terhapus", async () => {
    const b = await buildTraining({
      name: "Pelatihan Hapus Sintetis",
      start: wib(0),
      end: wib(0),
      participants: [{ key: "p1", name: "Peserta Hapus A" }, { key: "p2", name: "Peserta Hapus B" }],
      teachers: [{ key: "g1", name: "Pengajar Hapus" }],
      sessions: [{ key: "s1", date: wib(0), start: "00:00", end: "23:59", title: "Materi Hapus", teachers: ["g1"] }],
      forceOpen: true,
    });
    await enableAuxForm(b.id, "SEMINAR_KIT", actor);
    await enableAuxForm(b.id, "CHECKIN", actor);
    await saveKitConfig(b.id, null, [{ label: "Tas" }], actor);
    await setCheckinLocation(b.id, "Wisma Sintetis", actor);
    const kw = await setAuxWindow(b.id, "SEMINAR_KIT", { startDate: wib(0), startTime: "00:00", endDate: wib(0), endTime: "23:59", reason: "Atur" }, actor);
    const cw = await setAuxWindow(b.id, "CHECKIN", { startDate: wib(0), startTime: "00:00", endDate: wib(0), endTime: "23:59", reason: "Atur" }, actor);
    const forms = await db().attendanceForm.findMany({ where: { activityId: b.id }, select: { id: true, formType: true, token: true } });
    const kit = forms.find((f) => f.formType === "SEMINAR_KIT")!;
    const chk = forms.find((f) => f.formType === "CHECKIN")!;
    await setGatePolicy(b.id, kw.sessionId, kit.id, { mode: "PAKSA_BUKA", reason: "Uji" }, actor);
    await setGatePolicy(b.id, cw.sessionId, chk.id, { mode: "PAKSA_BUKA", reason: "Uji" }, actor);
    await submitAttendance({ token: b.tokens.PESERTA!, sessionId: b.sessions.s1!, entryId: b.entries.p1!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
    await submitAttendance({ token: b.tokens.PENGAJAR!, sessionId: b.sessions.s1!, entryId: b.entries.g1!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
    const st = await publicState(kit.token);
    await submitAttendance({ token: kit.token, sessionId: kw.sessionId, entryId: b.entries.p1!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++), kit: { versionId: st.kit!.versionId, items: [st.kit!.items[0]!.id] } });
    await submitAttendance({ token: chk.token, sessionId: cw.sessionId, entryId: b.entries.p2!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
    expect((await deletePreview(b.id)).blockers[0]!.detail!.map((d) => d.formType)).toEqual(["PESERTA", "PENGAJAR", "SEMINAR_KIT", "CHECKIN"]);
    for (const r of await db().attendanceRecord.findMany({ where: { activityId: b.id, status: "ACTIVE", formId: { not: chk.id } } })) await voidAttendanceRecord(b.id, { recordId: r.id, reasonCode: "SALAH_SESI" }, actor);
    const pv = await deletePreview(b.id);
    expect(pv.mode).toBe("PROTECTED");
    expect(pv.blockers[0]!.detail).toEqual([{ formType: "CHECKIN", label: "Check-in", active: 1, sessions: 1 }]);
    await voidAll(b.id);
    expect((await del(b.id)).mode).toBe("LOGICAL");
    for (const t of [b.tokens.PESERTA!, b.tokens.PENGAJAR!, kit.token, chk.token]) expect(await code(publicState(t))).toBe("FORM_NOT_FOUND");
    expect(await db().attendanceKitItem.count({ where: { record: { activityId: b.id } } })).toBe(1);
  });

  it("FINAL → ditolak (arah Buka Kembali); Buka Kembali → batalkan TTD → hapus; arsip tetap utuh, ditemukan di Pusat Arsip 'kegiatan dihapus', unduhan = byte asli", async () => {
    const b = await buildNonTraining({ name: "Rapat Final Hapus", start: wib(-1), end: wib(-1), mode: "SEKALI", participants: [{ key: "u", name: "U" }], forceOpen: true });
    await sign(b, "u");
    await setGatePolicy(b.id, sid(b), b.formIds.UMUM!, { mode: "IKUTI_JADWAL" }, actor);
    await requestFinalization(b.id, { version: await version(b.id), reason: "Selesai", confirm: "FINAL", requestKey: randomUUID() }, actor);
    expect((await runFinalizationOnce("m8"))?.outcome).toBe("SUCCEEDED");
    const pv = await deletePreview(b.id);
    expect([pv.mode, pv.blockers.map((x) => [x.code, x.action])]).toEqual(["PROTECTED", [["FINAL", "reopen"]]]);
    expect(await code(del(b.id))).toBe("IN_USE");
    const ov0 = await archiveOverview(b.id);
    const a0 = ov0.versions[0]!.documents[0]!;
    await reopenActivity(b.id, await version(b.id), "Koreksi", "BUKA", actor);
    expect((await deletePreview(b.id)).mode).toBe("PROTECTED"); // TTD masih aktif
    await voidAll(b.id);
    const pv2 = await deletePreview(b.id);
    expect([pv2.mode, pv2.archiveVersions]).toEqual(["LOGICAL", 1]);
    await del(b.id);
    const ov1 = await archiveOverview(b.id, { includeDeleted: true });
    expect(ov1.versions[0]!.documents.map((d) => d.sha256)).toEqual(ov0.versions[0]!.documents.map((d) => d.sha256));
    const center = await archiveCenter({});
    const row = center.items.find((i) => i.archiveId === a0.id)!;
    expect([row.activityDeleted, row.state]).toEqual([true, "SEBELUMNYA"]);
    expect((await archiveCenter({ state: "BERLAKU" })).items.find((i) => i.activityId === b.id)).toBeUndefined();
    const dl = await downloadArchive(b.id, a0.id, actor);
    expect(createHash("sha256").update(dl.pdf).digest("hex")).toBe(a0.sha256);
  });

  it("job finalisasi aktif menghalangi (aplikasi & DB); akses isi ulang aktif dicabut atomik saat hapus", async () => {
    const b = await buildNonTraining({ name: "Rapat Job Hapus", start: wib(-1), end: wib(-1), mode: "SEKALI", participants: [{ key: "u", name: "U" }, { key: "v", name: "V" }], forceOpen: true });
    await sign(b, "u");
    await setGatePolicy(b.id, sid(b), b.formIds.UMUM!, { mode: "IKUTI_JADWAL" }, actor);
    const job = await requestFinalization(b.id, { version: await version(b.id), reason: "Selesai", confirm: "FINAL", requestKey: randomUUID() }, actor);
    expect((await deletePreview(b.id)).blockers.map((x) => x.code)).toContain("FINALIZING");
    await cancelFinalization(b.id, job.id, actor);
    await voidAll(b.id);
    const g = await createGrant(b.id, { formType: "UMUM", sessionId: sid(b), rosterEntryId: b.entries.u!, reason: "Isi ulang", validHours: 24 }, actor);
    const pv = await deletePreview(b.id);
    expect([pv.mode, pv.openGrants]).toEqual(["LOGICAL", 1]);
    await del(b.id);
    const row = await db().correctionGrant.findUniqueOrThrow({ where: { id: g.grant.id } });
    expect(row.revokedReason).toBe("Kegiatan dihapus");
    expect(await code(correctionState(new URL(g.link).pathname.split("/").pop()!))).toBe("GRANT_UNAVAILABLE");
  });

  it("data lama bertanda uji coba yang sudah dibersihkan tetap dapat dihapus dengan aturan yang sama (tanpa jalur khusus)", async () => {
    const b = await today();
    await sign(b, "u");
    await voidAll(b.id);
    await db().$executeRaw`UPDATE "activity" SET "trial_marked_at" = now(), "trial_source" = 'PO_AUTHORIZATION', "trial_reason" = 'Data lama' WHERE "id" = ${b.id}::uuid`;
    await db().$executeRaw`UPDATE "activity" SET "documents_cleared_at" = now(), "documents_cleared_reason" = 'Dibersihkan (lama)' WHERE "id" = ${b.id}::uuid`;
    expect((await deletePreview(b.id)).mode).toBe("LOGICAL");
    expect((await del(b.id)).mode).toBe("LOGICAL");
  });

  it("balapan: submit publik vs hapus (kedua urutan) & dua admin menghapus bersamaan → konsisten, satu audit", async () => {
    for (let i = 0; i < 4; i++) {
      await wipeAll();
      const b = await today();
      const pv = await deletePreview(b.id);
      const [s, d] = await Promise.all([
        code(submitAttendance({ token: b.tokens.UMUM!, sessionId: sid(b), entryId: b.entries.u!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) })),
        code(deleteActivity(b.id, pv.version, "Balapan", null, actor)),
      ]);
      const deleted = !!(await db().activity.findUniqueOrThrow({ where: { id: b.id } })).deletedAt;
      const active = await db().attendanceRecord.count({ where: { activityId: b.id, status: "ACTIVE" } });
      if (deleted) expect([d, active]).toEqual(["OK", 0]);
      else expect([s, d, active]).toEqual(["OK", "IN_USE", 1]);
      expect(s === "OK" && d === "OK").toBe(false);
    }
    const b = await today();
    const v = (await deletePreview(b.id)).version;
    const outs = await Promise.all([1, 2, 3].map(() => code(deleteActivity(b.id, v, "Dua admin", null, actor))));
    expect(outs.filter((o) => o === "OK")).toHaveLength(1);
    expect(outs.filter((o) => o !== "OK").every((o) => o === "NOT_FOUND" || o === "VERSION_CONFLICT")).toBe(true);
    expect(await db().auditLog.count({ where: { activityId: b.id, action: "activity.delete_logical" } })).toBe(1);
  });

  it("API: satu konfirmasi + alasan (tanpa ketik HAPUS); tanpa CSRF 403; tanpa alasan 400", async () => {
    const USER = "admin_uji_m8";
    const PASS = `uji-${randomUUID()}-Sintetis`;
    const base = process.env.APP_BASE_URL ?? "http://localhost:3100";
    await db().adminSession.deleteMany({});
    await db().adminAccount.deleteMany({});
    await setAdminCredentials(USER, PASS);
    const s = await login({ username: USER, password: PASS }, { ip: "10.9.9.18", userAgent: "vitest", requestId: "m8" });
    const b = await today();
    const call = (body: unknown, csrf = true) => {
      const headers = new Headers({ cookie: `${sessionCookieName()}=${encodeURIComponent(s.token)}`, origin: new URL(base).origin, "content-type": "application/json" });
      if (csrf) headers.set("x-csrf-token", csrfTokenFor(s.token));
      return activityPOST(new Request(new URL(`/api/admin/activities/${b.id}`, base), { method: "POST", headers, body: JSON.stringify(body) }), { params: Promise.resolve({ id: b.id }) });
    };
    const v = (await deletePreview(b.id)).version;
    expect((await call({ action: "delete", version: v, reason: "Tidak jadi" }, false)).status).toBe(403);
    expect((await call({ action: "delete", version: v, reason: "" })).status).toBe(400); // VALIDATION_FAILED = 400 (konvensi aplikasi)
    const ok = await call({ action: "delete", version: v, reason: "Tidak jadi dilaksanakan" });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ mode: "LOGICAL" });
  });
});

describe("M8.4 — proteksi DB (KI-M7-01, KI-M7-02)", () => {
  it("KI-M7-01: UPDATE/DELETE langsung pada catatan & TTD ditolak dengan pesan append-only yang benar", async () => {
    const b = await today();
    await sign(b, "u");
    const rec = await db().attendanceRecord.findFirstOrThrow({ where: { activityId: b.id } });
    const append = /append-only/;
    await expect(db().$executeRaw`DELETE FROM "attendance_signature" WHERE "id" = ${rec.signatureId}::uuid`).rejects.toThrow(append);
    await expect(db().$executeRaw`UPDATE "attendance_signature" SET "sha256" = "sha256" WHERE "id" = ${rec.signatureId}::uuid`).rejects.toThrow(append);
    await expect(db().$executeRaw`DELETE FROM "attendance_record" WHERE "id" = ${rec.id}::uuid`).rejects.toThrow(append);
    await expect(db().$executeRaw`UPDATE "attendance_record" SET "status" = 'VOIDED' WHERE "id" = ${rec.id}::uuid`).rejects.toThrow(append); // tanpa baris attendance_void
    for (const fn of [() => db().$executeRaw`DELETE FROM "attendance_signature" WHERE "id" = ${rec.signatureId}::uuid`]) {
      await expect(fn()).rejects.not.toThrow(/has no field/);
    }
    // Transisi yang diizinkan (lewat jalur void resmi) tetap berfungsi.
    await voidAttendanceRecord(b.id, { recordId: rec.id, reasonCode: "SALAH_SESI" }, actor);
    expect((await db().attendanceRecord.findUniqueOrThrow({ where: { id: rec.id } })).status).toBe("VOIDED");
  });

  it("KI-M7-02: DB menolak akses isi ulang baru di luar 1/6/12/24 jam (INSERT langsung)", async () => {
    const b = await today();
    await sign(b, "u");
    await voidAll(b.id);
    const g = await createGrant(b.id, { formType: "UMUM", sessionId: sid(b), rosterEntryId: b.entries.u!, reason: "Isi ulang", validHours: 12 }, actor);
    const src = await db().correctionGrant.findUniqueOrThrow({ where: { id: g.grant.id } });
    const insert = (hours: number) => db().$executeRaw`
      INSERT INTO "correction_grant" ("id", "activity_id", "form_id", "session_id", "roster_entry_id", "source_record_id", "token_sha256", "reason", "valid_until", "created_at")
      VALUES (gen_random_uuid(), ${src.activityId}::uuid, ${src.formId}::uuid, ${src.sessionId}::uuid, ${src.rosterEntryId}::uuid, ${src.sourceRecordId}::uuid, ${randomUUID().replace(/-/g, "").padEnd(64, "0")}, 'Langsung', now() + make_interval(hours => ${hours}), now())`;
    await expect(insert(48)).rejects.toThrow(/correction_grant_m8_validity/);
    await expect(insert(2)).rejects.toThrow(/correction_grant_m8_validity/);
  });
});
