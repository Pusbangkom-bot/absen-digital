/**
 * M9.4 — Uji integrasi Browser Print & Snapshot-Based Activity Archiving (WP-2 s.d. WP-8).
 * Database uji `absen_test`, 100% DATA SINTETIS.
 */
import { createHash, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as archiveDownloadGET } from "@/app/api/admin/activities/[id]/arsip/[archiveId]/route";
import { POST as documentsPOST } from "@/app/api/admin/activities/[id]/documents/route";
import { GET as finalisasiGET, POST as finalisasiPOST } from "@/app/api/admin/activities/[id]/finalisasi/route";
import { GET as printGET, POST as printPOST } from "@/app/api/admin/activities/[id]/print/route";
import {
  addFromMaster,
  createDraft,
  enableAuxForm,
  getActivity,
  refreshFromMaster,
  reopenActivity,
  saveKitConfig,
  setAuxWindow,
  setCheckinLocation,
  setGatePolicy,
  setNonTrainingSchedule,
  setOptions,
  updateInfo,
} from "@/modules/activities";
import type { CategoryCode } from "@/modules/activities/client";
import {
  archiveCenter,
  archiveOverview,
  canonicalJson,
  finalizeActivitySnapshot,
  requestFinalization,
  runFinalizationOnce,
} from "@/modules/archive";
import { publicState, submitAttendance, voidAttendanceRecord } from "@/modules/attendance";
import { csrfTokenFor, login, setAdminCredentials } from "@/modules/auth";
import { sessionCookieName } from "@/modules/auth/interface/server";
import { documentCenter, loadPrintMeta, loadPrintSections, loadPrintSignatureBatch } from "@/modules/documents";
import { createOrganizer, createPerson, createWorkUnit, updatePerson } from "@/modules/master-data";
import { activityMonitoring, dashboardOverview, monitoringCenter } from "@/modules/monitoring";
import { db } from "@/shared/db";
import { AppError } from "@/shared/errors";
import { actor, buildNonTraining, buildTraining, publishActivity, signatureDataUrl, wipeAll, type Built } from "../support/attendance-fixtures";

const USER = "admin_uji_m94";
const PASS = `m94-${randomUUID()}-Sintetis`;
const BASE = process.env.APP_BASE_URL ?? "http://localhost:3100";
const wib = (d: number) => new Date(Date.now() + 7 * 3600_000 + d * 86_400_000).toISOString().slice(0, 10);

let savedPdfEngine: string | undefined;
let authToken = "";
let csrf = "";
let seed = 9400;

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

async function pastTrainingWithAux(): Promise<Built & { masterPersonId: string; masterEntryId: string }> {
  const unit = await createWorkUnit("Unit Uji M94", actor);
  const person = await createPerson(
    "INTERNAL",
    {
      name: "Pegawai Historis M94",
      nip: "199001012099041001",
      positionTitle: "Analis Muda Awal",
      workUnitId: unit.id,
      institution: null,
      rank: "III/c",
      confirmPossibleDuplicate: true,
    },
    actor,
  );
  const b = await buildTraining({
    name: "Pelatihan M94 Snapshot Sintetis",
    start: wib(-2),
    end: wib(-1),
    participants: [
      { key: "p1", name: "Peserta M94 Satu" },
      { key: "p2", name: "Peserta M94 Dua" },
    ],
    teachers: [{ key: "g1", name: "Pengajar M94 Satu" }],
    sessions: [
      { key: "s1", date: wib(-2), start: "08:00", end: "10:00", title: "Mapel M94 Satu", teachers: ["g1"] },
      { key: "s2", date: wib(-1), start: "08:00", end: "10:00", title: "Mapel M94 Dua", teachers: ["g1"] },
    ],
    forceOpen: true,
  });
  await addFromMaster(b.id, "PESERTA", [person.id], actor);
  const masterEntry = await db().rosterEntry.findFirstOrThrow({ where: { activityId: b.id, personId: person.id, formType: "PESERTA" }, select: { id: true } });

  await enableAuxForm(b.id, "SEMINAR_KIT", actor);
  await enableAuxForm(b.id, "CHECKIN", actor);
  await saveKitConfig(b.id, null, [{ label: "Tas Pelatihan M94" }, { label: "Buku Panduan M94" }], actor);
  await setCheckinLocation(b.id, "Wisma M94 Sintetis", actor);
  const kw = await setAuxWindow(b.id, "SEMINAR_KIT", { startDate: wib(-2), startTime: "07:00", endDate: wib(-2), endTime: "09:00", reason: "Atur" }, actor);
  const cw = await setAuxWindow(b.id, "CHECKIN", { startDate: wib(-3), startTime: "14:00", endDate: wib(-2), endTime: "09:00", reason: "Atur" }, actor);
  const forms = await db().attendanceForm.findMany({ where: { activityId: b.id }, select: { id: true, formType: true, token: true } });
  const kit = forms.find((f) => f.formType === "SEMINAR_KIT")!;
  const chk = forms.find((f) => f.formType === "CHECKIN")!;
  await setGatePolicy(b.id, kw.sessionId, kit.id, { mode: "PAKSA_BUKA", reason: "Uji" }, actor);
  await setGatePolicy(b.id, cw.sessionId, chk.id, { mode: "PAKSA_BUKA", reason: "Uji" }, actor);
  const st = await publicState(kit.token);
  await submitAttendance({ token: kit.token, sessionId: kw.sessionId, entryId: b.entries.p1!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++), kit: { versionId: st.kit!.versionId, items: [st.kit!.items[0]!.id] } });
  await submitAttendance({ token: chk.token, sessionId: cw.sessionId, entryId: masterEntry.id, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
  for (const [s, f] of [[kw.sessionId, kit.id], [cw.sessionId, chk.id]] as const) await setGatePolicy(b.id, s, f, { mode: "IKUTI_JADWAL" }, actor);

  await submitAttendance({ token: b.tokens.PESERTA!, sessionId: b.sessions.s1!, entryId: b.entries.p1!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
  await submitAttendance({ token: b.tokens.PESERTA!, sessionId: b.sessions.s1!, entryId: masterEntry.id, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
  await submitAttendance({ token: b.tokens.PENGAJAR!, sessionId: b.sessions.s1!, entryId: b.entries.g1!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
  for (const s of ["s1", "s2"]) for (const f of ["PESERTA", "PENGAJAR"]) await setGatePolicy(b.id, b.sessions[s]!, b.formIds[f]!, { mode: "IKUTI_JADWAL" }, actor);

  return { ...b, masterPersonId: person.id, masterEntryId: masterEntry.id };
}

beforeEach(async () => {
  savedPdfEngine = process.env.PDF_ENGINE;
  process.env.PDF_ENGINE = "browser-print";
  await wipeAll();
  await db().adminSession.deleteMany({});
  await db().adminAccount.deleteMany({});
  await setAdminCredentials(USER, PASS);
  const res = await login({ username: USER, password: PASS }, { ip: "10.9.4.1", userAgent: "vitest-m94", requestId: "m94-int" });
  authToken = res.token;
  csrf = csrfTokenFor(authToken);
});

afterEach(() => {
  if (savedPdfEngine === undefined) delete process.env.PDF_ENGINE;
  else process.env.PDF_ENGINE = savedPdfEngine;
});

afterAll(async () => {
  await db().adminSession.deleteMany({});
  await db().adminAccount.deleteMany({});
  await wipeAll();
  await db().$disconnect();
});

describe("M9.4 — Browser Print untuk seluruh 9 jenis dokumen (aktif & arsip)", () => {
  it("mendukung seluruh 4 dokumen pelatihan (Peserta, Pengajar, Seminar Kit, Check-in) & 5 kategori nonpelatihan (Portrait + Landscape)", async () => {
    const tr = await pastTrainingWithAux();
    for (const kind of ["PESERTA", "PENGAJAR", "SEMINAR_KIT", "CHECKIN"] as const) {
      for (const orientation of ["portrait", "landscape"] as const) {
        const meta = await loadPrintMeta({ activityId: tr.id, source: "live", kind, orientation }, actor);
        expect(meta.kopDataUri.startsWith("data:image/png;base64,")).toBe(true);
        expect(meta.sections.length).toBeGreaterThan(0);
        const sec = await loadPrintSections({ activityId: tr.id, source: "live", kind, orientation });
        expect(sec.sections.length).toBe(meta.sections.length);
        if (kind === "PENGAJAR") {
          expect(sec.sections[0]!.columns.some((c) => c.header === "Waktu Mengajar")).toBe(true);
        }
        if (kind === "CHECKIN") {
          expect(sec.sections[0]!.identity.some((i) => i.label === "Lokasi" && i.value === "Wisma M94 Sintetis")).toBe(true);
        }
        if (kind === "SEMINAR_KIT") {
          expect(sec.sections[0]!.rows.some((r) => (r.kit?.length ?? 0) === 2)).toBe(true);
        }
        if (sec.signatureRecordIds.length > 0) {
          const sigs = await loadPrintSignatureBatch({ activityId: tr.id, source: "live", kind, recordIds: sec.signatureRecordIds });
          expect(sigs.items).toHaveLength(sec.signatureRecordIds.length);
          expect(sigs.items.every((i) => i.dataUri.startsWith("data:image/png;base64,"))).toBe(true);
        }
      }
    }
    // Peserta terdaftar yang belum hadir tetap tampil dengan signatureRecordId kosong (p2 belum hadir di s1).
    const pesertaSec = await loadPrintSections({ activityId: tr.id, source: "live", kind: "PESERTA", orientation: "portrait" });
    const rowP2 = pesertaSec.sections[0]!.rows.find((r) => r.cells.nama === "Peserta M94 Dua")!;
    expect(rowP2).toBeDefined();
    expect(rowP2.signatureRecordId).toBeUndefined();

    // 5 kategori nonpelatihan: Rapat Koordinasi, Sosialisasi, FGD, Produksi Konten Pembelajaran, Kegiatan Lainnya.
    await createOrganizer({ name: "Unit Penyelenggara M94" }, actor);
    const org = await db().organizerUnit.findFirstOrThrow({ where: { name: "Unit Penyelenggara M94" }, select: { id: true } });
    const categories: Array<{ code: CategoryCode; form?: string }> = [
      { code: "RAPAT_KOORDINASI" },
      { code: "SOSIALISASI" },
      { code: "FGD" },
      { code: "PRODUKSI_KONTEN" },
      { code: "LAINNYA", form: "Diskusi Teknis Sintetis" },
    ];
    for (const cat of categories) {
      const { id } = await createDraft({ createKey: randomUUID(), categoryCode: cat.code }, actor);
      let v = (await getActivity(id)).version;
      v = (await updateInfo(id, v, { name: `Kegiatan ${cat.code} Sintetis`, organizerId: org.id, startDate: wib(-1), endDate: wib(-1), location: "Ruang M94", ...(cat.form ? { activityForm: cat.form } : {}) }, null, actor)).version;
      await setOptions(id, v, { allowOther: true }, actor);
      v = (await getActivity(id)).version;
      v = (await setNonTrainingSchedule(id, v, { mode: "SEKALI", start: "08:00", end: "10:00" }, actor)).version;
      await publishActivity(id);
      const form = await db().attendanceForm.findFirstOrThrow({ where: { activityId: id, formType: "UMUM" } });
      const sess = await db().session.findFirstOrThrow({ where: { activityId: id, auxFormId: null } });
      await setGatePolicy(id, sess.id, form.id, { mode: "PAKSA_BUKA", reason: "Uji" }, actor);
      await submitAttendance({ token: form.token, sessionId: sess.id, entryId: null, other: { name: `Tamu ${cat.code}`, nip: null, positionTitle: "Narasumber", institution: "Lembaga Sintetis" }, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
      await setGatePolicy(id, sess.id, form.id, { mode: "IKUTI_JADWAL" }, actor);
      const meta = await loadPrintMeta({ activityId: id, source: "live", kind: "UMUM", orientation: "portrait" }, actor);
      expect(meta.totalRows).toBe(1);
      expect(meta.totalSignatures).toBe(1);
    }

    // Audit print tercatat tanpa PII.
    const auditPrints = await db().auditLog.findMany({ where: { action: "document.print_open" } });
    expect(auditPrints.length).toBeGreaterThanOrEqual(5);
    expect(JSON.stringify(auditPrints.map((a) => a.changes))).not.toMatch(/Pegawai Historis|199001012099041001/);
  });
});

describe("M9.4 — Finalisasi Snapshot, Lifecycle Monitoring, Immutability & Versi", () => {
  it("finalisasi atomik tanpa binary PDF; keluar dari Monitoring & Tab Dokumen; masuk Arsip; mutasi Master Data & Reopen tidak mengubah Versi 1", async () => {
    const tr = await pastTrainingWithAux();
    const ctx = { params: Promise.resolve({ id: tr.id }) };

    // Sebelum final: tampil di Monitoring aktif & Tab Dokumen.
    expect((await monitoringCenter({})).items.some((i) => i.id === tr.id)).toBe(true);
    expect((await documentCenter({})).items.some((i) => i.id === tr.id)).toBe(true);

    // Finalisasi via endpoint HTTP dalam mode browser-print.
    const finGet = await finalisasiGET(authedReq(`/api/admin/activities/${tr.id}/finalisasi`), ctx);
    expect(finGet.status).toBe(200);
    const finGetJson = (await finGet.json()) as { readiness: { version: number; eligible: boolean }; pdfEngine: string };
    expect(finGetJson.pdfEngine).toBe("browser-print");
    expect(finGetJson.readiness.eligible).toBe(true);

    const reqKey = randomUUID();
    const finPost = await finalisasiPOST(
      authedReq(`/api/admin/activities/${tr.id}/finalisasi`, {
        method: "POST",
        body: JSON.stringify({ action: "finalize", version: finGetJson.readiness.version, reason: "Kegiatan selesai dengan baik", confirm: "FINAL", requestKey: reqKey }),
      }),
      ctx,
    );
    expect(finPost.status).toBe(200);
    const job = (await finPost.json()) as { id: string; status: string; archiveVersionNo: number };
    expect(job.status).toBe("SUCCEEDED");
    expect(job.archiveVersionNo).toBe(1);

    // Idempotensi requestKey sama → job sama, tidak ada versi ganda.
    const finDup = await finalisasiPOST(
      authedReq(`/api/admin/activities/${tr.id}/finalisasi`, {
        method: "POST",
        body: JSON.stringify({ action: "finalize", version: finGetJson.readiness.version, reason: "Kegiatan selesai dengan baik", confirm: "FINAL", requestKey: reqKey }),
      }),
      ctx,
    );
    expect(finDup.status).toBe(200);
    expect(((await finDup.json()) as { id: string }).id).toBe(job.id);

    // TIDAK ada binary PDF / staging / metadata PDF palsu.
    expect(await db().finalizationStaging.count()).toBe(0);
    expect(await db().documentArchive.count()).toBe(0);
    expect(await db().documentArchiveBlob.count()).toBe(0);
    const verRow = await db().documentArchiveVersion.findFirstOrThrow({ where: { activityId: tr.id, versionNo: 1 } });
    expect(createHash("sha256").update(canonicalJson(verRow.manifest)).digest("hex")).toBe(verRow.manifestSha256);

    // WP-6: Kegiatan FINAL otomatis keluar dari Monitoring aktif, Dashboard aktif, dan Tab Dokumen; Smart Polling = 0.
    expect((await monitoringCenter({})).items.some((i) => i.id === tr.id)).toBe(false);
    const dash = await dashboardOverview();
    expect(dash.today.some((i) => i.id === tr.id)).toBe(false);
    expect(dash.finals).toBe(1);
    expect((await activityMonitoring(tr.id, {})).pollMs).toBe(0);
    expect((await documentCenter({})).items.some((i) => i.id === tr.id)).toBe(false);

    // Masuk Tab Arsip Final (archiveOverview & archiveCenter).
    const ov1 = await archiveOverview(tr.id);
    expect(ov1.versions).toHaveLength(1);
    expect(ov1.versions[0]!.archiveMode).toBe("snapshot");
    expect(ov1.versions[0]!.state).toBe("BERLAKU");
    expect(ov1.versions[0]!.snapshotDocuments).toHaveLength(4);
    expect((await archiveCenter({})).items.filter((i) => i.activityId === tr.id && i.archiveMode === "snapshot")).toHaveLength(4);

    // FINAL menolak submit absensi baru & mutasi ilegal.
    expect(await code(submitAttendance({ token: tr.tokens.PESERTA!, sessionId: tr.sessions.s2!, entryId: tr.entries.p2!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) }))).toBe("ACTIVITY_NOT_ACCEPTING");
    expect(await code(updateInfo(tr.id, (await getActivity(tr.id)).version, { name: "Coba Ubah Final" }, "Uji", actor))).toBe("VALIDATION_FAILED");

    // Mutasi Master Data Pegawai TIDAK mengubah hasil cetak arsip Versi 1.
    const personBefore = await db().person.findUniqueOrThrow({ where: { id: tr.masterPersonId } });
    await updatePerson(
      tr.masterPersonId,
      personBefore.version,
      { name: "Pegawai Berubah Di Master", nip: personBefore.nip, positionTitle: "Jabatan Baru Master", workUnitId: personBefore.workUnitId, institution: null, rank: personBefore.rankGrade },
      actor,
    );
    const v1SecBeforeReopen = await loadPrintSections({ activityId: tr.id, source: "archive", versionId: verRow.id, kind: "PESERTA", orientation: "portrait" });
    const v1MasterRow = v1SecBeforeReopen.sections[0]!.rows.find((r) => r.cells.nip === "199001012099041001")!;
    expect(v1MasterRow.cells.nama).toBe("Pegawai Historis M94");
    expect(v1MasterRow.cells.jabatan).toBe("Analis Muda Awal");
    const v1S1MasterRecId = v1MasterRow.signatureRecordId!;
    expect(v1S1MasterRecId).toBeDefined();

    // Buka Kembali (alasan wajib + BUKA) → masuk kembali ke Monitoring aktif & Tab Dokumen; seluruh gate ditutup.
    const reopenRes = await reopenActivity(tr.id, (await getActivity(tr.id)).version, "Koreksi identitas & kehadiran", "BUKA", actor);
    expect(reopenRes.closedGates).toBeGreaterThan(0);
    expect((await monitoringCenter({})).items.some((i) => i.id === tr.id)).toBe(true);
    expect((await documentCenter({})).items.some((i) => i.id === tr.id)).toBe(true);

    // Ubah nama kegiatan, refresh roster dari master baru, VOID catatan s1 milik pegawai master, lalu tambah catatan baru di s2.
    await updateInfo(tr.id, (await getActivity(tr.id)).version, { name: "Pelatihan M94 Versi Kedua" }, "Revisi nama", actor);
    const reEntry = await db().rosterEntry.findUniqueOrThrow({ where: { id: tr.masterEntryId } });
    await refreshFromMaster(tr.id, tr.masterEntryId, reEntry.version, "Sinkronkan jabatan terbaru", actor);
    await voidAttendanceRecord(tr.id, { recordId: v1S1MasterRecId, reasonCode: "SALAH_NAMA", reasonText: "Uji void pasca reopen" }, actor);
    await setGatePolicy(tr.id, tr.sessions.s2!, tr.formIds.PESERTA!, { mode: "PAKSA_BUKA", reason: "Susulan" }, actor);
    await submitAttendance({ token: tr.tokens.PESERTA!, sessionId: tr.sessions.s2!, entryId: tr.entries.p2!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
    await setGatePolicy(tr.id, tr.sessions.s2!, tr.formIds.PESERTA!, { mode: "PAKSA_TUTUP", reason: "Selesai susulan" }, actor);

    // Finalisasi ulang → membentuk Versi 2 (BERLAKU), Versi 1 menjadi DIGANTIKAN dan TETAP IMMUTABLE!
    const v2Job = await finalizeActivitySnapshot(tr.id, { version: (await getActivity(tr.id)).version, reason: "Finalisasi ulang setelah koreksi", confirm: "FINAL", requestKey: randomUUID() }, actor);
    expect(v2Job.status).toBe("SUCCEEDED");
    expect(v2Job.archiveVersionNo).toBe(2);

    const ov2 = await archiveOverview(tr.id);
    expect(ov2.versions.map((v) => [v.versionNo, v.state, v.archiveMode])).toEqual([
      [2, "BERLAKU", "snapshot"],
      [1, "DIGANTIKAN", "snapshot"],
    ]);

    // Cetak ulang Versi 1: TETAP memuat nama kegiatan lama, identitas pegawai lama, DAN tanda tangan catatan yang kemudian di-VOID!
    const v1Meta = await loadPrintMeta({ activityId: tr.id, source: "archive", versionId: verRow.id, kind: "PESERTA", orientation: "portrait" }, actor);
    expect(v1Meta.activity.name).toBe("Pelatihan M94 Snapshot Sintetis");
    const v1SecAfter = await loadPrintSections({ activityId: tr.id, source: "archive", versionId: verRow.id, kind: "PESERTA", orientation: "portrait" });
    const v1RowAgain = v1SecAfter.sections[0]!.rows.find((r) => r.cells.nip === "199001012099041001")!;
    expect(v1RowAgain.cells.nama).toBe("Pegawai Historis M94");
    expect(v1RowAgain.cells.jabatan).toBe("Analis Muda Awal");
    expect(v1RowAgain.signatureRecordId).toBe(v1S1MasterRecId);
    const v1Sigs = await loadPrintSignatureBatch({ activityId: tr.id, source: "archive", versionId: verRow.id, kind: "PESERTA", recordIds: [v1S1MasterRecId] });
    expect(v1Sigs.items).toHaveLength(1);
    expect(v1Sigs.items[0]!.dataUri.startsWith("data:image/png;base64,")).toBe(true);

    // Cetak ulang Versi 2: memuat nama kegiatan baru, identitas baru, catatan yang di-VOID sudah kosong, catatan baru di s2 hadir!
    const ver2Row = await db().documentArchiveVersion.findFirstOrThrow({ where: { activityId: tr.id, versionNo: 2 } });
    const v2Meta = await loadPrintMeta({ activityId: tr.id, source: "archive", versionId: ver2Row.id, kind: "PESERTA", orientation: "portrait" }, actor);
    expect(v2Meta.activity.name).toBe("Pelatihan M94 Versi Kedua");
    const v2Sec = await loadPrintSections({ activityId: tr.id, source: "archive", versionId: ver2Row.id, kind: "PESERTA", orientation: "portrait" });
    const v2RowMaster = v2Sec.sections[0]!.rows.find((r) => r.cells.nip === "199001012099041001")!;
    expect(v2RowMaster.cells.nama).toBe("Pegawai Berubah Di Master");
    expect(v2RowMaster.signatureRecordId).toBeUndefined(); // sudah di-VOID pada v2
    const v2S2P2 = v2Sec.sections[1]!.rows.find((r) => r.cells.nama === "Peserta M94 Dua")!;
    expect(v2S2P2.signatureRecordId).toBeDefined();

    // Immutable di DB.
    await expect(db().$executeRaw`DELETE FROM "document_archive_version" WHERE "id" = ${verRow.id}::uuid`).rejects.toThrow(/immutable/);
  });

  it("duplicate finalization serentak, kegagalan snapshot rollback atomik, dan concurrent submit vs finalization", async () => {
    const n = await buildNonTraining({ name: "Rapat Rollback M94", start: wib(-1), end: wib(-1), mode: "SEKALI", participants: [{ key: "u1", name: "Umum Satu" }], forceOpen: true });
    const sid = Object.values(n.sessions)[0]!;
    await submitAttendance({ token: n.tokens.UMUM!, sessionId: sid, entryId: n.entries.u1!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
    await setGatePolicy(n.id, sid, n.formIds.UMUM!, { mode: "IKUTI_JADWAL" }, actor);

    // 1. Kegagalan snapshot sebelum commit → rollback penuh (tidak FINAL, tidak ada arsip/job parsial).
    await expect(
      finalizeActivitySnapshot(
        n.id,
        { version: (await getActivity(n.id)).version, reason: "Uji rollback", confirm: "FINAL", requestKey: randomUUID() },
        actor,
        { beforeCommit: () => { throw new Error("Simulated snapshot storage failure"); } },
      ),
    ).rejects.toThrow(/Simulated snapshot storage failure/);
    expect((await getActivity(n.id)).status).toBe("DIPUBLIKASIKAN");
    expect(await db().documentArchiveVersion.count({ where: { activityId: n.id } })).toBe(0);
    expect(await db().finalizationJob.count({ where: { activityId: n.id } })).toBe(0);
    expect(await db().auditLog.count({ where: { activityId: n.id, action: "activity.finalize.failed" } })).toBe(1);

    // 2. Duplicate finalization serentak dengan 2 requestKey berbeda → tepat 1 berhasil, 1 ditolak.
    const v = (await getActivity(n.id)).version;
    const res = await Promise.allSettled([
      finalizeActivitySnapshot(n.id, { version: v, reason: "Ganda A", confirm: "FINAL", requestKey: randomUUID() }, actor),
      finalizeActivitySnapshot(n.id, { version: v, reason: "Ganda B", confirm: "FINAL", requestKey: randomUUID() }, actor),
    ]);
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(res.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect(await db().documentArchiveVersion.count({ where: { activityId: n.id } })).toBe(1);

    // 3. Concurrent submit vs finalization (kegiatan terpisah): terserialisasi penuh.
    const n2 = await buildNonTraining({ name: "Rapat Balapan M94", start: wib(-1), end: wib(-1), mode: "SEKALI", participants: [{ key: "u1", name: "Umum Balapan" }], forceOpen: false });
    const s2 = Object.values(n2.sessions)[0]!;
    const v2 = (await getActivity(n2.id)).version;
    const [subRes, finRes] = await Promise.allSettled([
      submitAttendance({ token: n2.tokens.UMUM!, sessionId: s2, entryId: n2.entries.u1!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) }),
      finalizeActivitySnapshot(n2.id, { version: v2, reason: "Finalisasi balapan", confirm: "FINAL", requestKey: randomUUID() }, actor),
    ]);
    expect(finRes.status).toBe("fulfilled");
    expect(subRes.status).toBe("rejected");
    expect((await getActivity(n2.id)).status).toBe("FINAL");
  });
});

describe("M9.4 — Keamanan Print API & Kompatibilitas Arsip Binary Legacy", () => {
  it("menolak akses tanpa autentikasi (401), CSRF tidak sah (403), IDOR lintas kegiatan, dan menyetel no-store", async () => {
    const a = await buildNonTraining({ name: "Kegiatan A M94", start: wib(-1), end: wib(-1), mode: "SEKALI", participants: [{ key: "u1", name: "Peserta A" }], forceOpen: true });
    const b = await buildNonTraining({ name: "Kegiatan B M94", start: wib(-1), end: wib(-1), mode: "SEKALI", participants: [{ key: "u1", name: "Peserta B" }], forceOpen: true });
    const sa = Object.values(a.sessions)[0]!;
    await submitAttendance({ token: a.tokens.UMUM!, sessionId: sa, entryId: a.entries.u1!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
    const recA = await db().attendanceRecord.findFirstOrThrow({ where: { activityId: a.id }, select: { id: true } });

    const ctxA = { params: Promise.resolve({ id: a.id }) };
    const ctxB = { params: Promise.resolve({ id: b.id }) };

    // Tanpa autentikasi → 401
    expect((await printGET(authedReq(`/api/admin/activities/${a.id}/print?mode=meta&source=live&kind=UMUM`, { auth: false }), ctxA)).status).toBe(401);
    expect((await printPOST(authedReq(`/api/admin/activities/${a.id}/print`, { method: "POST", auth: false, body: JSON.stringify({ source: "live", kind: "UMUM", recordIds: [recA.id] }) }), ctxA)).status).toBe(401);

    // CSRF tidak valid → 403
    expect((await printPOST(authedReq(`/api/admin/activities/${a.id}/print`, { method: "POST", csrfOverride: "salah", body: JSON.stringify({ source: "live", kind: "UMUM", recordIds: [recA.id] }) }), ctxA)).status).toBe(403);

    // Response sah wajib no-store & private
    const okMeta = await printGET(authedReq(`/api/admin/activities/${a.id}/print?mode=meta&source=live&kind=UMUM&orientation=portrait`), ctxA);
    expect(okMeta.status).toBe(200);
    expect(okMeta.headers.get("cache-control")).toBe("no-store, private");
    expect(okMeta.headers.get("referrer-policy")).toBe("no-referrer");

    // IDOR lintas kegiatan: meminta recordId milik A lewat URL B → ditolak!
    const idor = await printPOST(authedReq(`/api/admin/activities/${b.id}/print`, { method: "POST", body: JSON.stringify({ source: "live", kind: "UMUM", recordIds: [recA.id] }) }), ctxB);
    expect(idor.status).toBe(409);

    // POST /documents pada mode browser-print menolak render server-side tanpa Chromium.
    const docPost = await documentsPOST(authedReq(`/api/admin/activities/${a.id}/documents`, { method: "POST", body: JSON.stringify({ kind: "UMUM", orientation: "portrait" }) }), ctxA);
    expect(docPost.status).toBe(409);
  });

  it("arsip binary PDF legacy tetap dapat diunduh & diakses berdampingan saat PDF_ENGINE=browser-print", async () => {
    const n = await buildNonTraining({ name: "Rapat Legacy Binary M94", start: wib(-1), end: wib(-1), mode: "SEKALI", participants: [{ key: "u1", name: "Umum Legacy" }], forceOpen: true });
    const sid = Object.values(n.sessions)[0]!;
    await submitAttendance({ token: n.tokens.UMUM!, sessionId: sid, entryId: n.entries.u1!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
    await setGatePolicy(n.id, sid, n.formIds.UMUM!, { mode: "IKUTI_JADWAL" }, actor);

    // Buat arsip binary v1 dengan mesin server-side `local`.
    process.env.PDF_ENGINE = "local";
    await requestFinalization(n.id, { version: (await getActivity(n.id)).version, reason: "Arsip legacy v1", confirm: "FINAL", requestKey: randomUUID() }, actor);
    expect((await runFinalizationOnce("legacy-runner"))?.outcome).toBe("SUCCEEDED");

    // Beralih ke `browser-print`: arsip binary v1 TETAP dapat diunduh utuh!
    process.env.PDF_ENGINE = "browser-print";
    const ov1 = await archiveOverview(n.id);
    expect(ov1.versions[0]!.archiveMode).toBe("binary");
    const legacyArchiveId = ov1.versions[0]!.documents[0]!.id;
    const dlRes = await archiveDownloadGET(
      authedReq(`/api/admin/activities/${n.id}/arsip/${legacyArchiveId}`),
      { params: Promise.resolve({ id: n.id, archiveId: legacyArchiveId }) },
    );
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get("content-type")).toBe("application/pdf");

    // Reopen & finalisasi ulang dalam mode `browser-print` → v2 snapshot, v1 binary legacy tetap utuh berdampingan!
    await reopenActivity(n.id, (await getActivity(n.id)).version, "Migrasi ke snapshot v2", "BUKA", actor);
    await finalizeActivitySnapshot(n.id, { version: (await getActivity(n.id)).version, reason: "Snapshot v2", confirm: "FINAL", requestKey: randomUUID() }, actor);
    const ov2 = await archiveOverview(n.id);
    expect(ov2.versions.map((v) => [v.versionNo, v.archiveMode, v.state])).toEqual([
      [2, "snapshot", "BERLAKU"],
      [1, "binary", "DIGANTIKAN"],
    ]);
    // Binary v1 masih bisa diunduh bahkan setelah v2 snapshot dibuat!
    const dlAgain = await archiveDownloadGET(
      authedReq(`/api/admin/activities/${n.id}/arsip/${legacyArchiveId}`),
      { params: Promise.resolve({ id: n.id, archiveId: legacyArchiveId }) },
    );
    expect(dlAgain.status).toBe(200);

    // G2: visualParity pada cetak ulang arsip snapshot v2 menandai data & template/kop cocok.
    const v2Id = ov2.versions[0]!.id;
    const metaV2 = await loadPrintMeta({ activityId: n.id, source: "archive", versionId: v2Id, kind: "UMUM", orientation: "portrait" }, actor);
    expect(metaV2.visualParity?.dataIntegrityVerified).toBe(true);
    expect(metaV2.visualParity?.templateMatched).toBe(true);
    expect(metaV2.visualParity?.kopMatched).toBe(true);
    expect(metaV2.visualParity?.notices).toEqual([]);

    // G1: rollback aman ke PDF_ENGINE=unavailable pada kode M9.4 tetap membaca arsip snapshot & binary tanpa galat,
    // sementara aksi cetak gagal-tertutup HTTP 503.
    process.env.PDF_ENGINE = "unavailable";
    const ovUnavailable = await archiveOverview(n.id);
    expect(ovUnavailable.pdfEngine).toBe("unavailable");
    expect(ovUnavailable.versions.length).toBe(2);
    const acUnavailable = await archiveCenter({});
    expect(acUnavailable.items.some((i) => i.archiveMode === "snapshot" && i.versionId === v2Id)).toBe(true);
    const blockedPrint = await printGET(
      authedReq(`/api/admin/activities/${n.id}/print?mode=meta&source=archive&versionId=${v2Id}&kind=UMUM&orientation=portrait`),
      { params: Promise.resolve({ id: n.id }) },
    );
    expect(blockedPrint.status).toBe(503);
    process.env.PDF_ENGINE = "browser-print";
  });
});
