/**
 * M9.4.1 — Uji integrasi penuh FGD Narasumber Attendance (20 skenario fungsional + DB triggers + keamanan + konkurensi).
 * Database uji `absen_test` pada 127.0.0.1:5442, 100% DATA SINTETIS.
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as printGET, POST as printPOST } from "@/app/api/admin/activities/[id]/print/route";
import { GET as qrGET } from "@/app/api/admin/activities/[id]/qr/route";
import {
  addFromMaster,
  addManual,
  changeCategory,
  createDraft,
  duplicateActivity,
  formQrPreview,
  getActivity,
  listRoster,
  publishCheck,
  reopenActivity,
  setGatePolicy,
  setNarasumberEnabled,
  setNonTrainingSchedule,
  setOptions,
  updateInfo,
} from "@/modules/activities";
import {
  archiveCenter,
  archiveOverview,
  finalizeActivitySnapshot,
  requestFinalization,
  runFinalizationOnce,
} from "@/modules/archive";
import {
  createGrant,
  publicIdentity,
  publicNames,
  publicState,
  submitAttendance,
  submitCorrection,
  voidAttendanceRecord,
} from "@/modules/attendance";
import { csrfTokenFor, login, setAdminCredentials } from "@/modules/auth";
import { sessionCookieName } from "@/modules/auth/interface/server";
import {
  documentCatalog,
  documentCenter,
  documentFileName,
  loadPrintMeta,
  loadPrintSections,
  loadPrintSignatureBatch,
} from "@/modules/documents";
import { createOrganizer, createPerson, createWorkUnit, updatePerson } from "@/modules/master-data";
import { activityMonitoring, monitoringCenter } from "@/modules/monitoring";
import { db } from "@/shared/db";
import { AppError } from "@/shared/errors";
import { actor, publishActivity, signatureDataUrl, wipeAll } from "../support/attendance-fixtures";

const USER = "admin_uji_m941";
const PASS = `m941-${randomUUID()}-Sintetis`;
const BASE = process.env.APP_BASE_URL ?? "http://localhost:3100";
const wib = (d: number) => new Date(Date.now() + 7 * 3600_000 + d * 86_400_000).toISOString().slice(0, 10);

let savedPdfEngine: string | undefined;
let authToken = "";
let csrf = "";
let seed = 9410;

function authedReq(url: string, init: RequestInit & { auth?: boolean; csrfOverride?: string | null } = {}) {
  const headers = new Headers(init.headers);
  if (init.auth !== false) headers.set("cookie", `${sessionCookieName()}=${encodeURIComponent(authToken)}`);
  if (init.csrfOverride !== null) headers.set("x-csrf-token", init.csrfOverride ?? csrf);
  headers.set("origin", new URL(BASE).origin);
  if (!headers.has("content-type")) headers.set("content-type", "application/json");
  return new Request(new URL(url, BASE), { ...init, headers });
}

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    if (err instanceof AppError) return err.code;
    throw err;
  }
  return "OK";
}

async function createBaseFgd(opts: {
  name?: string;
  mode?: "SEKALI" | "HARIAN";
  start?: string;
  end?: string;
  enableNarasumber?: boolean;
  allowOther?: boolean;
  publish?: boolean;
} = {}) {
  const orgName = `Unit Penyelenggara FGD ${seed++}`;
  await createOrganizer({ name: orgName }, actor);
  const org = await db().organizerUnit.findFirstOrThrow({ where: { name: orgName }, select: { id: true } });
  const unit = await createWorkUnit(`Unit Kerja FGD ${seed++}`, actor);
  const start = opts.start ?? wib(-2);
  const end = opts.end ?? (opts.mode === "HARIAN" ? wib(-1) : start);
  const { id } = await createDraft({ createKey: randomUUID(), categoryCode: "FGD" }, actor);
  let a = await getActivity(id);
  const u = await updateInfo(
    id,
    a.version,
    { name: opts.name ?? "FGD Penyusunan Modul Sintetis", organizerId: org.id, startDate: start, endDate: end, location: "Ruang Rapat Pusbangkom" },
    null,
    actor,
  );
  let v = u.version;
  if (opts.enableNarasumber === false) {
    const t = await setNarasumberEnabled(id, v, false, actor);
    v = t.version;
  }
  if (opts.allowOther) {
    const o = await setOptions(id, v, { allowOther: true }, actor);
    v = o.version;
  }
  const mode = opts.mode ?? "SEKALI";
  const sch = await setNonTrainingSchedule(
    id,
    v,
    mode === "HARIAN"
      ? { mode: "HARIAN", start: "09:00", end: "12:00", perDay: { [start]: { start: "09:00", end: "12:00" }, [end]: { start: "09:00", end: "12:00" } } }
      : { mode: "SEKALI", start: "09:00", end: "12:00" },
    actor,
  );
  v = sch.version;

  const p1 = await addManual(id, "UMUM", { kind: "INTERNAL", name: "Peserta FGD Satu Sintetis", nip: "199101012015011001", positionTitle: "Analis Kebijakan", workUnitId: unit.id, institution: null, rank: "III/b" }, actor);
  let s1: { id: string } | null = null;
  let s2: { id: string } | null = null;
  if (opts.enableNarasumber !== false) {
    s1 = await addManual(id, "NARASUMBER", { kind: "INTERNAL", name: "Dr. Narasumber Internal Sintetis", nip: "197805102003121002", positionTitle: "Widyaiswara Ahli Utama", workUnitId: unit.id, institution: null, rank: "IV/d" }, actor);
    s2 = await addManual(id, "NARASUMBER", { kind: "EXTERNAL", name: "Prof. Narasumber Eksternal Sintetis", nip: null, positionTitle: "Akademisi", workUnitId: null, institution: "Universitas Sintetis Nusantara", rank: null }, actor);
  }
  if (opts.publish !== false) {
    await publishActivity(id);
  }
  a = await getActivity(id);
  const forms = await db().attendanceForm.findMany({ where: { activityId: id }, select: { id: true, formType: true, token: true, enabled: true } });
  const sessions = await db().session.findMany({ where: { activityId: id, auxFormId: null }, orderBy: { startsAt: "asc" }, select: { id: true } });
  return {
    id,
    activity: a,
    umumForm: forms.find((f) => f.formType === "UMUM")!,
    nsForm: forms.find((f) => f.formType === "NARASUMBER") ?? null,
    sessions,
    p1Id: p1.id,
    s1Id: s1?.id ?? null,
    s2Id: s2?.id ?? null,
  };
}

beforeEach(async () => {
  savedPdfEngine = process.env.PDF_ENGINE;
  process.env.PDF_ENGINE = "browser-print";
  await wipeAll();
  await db().adminSession.deleteMany({});
  await db().adminAccount.deleteMany({});
  await setAdminCredentials(USER, PASS);
  const res = await login({ username: USER, password: PASS }, { ip: "10.9.41.1", userAgent: "vitest-m941", requestId: "m941-int" });
  authToken = res.token;
  csrf = csrfTokenFor(authToken);
});

afterEach(() => {
  if (savedPdfEngine === undefined) delete process.env.PDF_ENGINE;
  else process.env.PDF_ENGINE = savedPdfEngine;
});

afterAll(async () => {
  await db().$disconnect();
});

describe("M9.4.1 — FGD Narasumber Attendance (20 skenario + DB guards + keamanan)", () => {
  it("S1–S4: FGD baru default UMUM + NARASUMBER, dapat dinonaktifkan sebelum ada catatan, kategori lain tetap non-NARASUMBER, dan FGD lama tetap kompatibel", async () => {
    // 1. FGD baru → aktif default UMUM + NARASUMBER dengan token terpisah
    const fgd = await createBaseFgd({ publish: false });
    expect(fgd.activity.narasumber.supported).toBe(true);
    expect(fgd.activity.narasumber.enabled).toBe(true);
    expect(fgd.activity.forms.map((f) => f.type)).toEqual(["UMUM", "NARASUMBER"]);
    expect(fgd.umumForm.token).not.toBe(fgd.nsForm!.token);

    // 2. Nonaktifkan Narasumber pada FGD baru (0 catatan) → berhasil, QR & dokumen Narasumber tidak muncul
    const fgdNoNs = await createBaseFgd({ name: "FGD Tanpa Narasumber Sintetis", enableNarasumber: false, publish: true });
    expect(fgdNoNs.activity.narasumber.supported).toBe(true);
    expect(fgdNoNs.activity.narasumber.enabled).toBe(false);
    expect(fgdNoNs.activity.forms.map((f) => f.type)).toEqual(["UMUM"]);
    expect(await code(formQrPreview(fgdNoNs.id, "NARASUMBER"))).toBe("NOT_FOUND");
    expect((await documentCatalog(fgdNoNs.id)).items.map((i) => i.kind)).toEqual(["UMUM"]);
    expect(await publicState(fgdNoNs.nsForm!.token).catch((e: AppError) => e.code)).toBe("FORM_NOT_FOUND");

    // 3. FGD lama (legacy tanpa baris attendance_form NARASUMBER) tetap berfungsi normal & tidak otomatis berubah
    const legacyFgd = await createBaseFgd({ name: "FGD Legacy M9.4 Sintetis", publish: false });
    await db().rosterEntry.deleteMany({ where: { formId: legacyFgd.nsForm!.id } });
    await db().attendanceForm.delete({ where: { id: legacyFgd.nsForm!.id } });
    await publishActivity(legacyFgd.id);
    const legacyDetail = await getActivity(legacyFgd.id);
    expect(legacyDetail.narasumber.supported).toBe(true);
    expect(legacyDetail.narasumber.enabled).toBe(false);
    expect(legacyDetail.narasumber.formId).toBeNull();
    expect(legacyDetail.forms.map((f) => f.type)).toEqual(["UMUM"]);
    expect((await documentCatalog(legacyFgd.id)).items.map((i) => i.kind)).toEqual(["UMUM"]);

    // 4. M9.5: seluruh kategori nonpelatihan mendukung NARASUMBER; hanya PELATIHAN yang TIDAK mendukung NARASUMBER
    for (const cat of ["RAPAT_KOORDINASI", "SOSIALISASI", "PRODUKSI_KONTEN", "LAINNYA"] as const) {
      const { id } = await createDraft({ createKey: randomUUID(), categoryCode: cat }, actor);
      const d = await getActivity(id);
      expect(d.narasumber.supported).toBe(true);
      expect(d.narasumber.enabled).toBe(true);
      expect(d.forms.map((f) => f.type)).toEqual(["UMUM", "NARASUMBER"]);
    }
    const { id: pelId } = await createDraft({ createKey: randomUUID(), categoryCode: "PELATIHAN" }, actor);
    const dPel = await getActivity(pelId);
    expect(dPel.narasumber.supported).toBe(false);
    expect(dPel.narasumber.enabled).toBe(false);
    expect(dPel.forms.some((f) => f.type === "NARASUMBER")).toBe(false);
    expect(await code(setNarasumberEnabled(pelId, dPel.version, true, actor))).toBe("VALIDATION_FAILED");

    // Uji trigger DB langsung: menolak INSERT form NARASUMBER pada PELATIHAN
    await expect(
      db().attendanceForm.create({ data: { activityId: pelId, formType: "NARASUMBER", token: randomUUID() } }),
    ).rejects.toThrow();

    // Ubah kategori FGD DRAF ke sesama nonpelatihan (RAPAT_KOORDINASI) tanpa reset → NARASUMBER tetap dipertahankan;
    // ubah ke PELATIHAN membutuhkan konfirmasi reset dan mengganti ke PESERTA + PENGAJAR.
    const draftFgd = await createBaseFgd({ name: "FGD Ganti Kategori", publish: false });
    await changeCategory(draftFgd.id, draftFgd.activity.version, "RAPAT_KOORDINASI", false, actor);
    const afterSameKind = await getActivity(draftFgd.id);
    expect(afterSameKind.category.code).toBe("RAPAT_KOORDINASI");
    expect(afterSameKind.forms.map((f) => f.type)).toEqual(["UMUM", "NARASUMBER"]);
    expect(await code(changeCategory(draftFgd.id, afterSameKind.version, "PELATIHAN", false, actor))).toBe("VALIDATION_FAILED");
    await changeCategory(draftFgd.id, afterSameKind.version, "PELATIHAN", true, actor);
    const afterPel = await getActivity(draftFgd.id);
    expect(afterPel.category.code).toBe("PELATIHAN");
    expect(afterPel.forms.map((f) => f.type)).toEqual(["PESERTA", "PENGAJAR"]);
  });

  it("S5–S11: Master internal/eksternal/manual, orang yang sama sebagai Peserta & Narasumber, QR terpisah, gate independen, Lainnya tidak muncul di Narasumber, dan pengisian kehadiran", async () => {
    const unit = await createWorkUnit("Unit Pusat FGD", actor);
    const pegInternal = await createPerson(
      "INTERNAL",
      { name: "Dr. Pegawai Ganda FGD", nip: "198501012010011005", positionTitle: "Analis Utama", workUnitId: unit.id, institution: null, rank: "IV/b", confirmPossibleDuplicate: true },
      actor,
    );
    const pegEksternal = await createPerson(
      "EXTERNAL",
      { name: "Narasumber Eksternal Master", nip: null, positionTitle: "Pakar Kebijakan", workUnitId: null, institution: "Lembaga Kajian Sintetis", rank: null, confirmPossibleDuplicate: true },
      actor,
    );

    const fgd = await createBaseFgd({ name: "Penyusunan Rekomendasi FGD", allowOther: true, publish: false });
    // Tambahkan orang yang sama ke UMUM (Peserta) DAN NARASUMBER → tidak bentrok!
    await addFromMaster(fgd.id, "UMUM", [pegInternal.id], actor);
    await addFromMaster(fgd.id, "NARASUMBER", [pegInternal.id, pegEksternal.id], actor);

    const rosterNs = await listRoster(fgd.id, { formType: "NARASUMBER", sort: "admin", page: 1, pageSize: 25 });
    expect(rosterNs.total).toBe(4); // 2 manual + 2 master

    // Publikasikan & buka gate NARASUMBER saja (gate UMUM tetap DITUTUP!)
    await publishActivity(fgd.id);
    const sid = fgd.sessions[0]!.id;
    await setGatePolicy(fgd.id, sid, fgd.nsForm!.id, { mode: "PAKSA_BUKA", reason: "Buka gate narasumber saja" }, actor);
    await setGatePolicy(fgd.id, sid, fgd.umumForm.id, { mode: "PAKSA_TUTUP", reason: "Tutup gate peserta" }, actor);

    // State publik: NARASUMBER TERBUKA, judul benar, allowOther FALSE; UMUM DITUTUP!
    const nsSt = await publicState(fgd.nsForm!.token);
    expect(nsSt.status).toBe("TERBUKA");
    expect(nsSt.form.type).toBe("NARASUMBER");
    expect(nsSt.form.title).toBe("DAFTAR HADIR NARASUMBER");
    expect(nsSt.form.allowOther).toBe(false);

    const umumSt = await publicState(fgd.umumForm.token);
    expect(umumSt.status).toBe("DITUTUP");
    expect(umumSt.form.title).toBe("DAFTAR HADIR PESERTA");
    expect(umumSt.form.allowOther).toBe(true);

    // Tolak Lainnya pada NARASUMBER
    expect(
      await code(
        submitAttendance({
          token: fgd.nsForm!.token,
          sessionId: sid,
          other: { name: "Tamu Gelap", nip: null, positionTitle: "Tamu", institution: "Luar" },
          idempotencyKey: randomUUID(),
          signature: signatureDataUrl(seed++),
        }),
      ),
    ).toBe("OTHER_DISABLED");

    // Autofill & submit Narasumber (internal & eksternal tanpa NIP)
    const nsNames = await publicNames(fgd.nsForm!.token, "Pegawai Ganda", null);
    expect(nsNames.items).toHaveLength(1);
    const nsEntryInternal = nsNames.items[0]!.id;
    const idView = await publicIdentity(fgd.nsForm!.token, nsEntryInternal);
    expect(idView.entry.nip).toBe("198501012010011005");
    expect(idView.entry.unitLabel).toBe("Unit Kerja");

    const nsExtNames = await publicNames(fgd.nsForm!.token, "Eksternal Master", null);
    const nsEntryExt = nsExtNames.items[0]!.id;
    const extIdView = await publicIdentity(fgd.nsForm!.token, nsEntryExt);
    expect(extIdView.entry.nip).toBeNull();
    expect(extIdView.entry.unitLabel).toBe("Instansi");

    // Submit dua narasumber
    const r1 = await submitAttendance({ token: fgd.nsForm!.token, sessionId: sid, entryId: nsEntryInternal, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
    expect(r1.name).toBe("Dr. Pegawai Ganda FGD");
    const r2 = await submitAttendance({ token: fgd.nsForm!.token, sessionId: sid, entryId: nsEntryExt, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
    expect(r2.name).toBe("Narasumber Eksternal Master");

    // Tidak dapat menonaktifkan NARASUMBER setelah sudah ada catatan kehadiran (baik service maupun trigger DB!)
    const curAct = await getActivity(fgd.id);
    expect(curAct.narasumber.hasEvidence).toBe(true);
    expect(await code(setNarasumberEnabled(fgd.id, curAct.version, false, actor))).toBe("IN_USE");
    await expect(db().attendanceForm.update({ where: { id: fgd.nsForm!.id }, data: { enabled: false } })).rejects.toThrow();

    // Konkurensi: submit paralel 2× untuk narasumber & sesi yang sama → tepat 1 berhasil, 1 ditolak ALREADY_SIGNED
    const [cA, cB] = await Promise.all([
      code(submitAttendance({ token: fgd.nsForm!.token, sessionId: sid, entryId: fgd.s2Id!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) })),
      code(submitAttendance({ token: fgd.nsForm!.token, sessionId: sid, entryId: fgd.s2Id!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) })),
    ]);
    expect([cA, cB].sort()).toEqual(["ALREADY_SIGNED", "OK"]);

    // Buka gate UMUM → orang yang SAMA juga bisa absen sebagai Peserta tanpa bentrok duplikasi
    await setGatePolicy(fgd.id, sid, fgd.umumForm.id, { mode: "PAKSA_BUKA", reason: "Buka peserta" }, actor);
    const pNames = await publicNames(fgd.umumForm.token, "Pegawai Ganda", null);
    const pEntryInternal = pNames.items[0]!.id;
    const rp = await submitAttendance({ token: fgd.umumForm.token, sessionId: sid, entryId: pEntryInternal, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
    expect(rp.name).toBe("Dr. Pegawai Ganda FGD");

    // Peserta Lainnya juga tetap berfungsi pada UMUM FGD
    const ro = await submitAttendance({
      token: fgd.umumForm.token,
      sessionId: sid,
      other: { name: "Peserta Tambahan FGD", nip: null, positionTitle: "Staf", institution: "Instansi Mitra" },
      idempotencyKey: randomUUID(),
      signature: signatureDataUrl(seed++),
    });
    expect(ro.name).toBe("Peserta Tambahan FGD");

    // S12: Monitoring terpisah — penyebut & progres Peserta ≠ Narasumber
    const monUmum = await activityMonitoring(fgd.id, { formType: "UMUM", sessionId: sid });
    expect(monUmum.formTypes).toEqual(["UMUM", "NARASUMBER"]);
    expect(monUmum.sessions[0]!.metrics.R).toBe(2); // 1 manual + 1 master
    expect(monUmum.sessions[0]!.metrics.H).toBe(1);
    expect(monUmum.sessions[0]!.metrics.A).toBe(1); // Lainnya hanya pada UMUM!

    const monNs = await activityMonitoring(fgd.id, { formType: "NARASUMBER", sessionId: sid });
    expect(monNs.sessions[0]!.metrics.R).toBe(4);
    expect(monNs.sessions[0]!.metrics.H).toBe(3);
    expect(monNs.sessions[0]!.metrics.A).toBe(0);

    // S13: Void & koreksi grant untuk Narasumber
    const recNs = await db().attendanceRecord.findFirstOrThrow({ where: { activityId: fgd.id, formType: "NARASUMBER", rosterEntryId: nsEntryExt, status: "ACTIVE" } });
    await voidAttendanceRecord(fgd.id, { recordId: recNs.id, reasonCode: "SALAH_NAMA" }, actor);
    await setGatePolicy(fgd.id, sid, fgd.nsForm!.id, { mode: "PAKSA_TUTUP", reason: "Tutup gate" }, actor);
    const { link } = await createGrant(fgd.id, { formType: "NARASUMBER", sessionId: sid, rosterEntryId: nsEntryExt, reason: "Koreksi TTD narasumber", validHours: 6 }, actor);
    const grantToken = new URL(link).pathname.split("/").pop()!;
    const corrReceipt = await submitCorrection({ token: grantToken, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
    expect(corrReceipt.name).toBe("Narasumber Eksternal Master");

    // S14–S16: Dokumen aktif, Browser Print, Snapshot Finalisasi, Immutability Master Data, Reopen v2 & Preservasi v1
    await setGatePolicy(fgd.id, sid, fgd.umumForm.id, { mode: "PAKSA_TUTUP", reason: "Tutup peserta" }, actor);

    const cat = await documentCatalog(fgd.id);
    expect(cat.items.map((i) => i.kind)).toEqual(["UMUM", "NARASUMBER"]);
    expect(cat.items.find((i) => i.kind === "UMUM")?.label).toBe("Daftar Hadir Peserta");
    expect(cat.items.find((i) => i.kind === "NARASUMBER")?.label).toBe("Daftar Hadir Narasumber");

    const dc = await documentCenter({ q: "Penyusunan Rekomendasi" });
    expect(dc.items[0]?.hasNarasumber).toBe(true);

    // Browser Print live untuk NARASUMBER
    const liveMeta = await loadPrintMeta({ activityId: fgd.id, source: "live", kind: "NARASUMBER", orientation: "portrait" }, actor);
    expect(liveMeta.kind).toBe("NARASUMBER");
    expect(liveMeta.totalRows).toBe(4);
    expect(liveMeta.totalSignatures).toBe(3);
    const liveSec = await loadPrintSections({ activityId: fgd.id, source: "live", kind: "NARASUMBER", orientation: "portrait" });
    expect(liveSec.sections[0]!.identity.find((i) => i.label === "Nama Kegiatan")?.value).toBe("Narasumber FGD Penyusunan Rekomendasi FGD");
    expect(liveSec.sections[0]!.columns.some((c) => c.key === "waktu")).toBe(false);
    const liveSigs = await loadPrintSignatureBatch({ activityId: fgd.id, source: "live", kind: "NARASUMBER", recordIds: liveSec.signatureRecordIds });
    expect(liveSigs.items).toHaveLength(3);

    // Finalisasi berbasis snapshot
    const curBeforeFin = await getActivity(fgd.id);
    const fin1 = await finalizeActivitySnapshot(fgd.id, { version: curBeforeFin.version, reason: "Finalisasi FGD v1", confirm: "FINAL", requestKey: randomUUID() }, actor);
    expect(fin1.status).toBe("SUCCEEDED");
    expect(fin1.archiveVersionNo).toBe(1);

    // Kegiatan FINAL keluar dari Monitoring aktif & menolak absensi baru
    const mc = await monitoringCenter({});
    expect(mc.items.some((i) => i.id === fgd.id)).toBe(false);
    expect(await code(submitAttendance({ token: fgd.nsForm!.token, sessionId: sid, entryId: fgd.s1Id!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) }))).toBe("ACTIVITY_NOT_ACCEPTING");

    // Mutasi Master Data Pegawai tidak mengubah snapshot Arsip v1
    await updatePerson(
      pegInternal.id,
      1,
      { name: "Dr. Pegawai Berubah Nama", nip: "198501012010011005", positionTitle: "Jabatan Baru", workUnitId: unit.id, institution: null, rank: "IV/c", confirmPossibleDuplicate: true },
      actor,
    );
    const ov1 = await archiveOverview(fgd.id);
    expect(ov1.versions).toHaveLength(1);
    expect(ov1.versions[0]!.archiveMode).toBe("snapshot");
    expect(ov1.versions[0]!.summary?.speakers).toBe(4);
    expect(ov1.versions[0]!.snapshotDocuments.map((d) => d.kind)).toEqual(["UMUM", "NARASUMBER"]);

    const v1Id = ov1.versions[0]!.id;
    const archSec1 = await loadPrintSections({ activityId: fgd.id, source: "archive", versionId: v1Id, kind: "NARASUMBER", orientation: "landscape" });
    expect(archSec1.sections[0]!.rows.some((r) => r.cells.nama === "Dr. Pegawai Ganda FGD")).toBe(true);
    expect(archSec1.sections[0]!.rows.some((r) => r.cells.nama === "Dr. Pegawai Berubah Nama")).toBe(false);

    // Pusat Arsip bisa memfilter jenis=NARASUMBER
    const acNs = await archiveCenter({ kind: "NARASUMBER" });
    expect(acNs.total).toBe(1);
    expect(acNs.items[0]!.kind).toBe("NARASUMBER");

    // Reopen → tambah narasumber baru + TTD baru → Finalisasi ulang v2 → v1 tetap utuh!
    const actFinal = await getActivity(fgd.id);
    await reopenActivity(fgd.id, actFinal.version, "Tambah narasumber susulan", "BUKA", actor);
    await setGatePolicy(fgd.id, sid, fgd.nsForm!.id, { mode: "PAKSA_BUKA", reason: "Susulan" }, actor);
    await submitAttendance({ token: fgd.nsForm!.token, sessionId: sid, entryId: fgd.s1Id!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
    await setGatePolicy(fgd.id, sid, fgd.nsForm!.id, { mode: "PAKSA_TUTUP", reason: "Selesai susulan" }, actor);

    const actReopened = await getActivity(fgd.id);
    const fin2 = await finalizeActivitySnapshot(fgd.id, { version: actReopened.version, reason: "Finalisasi FGD v2", confirm: "FINAL", requestKey: randomUUID() }, actor);
    expect(fin2.archiveVersionNo).toBe(2);

    const ov2 = await archiveOverview(fgd.id);
    expect(ov2.versions.map((v) => v.versionNo)).toEqual([2, 1]);
    expect(ov2.versions[0]!.snapshotDocuments.find((d) => d.kind === "NARASUMBER")?.signatureCount).toBe(4);
    expect(ov2.versions[1]!.snapshotDocuments.find((d) => d.kind === "NARASUMBER")?.signatureCount).toBe(3);

    // S17: Duplikasi FGD menyalin form NARASUMBER & roster dengan token baru dan 0 catatan
    const dup = await duplicateActivity(fgd.id, { createKey: randomUUID(), name: "FGD Duplikasi Sintetis", shiftDays: 7 }, actor);
    const dupDetail = await getActivity(dup.id);
    expect(dupDetail.narasumber.enabled).toBe(true);
    expect(dupDetail.counts.speakers).toBe(4);
    const dupForms = await db().attendanceForm.findMany({ where: { activityId: dup.id }, select: { formType: true, token: true } });
    expect(dupForms.find((f) => f.formType === "NARASUMBER")?.token).not.toBe(fgd.nsForm!.token);
  });

  it("S18–S20: FGD HARIAN multi-hari, publikasi 0 narasumber (warning non-blocking), keamanan API (401/403/no-store), dan kompatibilitas PDF_ENGINE=local", async () => {
    // FGD HARIAN multi-hari dengan 0 narasumber saat publikasi
    const fgdHarian = await createBaseFgd({ name: "FGD Harian Dua Hari", mode: "HARIAN", start: wib(-3), end: wib(-2), publish: false });
    // Hapus 2 narasumber manual sebelum cek publikasi
    await db().rosterEntry.deleteMany({ where: { activityId: fgdHarian.id, formType: "NARASUMBER" } });
    const chk = await publishCheck(fgdHarian.id);
    expect(chk.errors).toEqual([]);
    expect(chk.warnings.map((w) => w.code)).toContain("SPEAKER_MISSING");
    await publishActivity(fgdHarian.id);

    // Tambah 1 narasumber setelah publikasi & absen di hari 1 saja
    const nsLate = await addManual(fgdHarian.id, "NARASUMBER", { kind: "EXTERNAL", name: "Narasumber Hari Pertama", nip: null, positionTitle: "Narasumber", workUnitId: null, institution: "Mitra FGD", rank: null }, actor);
    const day1 = fgdHarian.sessions[0]!.id;
    await setGatePolicy(fgdHarian.id, day1, fgdHarian.nsForm!.id, { mode: "PAKSA_BUKA", reason: "Uji hari 1" }, actor);
    await submitAttendance({ token: fgdHarian.nsForm!.token, sessionId: day1, entryId: nsLate.id, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
    await setGatePolicy(fgdHarian.id, day1, fgdHarian.nsForm!.id, { mode: "PAKSA_TUTUP", reason: "Tutup hari 1" }, actor);

    // Browser Print HARIAN menghasilkan 2 bagian (Hari 1 bertanda tangan, Hari 2 kosong)
    const secHarian = await loadPrintSections({ activityId: fgdHarian.id, source: "live", kind: "NARASUMBER", orientation: "portrait" });
    expect(secHarian.sections).toHaveLength(2);
    expect(secHarian.sections[0]!.rows[0]!.signatureRecordId).toBeDefined();
    expect(secHarian.sections[1]!.rows[0]!.signatureRecordId).toBeUndefined();

    // Keamanan HTTP: unauthenticated → 401, no-CSRF POST → 403, authenticated → 200 + Cache-Control: no-store
    const unauthPrint = await printGET(authedReq(`/api/admin/activities/${fgdHarian.id}/print?mode=meta&source=live&kind=NARASUMBER`, { auth: false }), { params: Promise.resolve({ id: fgdHarian.id }) });
    expect(unauthPrint.status).toBe(401);

    const noCsrfSig = await printPOST(
      authedReq(`/api/admin/activities/${fgdHarian.id}/print`, { method: "POST", csrfOverride: null, body: JSON.stringify({ source: "live", kind: "NARASUMBER", recordIds: secHarian.signatureRecordIds }) }),
      { params: Promise.resolve({ id: fgdHarian.id }) },
    );
    expect(noCsrfSig.status).toBe(403);

    const okPrint = await printGET(authedReq(`/api/admin/activities/${fgdHarian.id}/print?mode=meta&source=live&kind=NARASUMBER`), { params: Promise.resolve({ id: fgdHarian.id }) });
    expect(okPrint.status).toBe(200);
    expect(okPrint.headers.get("cache-control")).toContain("no-store");

    const okQr = await qrGET(authedReq(`/api/admin/activities/${fgdHarian.id}/qr?form=NARASUMBER&format=png`), { params: Promise.resolve({ id: fgdHarian.id }) });
    expect(okQr.status).toBe(200);
    expect(okQr.headers.get("content-type")).toBe("image/png");
    expect(okQr.headers.get("content-disposition")).toContain("QR-Daftar-Hadir-Narasumber.png");

    // Nama berkas PDF Narasumber aman
    expect(documentFileName("NARASUMBER", "FGD Harian Dua Hari", "2026-12-10", "portrait", fgdHarian.id)).toBe(
      "Daftar-Hadir-Narasumber_FGD-Harian-Dua-Hari_2026-12-10_A4-Portrait.pdf",
    );

    // Kompatibilitas mode PDF_ENGINE=local (legacy binary archive dengan document_archive_kind CHECK mencakup NARASUMBER)
    process.env.PDF_ENGINE = "local";
    const curH = await getActivity(fgdHarian.id);
    const job = await requestFinalization(fgdHarian.id, { version: curH.version, reason: "Uji arsip binary NARASUMBER", confirm: "FINAL", requestKey: randomUUID() }, actor);
    expect(job.status).toBe("QUEUED");
    const run = await runFinalizationOnce();
    expect(run?.outcome).toBe("SUCCEEDED");
    const binOv = await archiveOverview(fgdHarian.id);
    expect(binOv.versions[0]!.archiveMode).toBe("binary");
    expect(binOv.versions[0]!.documents.filter((d) => d.kind === "NARASUMBER")).toHaveLength(2);
  });
});
