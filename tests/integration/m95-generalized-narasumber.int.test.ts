/**
 * M9.5 — Integration tests untuk:
 * 1) WP-1: Nomenklatur Rapat Koordinasi → Rapat di DB, API, filter, dan preservasi label historis arsip
 * 2) WP-2: Matriks 5 kategori nonpelatihan (RAPAT_KOORDINASI, SOSIALISASI, FGD, PRODUKSI_KONTEN, LAINNYA):
 *    default aktif, nonaktif & re-enable, 1 QR/form, internal/eksternal, orang sama Peserta+Narasumber,
 *    gate independen, submit + TTD + duplicate prevention, multi-hari HARIAN QR tetap, Monitoring terpisah,
 *    PDF Portrait/Landscape, finalisasi snapshot + keluar Monitoring + reopen v2 + preservasi v1,
 *    proteksi bukti kehadiran (service & trigger DB), duplikasi kegiatan
 * 3) WP-3: Pelatihan 100% terlindungi (service + trigger DB), backward compatibility kegiatan nonpelatihan lama tanpa NARASUMBER
 *
 * Hanya menggunakan database uji `absen_test` dan data sintetis 100%.
 */
import { createHash, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  addFromMaster,
  addManual,
  changeCategory,
  createDraft,
  duplicateActivity,
  formQrPreview,
  getActivity,
  listActivities,
  publish,
  publishCheck,
  reopenActivity,
  setGatePolicy,
  setNarasumberEnabled,
  setNonTrainingSchedule,
  setOptions,
  updateInfo,
} from "@/modules/activities";
import { archiveCenter, archiveOverview, canonicalJson, finalizeActivitySnapshot, parseSnapshotManifest, type ArchiveManifestV2 } from "@/modules/archive";
import { createGrant, publicIdentity, publicNames, publicState, submitAttendance, submitCorrection, voidAttendanceRecord } from "@/modules/attendance";
import { documentCatalog, loadPrintMeta, loadPrintSections } from "@/modules/documents";
import { createPerson, createWorkUnit } from "@/modules/master-data";
import { activityMonitoring, monitoringCenter } from "@/modules/monitoring";
import { db, type Prisma } from "@/shared/db";
import { AppError } from "@/shared/errors";
import { actor, buildTraining, ensureOrganizer, signatureDataUrl, wipeAll } from "../support/attendance-fixtures";

const NON_TRAINING_MATRIX = [
  { code: "RAPAT_KOORDINASI", name: "Sinkronisasi Program Kerja 2027", expectedCatLabel: "Rapat", expectedDocPrefix: "Narasumber Rapat Sinkronisasi Program Kerja 2027", activityForm: null },
  { code: "SOSIALISASI", name: "Peraturan Disiplin ASN", expectedCatLabel: "Sosialisasi", expectedDocPrefix: "Narasumber Sosialisasi Peraturan Disiplin ASN", activityForm: null },
  { code: "FGD", name: "Penguatan Standar Kompetensi", expectedCatLabel: "Focus Group Discussion (FGD)", expectedDocPrefix: "Narasumber FGD Penguatan Standar Kompetensi", activityForm: null },
  { code: "PRODUKSI_KONTEN", name: "Video Microlearning ASN", expectedCatLabel: "Produksi Konten Pembelajaran", expectedDocPrefix: "Narasumber Produksi Konten Pembelajaran Video Microlearning ASN", activityForm: null },
  { code: "LAINNYA", name: "Inovasi Layanan Publik", expectedCatLabel: "Kegiatan Lainnya · Lokakarya", expectedDocPrefix: "Narasumber Lokakarya Inovasi Layanan Publik", activityForm: "Lokakarya" },
] as const;

let seed = 9500;
let savedPdfEngine: string | undefined;

const wib = (deltaDays: number) => new Date(Date.now() + 7 * 3600_000 + deltaDays * 86_400_000).toISOString().slice(0, 10);

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "OK";
  } catch (err) {
    if (err instanceof AppError) return err.code;
    throw err;
  }
}

async function publishActivity(id: string) {
  const chk = await publishCheck(id);
  expect(chk.errors).toEqual([]);
  const v = (await getActivity(id)).version;
  await publish(id, v, chk.warnings.length ? chk.ackKey : null, actor);
}

beforeEach(async () => {
  savedPdfEngine = process.env.PDF_ENGINE;
  process.env.PDF_ENGINE = "browser-print";
  await wipeAll();
});

afterEach(() => {
  if (savedPdfEngine === undefined) delete process.env.PDF_ENGINE;
  else process.env.PDF_ENGINE = savedPdfEngine;
});

afterAll(async () => {
  await db().$disconnect();
});

describe("M9.5 — Generalisasi Narasumber & Nomenklatur Rapat", () => {
  it("WP-1: activity_category RAPAT_KOORDINASI bernama 'Rapat' di DB, tampil sebagai Rapat, dan filter kode lama RAPAT tetap bekerja", async () => {
    const catRow = await db().activityCategory.findUniqueOrThrow({ where: { code: "RAPAT_KOORDINASI" }, select: { code: true, name: true, kind: true, isActive: true } });
    expect(catRow).toEqual({ code: "RAPAT_KOORDINASI", name: "Rapat", kind: "NONPELATIHAN", isActive: true });

    const { id } = await createDraft({ createKey: randomUUID(), categoryCode: "RAPAT_KOORDINASI" }, actor);
    const detail = await getActivity(id);
    expect(detail.category.code).toBe("RAPAT_KOORDINASI");
    expect(detail.category.name).toBe("Rapat");
    expect(detail.category.label).toBe("Rapat");

    const listed = await listActivities({ category: "RAPAT_KOORDINASI" });
    expect(listed.items.find((i) => i.id === id)?.category).toBe("Rapat");
    const listedLegacy = await listActivities({ category: "RAPAT" });
    expect(listedLegacy.items.some((i) => i.id === id)).toBe(true);
  });

  it("WP-2: Matriks penuh seluruh 5 kategori nonpelatihan — default aktif, disable/re-enable, 1 QR/form, internal+eksternal, peran ganda, gate independen, multi-hari, monitoring, PDF, finalisasi v1→reopen→v2, proteksi bukti & duplikasi", async () => {
    const org = await ensureOrganizer();
    const unit = await createWorkUnit("Unit Pusat M95", actor);
    const pegInternal = await createPerson(
      "INTERNAL",
      { name: "Dr. Pegawai Ganda M95", nip: "198602022011011002", positionTitle: "Analis Kebijakan Madya", workUnitId: unit.id, institution: null, rank: "IV/a", confirmPossibleDuplicate: true },
      actor,
    );
    const pegEksternal = await createPerson(
      "EXTERNAL",
      { name: "Prof. Narasumber Luar M95", nip: null, positionTitle: "Pakar Eksternal", workUnitId: null, institution: "Institusi Riset Simulasi", rank: null, confirmPossibleDuplicate: true },
      actor,
    );

    for (const item of NON_TRAINING_MATRIX) {
      // 1) Buat kegiatan baru → default NARASUMBER aktif
      const { id } = await createDraft({ createKey: randomUUID(), categoryCode: item.code }, actor);
      let d = await getActivity(id);
      expect(d.category.label === item.expectedCatLabel || item.code === "LAINNYA").toBe(true);
      expect(d.narasumber.supported).toBe(true);
      expect(d.narasumber.enabled).toBe(true);
      expect(d.forms.map((f) => f.type)).toEqual(["UMUM", "NARASUMBER"]);

      // Uji nonaktifkan → 1 form saja, lalu aktifkan kembali → token sama tetap utuh
      const nsBeforeDisable = await db().attendanceForm.findFirstOrThrow({ where: { activityId: id, formType: "NARASUMBER" } });
      await setNarasumberEnabled(id, d.version, false, actor);
      d = await getActivity(id);
      expect(d.narasumber.enabled).toBe(false);
      expect(d.forms.map((f) => f.type)).toEqual(["UMUM"]);

      await setNarasumberEnabled(id, d.version, true, actor);
      d = await getActivity(id);
      expect(d.narasumber.enabled).toBe(true);
      const nsAfterReenable = await db().attendanceForm.findFirstOrThrow({ where: { activityId: id, formType: "NARASUMBER" } });
      expect(nsAfterReenable.token).toBe(nsBeforeDisable.token);

      // Lengkapi identitas + multi-hari HARIAN (2 sesi, tetap 1 QR Peserta + 1 QR Narasumber)
      const day1 = wib(-2);
      const day2 = wib(-1);
      let v = (await updateInfo(id, d.version, { name: item.name, activityForm: item.activityForm, organizerId: org, startDate: day1, endDate: day2, location: "Ruang M95" }, null, actor)).version;
      v = (await setNonTrainingSchedule(id, v, { mode: "HARIAN", start: "09:00", end: "12:00" }, actor)).version;
      await setOptions(id, v, { allowOther: true }, actor);

      // Roster: orang yang sama di UMUM & NARASUMBER + eksternal tanpa NIP di NARASUMBER
      const pMan = await addManual(id, "UMUM", { kind: "EXTERNAL", name: `Peserta ${item.code}`, nip: null, positionTitle: "Staf", institution: "Unit Mitra", rank: null, confirmPossibleDuplicate: true }, actor);
      await addFromMaster(id, "UMUM", [pegInternal.id], actor);
      await addFromMaster(id, "NARASUMBER", [pegInternal.id, pegEksternal.id], actor);

      await publishActivity(id);
      d = await getActivity(id);
      expect(d.category.label).toBe(item.expectedCatLabel);

      // Tepat 1 QR Peserta & 1 QR Narasumber (meski multi-hari 2 sesi!)
      const forms = await db().attendanceForm.findMany({ where: { activityId: id }, select: { id: true, formType: true, token: true } });
      expect(forms).toHaveLength(2);
      const umumForm = forms.find((f) => f.formType === "UMUM")!;
      const nsForm = forms.find((f) => f.formType === "NARASUMBER")!;
      expect(umumForm.token).not.toBe(nsForm.token);
      expect((await formQrPreview(id, "UMUM")).url).toContain(umumForm.token);
      expect((await formQrPreview(id, "NARASUMBER")).url).toContain(nsForm.token);

      const sessions = await db().session.findMany({ where: { activityId: id, auxFormId: null }, orderBy: { startsAt: "asc" }, select: { id: true } });
      expect(sessions).toHaveLength(2);
      const [s1, s2] = [sessions[0]!.id, sessions[1]!.id];

      // Gate independen: buka NARASUMBER hari 1 saja, tutup UMUM hari 1
      await setGatePolicy(id, s1, nsForm.id, { mode: "PAKSA_BUKA", reason: "Uji gate narasumber" }, actor);
      await setGatePolicy(id, s1, umumForm.id, { mode: "PAKSA_TUTUP", reason: "Uji gate peserta" }, actor);

      const stNs = await publicState(nsForm.token);
      expect(stNs.status).toBe("TERBUKA");
      expect(stNs.form.title).toBe("DAFTAR HADIR NARASUMBER");
      expect(stNs.form.allowOther).toBe(false);
      const stUmumClosed = await publicState(umumForm.token);
      expect(stUmumClosed.status).toBe("DITUTUP");
      expect(stUmumClosed.form.title).toBe("DAFTAR HADIR PESERTA");

      // Autofill internal & eksternal + submit + duplicate prevention paralel
      const nsIntId = (await publicNames(nsForm.token, "Pegawai Ganda", null)).items[0]!.id;
      const nsExtId = (await publicNames(nsForm.token, "Narasumber Luar", null)).items[0]!.id;
      expect((await publicIdentity(nsForm.token, nsIntId)).entry.nip).toBe("198602022011011002");
      expect((await publicIdentity(nsForm.token, nsExtId)).entry.nip).toBeNull();

      const [dupA, dupB] = await Promise.all([
        code(submitAttendance({ token: nsForm.token, sessionId: s1, entryId: nsIntId, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) })),
        code(submitAttendance({ token: nsForm.token, sessionId: s1, entryId: nsIntId, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) })),
      ]);
      expect([dupA, dupB].sort()).toEqual(["ALREADY_SIGNED", "OK"]);

      // Proteksi bukti kehadiran: tidak boleh menonaktifkan NARASUMBER setelah ada catatan (service & trigger DB)
      const curAfterSign = await getActivity(id);
      expect(curAfterSign.narasumber.hasEvidence).toBe(true);
      expect(await code(setNarasumberEnabled(id, curAfterSign.version, false, actor))).toBe("IN_USE");
      await expect(db().attendanceForm.update({ where: { id: nsForm.id }, data: { enabled: false } })).rejects.toThrow();

      // Buka gate UMUM hari 1 → orang yang SAMA bisa absen sebagai Peserta tanpa bentrok unique constraint!
      await setGatePolicy(id, s1, umumForm.id, { mode: "PAKSA_BUKA", reason: "Buka peserta" }, actor);
      const pIntId = (await publicNames(umumForm.token, "Pegawai Ganda", null)).items[0]!.id;
      await submitAttendance({ token: umumForm.token, sessionId: s1, entryId: pIntId, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
      await submitAttendance({ token: umumForm.token, sessionId: s1, entryId: pMan.id, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });

      // Multi-hari QR tetap: buka NARASUMBER hari 2 memakai token QR yang SAMA
      await setGatePolicy(id, s2, nsForm.id, { mode: "PAKSA_BUKA", reason: "Buka hari 2" }, actor);
      await submitAttendance({ token: nsForm.token, sessionId: s2, entryId: nsExtId, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });

      // Monitoring terpisah Peserta vs Narasumber
      const monU = await activityMonitoring(id, { formType: "UMUM", sessionId: s1 });
      const monN = await activityMonitoring(id, { formType: "NARASUMBER", sessionId: s1 });
      expect(monU.formTypes).toEqual(["UMUM", "NARASUMBER"]);
      expect(monU.sessions[0]!.metrics.H).toBe(2);
      expect(monN.sessions[0]!.metrics.H).toBe(1);

      // Dokumen & Print Portrait/Landscape (Nama Kegiatan kategori benar, 2 bagian HARIAN)
      expect((await documentCatalog(id)).items.map((x) => x.kind)).toEqual(["UMUM", "NARASUMBER"]);
      for (const orient of ["portrait", "landscape"] as const) {
        const sec = await loadPrintSections({ activityId: id, source: "live", kind: "NARASUMBER", orientation: orient });
        expect(sec.sections).toHaveLength(2);
        expect(sec.sections[0]!.identity.find((x) => x.label === "Nama Kegiatan")?.value).toBe(item.expectedDocPrefix);
      }

      // Tutup semua gate → Finalisasi snapshot v1 → keluar Monitoring aktif
      for (const sid of [s1, s2]) {
        await setGatePolicy(id, sid, nsForm.id, { mode: "PAKSA_TUTUP", reason: "Tutup" }, actor);
        await setGatePolicy(id, sid, umumForm.id, { mode: "PAKSA_TUTUP", reason: "Tutup" }, actor);
      }
      const fin1 = await finalizeActivitySnapshot(id, { version: (await getActivity(id)).version, reason: `Finalisasi v1 ${item.code}`, confirm: "FINAL", requestKey: randomUUID() }, actor);
      expect(fin1.archiveVersionNo).toBe(1);
      const mcAfterFinal = await monitoringCenter({ q: item.name });
      expect(mcAfterFinal.items.some((x) => x.id === id)).toBe(false);

      // Reopen → tambah 1 TTD Narasumber hari 1 → Finalisasi ulang v2 → v1 tetap utuh!
      await reopenActivity(id, (await getActivity(id)).version, "Susulan narasumber", "BUKA", actor);
      await setGatePolicy(id, s1, nsForm.id, { mode: "PAKSA_BUKA", reason: "Susulan" }, actor);
      await submitAttendance({ token: nsForm.token, sessionId: s1, entryId: nsExtId, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
      await setGatePolicy(id, s1, nsForm.id, { mode: "PAKSA_TUTUP", reason: "Tutup susulan" }, actor);
      const fin2 = await finalizeActivitySnapshot(id, { version: (await getActivity(id)).version, reason: `Finalisasi v2 ${item.code}`, confirm: "FINAL", requestKey: randomUUID() }, actor);
      expect(fin2.archiveVersionNo).toBe(2);

      const ov = await archiveOverview(id);
      expect(ov.versions.map((x) => x.versionNo)).toEqual([2, 1]);
      expect(ov.versions[1]!.snapshotDocuments.find((x) => x.kind === "NARASUMBER")?.signatureCount).toBe(2);
      expect(ov.versions[0]!.snapshotDocuments.find((x) => x.kind === "NARASUMBER")?.signatureCount).toBe(3);

      // Cetak ulang arsip v1 tetap membawa Nama Kegiatan kategori & tidak kehilangan data
      const archMeta = await loadPrintMeta({ activityId: id, source: "archive", versionId: ov.versions[1]!.id, kind: "NARASUMBER", orientation: "portrait" }, actor);
      expect(archMeta.versionNo).toBe(1);
      const archSec = await loadPrintSections({ activityId: id, source: "archive", versionId: ov.versions[1]!.id, kind: "NARASUMBER", orientation: "landscape" });
      expect(archSec.sections[0]!.identity.find((x) => x.label === "Nama Kegiatan")?.value).toBe(item.expectedDocPrefix);

      // Duplikasi mempertahankan konfigurasi NARASUMBER + roster dengan token baru & 0 catatan
      const dup = await duplicateActivity(id, { createKey: randomUUID(), name: `Salinan ${item.name}`, shiftDays: 7 }, actor);
      const dupDetail = await getActivity(dup.id);
      expect(dupDetail.narasumber.enabled).toBe(true);
      expect(dupDetail.counts.speakers).toBe(2);
      expect(await db().attendanceRecord.count({ where: { activityId: dup.id } })).toBe(0);
      const dupNs = await db().attendanceForm.findFirstOrThrow({ where: { activityId: dup.id, formType: "NARASUMBER" } });
      expect(dupNs.token).not.toBe(nsForm.token);
    }

    // Pusat Arsip menemukan seluruh 5 kategori nonpelatihan × 2 versi = 10 entri arsip NARASUMBER
    const ac = await archiveCenter({ kind: "NARASUMBER" });
    expect(ac.total).toBe(10);
  }, 45_000);

  it("WP-2/WP-3: Menonaktifkan Narasumber pada kategori nonpelatihan menonaktifkan QR Narasumber & menyembunyikan dokumennya tanpa mempengaruhi Peserta", async () => {
    const org = await ensureOrganizer();
    const { id } = await createDraft({ createKey: randomUUID(), categoryCode: "SOSIALISASI" }, actor);
    const nsForm = await db().attendanceForm.findFirstOrThrow({ where: { activityId: id, formType: "NARASUMBER" } });
    let v = (await getActivity(id)).version;
    v = (await setNarasumberEnabled(id, v, false, actor)).version;
    v = (await updateInfo(id, v, { name: "Sosialisasi Tanpa Narasumber", organizerId: org, startDate: wib(-1), endDate: wib(-1) }, null, actor)).version;
    await setNonTrainingSchedule(id, v, { mode: "SEKALI", start: "09:00", end: "11:00" }, actor);
    await addManual(id, "UMUM", { kind: "EXTERNAL", name: "Peserta Tunggal", nip: null, positionTitle: "Staf", institution: "Unit", rank: null }, actor);
    await publishActivity(id);

    const d = await getActivity(id);
    expect(d.forms.map((f) => f.type)).toEqual(["UMUM"]);
    expect(await code(formQrPreview(id, "NARASUMBER"))).toBe("NOT_FOUND");
    expect(await code(publicState(nsForm.token))).toBe("FORM_NOT_FOUND");
    const umumForm = await db().attendanceForm.findFirstOrThrow({ where: { activityId: id, formType: "UMUM" } });
    expect((await publicState(umumForm.token)).form.title).toBe("DAFTAR HADIR");
    expect((await documentCatalog(id)).items.map((x) => x.kind)).toEqual(["UMUM"]);

    // Duplikasi juga mempertahankan Narasumber nonaktif
    const dup = await duplicateActivity(id, { createKey: randomUUID(), name: "Salinan Sosialisasi Tanpa NS", shiftDays: 3 }, actor);
    expect((await getActivity(dup.id)).narasumber.enabled).toBe(false);
  });

  it("WP-3: Pelatihan 100% terlindungi (service + DB trigger menolak NARASUMBER & menolak pindah kategori ke PELATIHAN bila ada NARASUMBER)", async () => {
    // 1. Pelatihan existing berjalan normal tanpa NARASUMBER
    const pel = await buildTraining({
      start: wib(2),
      end: wib(2),
      participants: [{ key: "p1", name: "Peserta Pelatihan M95" }],
      teachers: [{ key: "g1", name: "Pengajar Pelatihan M95" }],
      sessions: [{ key: "s1", date: wib(2), start: "08:00", end: "10:00", title: "Mapel M95", teachers: ["g1"] }],
      forceOpen: true,
    });
    const pelDetail = await getActivity(pel.id);
    expect(pelDetail.narasumber.supported).toBe(false);
    expect(pelDetail.narasumber.enabled).toBe(false);
    expect(pelDetail.forms.map((f) => f.type)).toEqual(["PESERTA", "PENGAJAR"]);
    expect(await code(setNarasumberEnabled(pel.id, pelDetail.version, true, actor))).toBe("VALIDATION_FAILED");
    await expect(db().attendanceForm.create({ data: { activityId: pel.id, formType: "NARASUMBER", token: randomUUID() } })).rejects.toThrow();

    // 2. DB trigger activity_narasumber_category_lock: menolak UPDATE langsung mengubah kegiatan dengan NARASUMBER menjadi PELATIHAN,
    //    tetapi mengizinkan perubahan kategori antar-NONPELATIHAN!
    const { id: rapatId } = await createDraft({ createKey: randomUUID(), categoryCode: "RAPAT_KOORDINASI" }, actor);
    const pelCat = await db().activityCategory.findUniqueOrThrow({ where: { code: "PELATIHAN" }, select: { id: true } });
    const sosCat = await db().activityCategory.findUniqueOrThrow({ where: { code: "SOSIALISASI" }, select: { id: true } });

    // Antar nonpelatihan lewat DB & service → diizinkan, token & roster NARASUMBER tetap utuh
    await addManual(rapatId, "NARASUMBER", { kind: "EXTERNAL", name: "Narasumber Lintas Kategori", nip: null, positionTitle: "Pakar", institution: "Lembaga", rank: null }, actor);
    const nsBefore = await db().attendanceForm.findFirstOrThrow({ where: { activityId: rapatId, formType: "NARASUMBER" } });
    await changeCategory(rapatId, (await getActivity(rapatId)).version, "SOSIALISASI", false, actor);
    const afterSos = await getActivity(rapatId);
    expect(afterSos.category.code).toBe("SOSIALISASI");
    expect(afterSos.counts.speakers).toBe(1);
    expect((await db().attendanceForm.findFirstOrThrow({ where: { activityId: rapatId, formType: "NARASUMBER" } })).token).toBe(nsBefore.token);

    // Paksa UPDATE langsung ke PELATIHAN di DB → ditolak oleh trigger activity_narasumber_category_lock!
    await expect(db().activity.update({ where: { id: rapatId }, data: { categoryId: pelCat.id, kind: "PELATIHAN" } })).rejects.toThrow();
    // Paksa UPDATE hanya categoryId ke PELATIHAN tanpa ubah kind → juga ditolak!
    await expect(db().activity.update({ where: { id: rapatId }, data: { categoryId: pelCat.id } })).rejects.toThrow();
    // Verifikasi update langsung ke sesama nonpelatihan tetap lolos trigger
    await expect(db().activity.update({ where: { id: rapatId }, data: { categoryId: sosCat.id } })).resolves.toBeTruthy();
  });

  it("WP-3 Backward compatibility: kegiatan nonpelatihan lama tanpa baris NARASUMBER tidak berubah otomatis, dapat opt-in manual, dan arsip historis 'Rapat Koordinasi' tetap utuh", async () => {
    const org = await ensureOrganizer();
    const { id } = await createDraft({ createKey: randomUUID(), categoryCode: "RAPAT_KOORDINASI" }, actor);
    // Simulasi kegiatan nonpelatihan lama (pra-M9.5) yang hanya punya form UMUM (tanpa baris NARASUMBER)
    await db().attendanceForm.deleteMany({ where: { activityId: id, formType: "NARASUMBER" } });
    let v = (await getActivity(id)).version;
    v = (await updateInfo(id, v, { name: "Rapat Lama Pra-M95", organizerId: org, startDate: wib(-3), endDate: wib(-3) }, null, actor)).version;
    await setNonTrainingSchedule(id, v, { mode: "SEKALI", start: "09:00", end: "11:00" }, actor);
    await addManual(id, "UMUM", { kind: "EXTERNAL", name: "Peserta Lama", nip: null, positionTitle: "Staf", institution: "Unit", rank: null }, actor);
    await publishActivity(id);

    // Tidak otomatis mengaktifkan NARASUMBER
    const legacyDetail = await getActivity(id);
    expect(legacyDetail.category.label).toBe("Rapat");
    expect(legacyDetail.narasumber.supported).toBe(true);
    expect(legacyDetail.narasumber.enabled).toBe(false);
    expect(legacyDetail.narasumber.formId).toBeNull();
    expect(legacyDetail.forms.map((f) => f.type)).toEqual(["UMUM"]);

    // Admin dapat opt-in mengaktifkan NARASUMBER secara eksplisit pada kegiatan existing non-FINAL
    await setNarasumberEnabled(id, legacyDetail.version, true, actor);
    const optedIn = await getActivity(id);
    expect(optedIn.narasumber.enabled).toBe(true);
    expect(optedIn.forms.map((f) => f.type)).toEqual(["UMUM", "NARASUMBER"]);

    // Verifikasi arsip historis pra-M9.5 dengan categoryLabel "Rapat Koordinasi" tetap utuh & terbaca valid!
    const jobId = randomUUID();
    const verId = randomUUID();
    const now = new Date();
    const oldManifest: ArchiveManifestV2 = {
      schema: 2,
      archiveMode: "snapshot",
      activityId: id,
      versionNo: 1,
      jobId,
      snapshotAt: now.toISOString(),
      sourceFingerprint: "legacy-fp",
      finalizedBySession: null,
      reason: "Finalisasi pra-M9.5",
      records: { active: 0, voided: 0, voidedRecordIds: [] },
      summary: { participants: 1, teachers: 0, sessions: 1, activeRecords: 0, voidedRecords: 0, forms: [] },
      engine: {
        mode: "browser-print",
        templateVersion: "m9.4-browser-print-v1",
        app: "absen-digital",
        node: process.version,
        font: "Arial",
        kopBandSha256: "a".repeat(64),
        kopSourceSha256: "b".repeat(64),
      },
      documents: [{ kind: "UMUM", orientations: ["portrait", "landscape"], sectionCount: 1, rowCount: 1, signatureCount: 0 }],
      snapshot: {
        activity: {
          id,
          name: "Rapat Lama Pra-M95",
          kind: "NONPELATIHAN",
          categoryCode: "RAPAT_KOORDINASI",
          categoryLabel: "Rapat Koordinasi",
          activityForm: null,
          organizer: "Pusbangkom",
          location: null,
          startDate: wib(-3),
          endDate: wib(-3),
          mode: "SEKALI",
          allowOther: false,
        },
        kinds: ["UMUM"],
        byKind: {
          UMUM: {
            sessions: [{ id: "s-old", date: wib(-3), endDate: wib(-3), start: "09:00", end: "11:00", title: null, status: "ACTIVE" }],
            entries: [{ id: "e-old", origin: "MANUAL", status: "ACTIVE", identity: { name: "Peserta Lama", nip: null, position: "Staf", unit: "Unit" }, adminOrder: 1, nameOrder: 1 }],
            assignments: [],
            recordIds: [],
            recordSigDigestsSha256: createHash("sha256").update("").digest("hex"),
          },
        },
      },
    };
    const manifestSha = createHash("sha256").update(canonicalJson(oldManifest)).digest("hex");
    await db().finalizationJob.create({
      data: {
        id: jobId,
        activityId: id,
        requestKey: randomUUID(),
        reason: "Finalisasi pra-M9.5",
        status: "SUCCEEDED",
        sourceFingerprint: "legacy-fp",
        docsTotal: 2,
        docsDone: 2,
        finishedAt: now,
      },
    });
    await db().documentArchiveVersion.create({
      data: {
        id: verId,
        activityId: id,
        versionNo: 1,
        jobId,
        finalizedAt: now,
        reason: "Finalisasi pra-M9.5",
        snapshotAt: now,
        sourceFingerprint: "legacy-fp",
        docCount: 2,
        manifest: oldManifest as unknown as Prisma.InputJsonValue,
        manifestSha256: manifestSha,
      },
    });
    const stored = await db().documentArchiveVersion.findUniqueOrThrow({ where: { id: verId } });
    const parsed = parseSnapshotManifest(stored.manifest, stored.manifestSha256);
    // Label historis "Rapat Koordinasi" TIDAK diubah meskipun UI operasional sekarang "Rapat"!
    expect(parsed.snapshot.activity.categoryLabel).toBe("Rapat Koordinasi");
    const reprint = await loadPrintSections({ activityId: id, source: "archive", versionId: verId, kind: "UMUM", orientation: "portrait" });
    expect(reprint.sections).toHaveLength(1);
    expect(reprint.sections[0]!.rows[0]!.cells.nama).toBe("Peserta Lama");
  });

  it("WP-2/WP-3: Koreksi & void Narasumber, proteksi bukti VOIDED saat nonaktifkan Narasumber, serta keselarasan kategori legacy RAPAT dengan trigger DB", async () => {
    const org = await ensureOrganizer();
    const { id } = await createDraft({ createKey: randomUUID(), categoryCode: "RAPAT_KOORDINASI" }, actor);
    let v = (await getActivity(id)).version;
    v = (await updateInfo(id, v, { name: "Rapat Uji Void & Koreksi M95", organizerId: org, startDate: wib(-1), endDate: wib(-1) }, null, actor)).version;
    await setNonTrainingSchedule(id, v, { mode: "SEKALI", start: "09:00", end: "11:00" }, actor);
    await addManual(id, "UMUM", { kind: "EXTERNAL", name: "Peserta Void Test", nip: null, positionTitle: "Staf", institution: "Unit", rank: null }, actor);
    const nsEntry = await addManual(id, "NARASUMBER", { kind: "EXTERNAL", name: "Narasumber Void Test", nip: null, positionTitle: "Pakar", institution: "Instansi", rank: null }, actor);
    await publishActivity(id);

    const nsForm = await db().attendanceForm.findFirstOrThrow({ where: { activityId: id, formType: "NARASUMBER" } });
    const s1 = (await db().session.findFirstOrThrow({ where: { activityId: id, auxFormId: null }, select: { id: true } })).id;
    await setGatePolicy(id, s1, nsForm.id, { mode: "PAKSA_BUKA", reason: "Buka void test" }, actor);
    await submitAttendance({ token: nsForm.token, sessionId: s1, entryId: nsEntry.id, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });

    // Void satu-satunya catatan Narasumber → activeRecords = 0, tetapi bukti VOIDED tetap ada!
    const rec = await db().attendanceRecord.findFirstOrThrow({ where: { activityId: id, formId: nsForm.id, status: "ACTIVE" } });
    await voidAttendanceRecord(id, { recordId: rec.id, reasonCode: "SALAH_NAMA" }, actor);

    const afterVoid = await getActivity(id);
    expect(afterVoid.narasumber.activeRecords).toBe(0);
    expect(afterVoid.narasumber.hasEvidence).toBe(true);
    // Menonaktifkan Narasumber dengan bukti VOIDED tetap ditolak oleh service & trigger DB (tidak boleh menghilangkan bukti)
    expect(await code(setNarasumberEnabled(id, afterVoid.version, false, actor))).toBe("IN_USE");
    await expect(db().attendanceForm.update({ where: { id: nsForm.id }, data: { enabled: false } })).rejects.toThrow();

    // Tutup gate lalu gunakan grant koreksi isi ulang untuk Narasumber
    await setGatePolicy(id, s1, nsForm.id, { mode: "PAKSA_TUTUP", reason: "Tutup gate" }, actor);
    const { link } = await createGrant(id, { formType: "NARASUMBER", sessionId: s1, rosterEntryId: nsEntry.id, reason: "Koreksi TTD Narasumber Rapat", validHours: 6 }, actor);
    const grantToken = link.split("/").at(-1)!;
    const corr = await submitCorrection({ token: grantToken, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
    expect(corr.name).toBe("Narasumber Void Test");
    expect(await db().attendanceRecord.count({ where: { activityId: id, formId: nsForm.id, status: "ACTIVE" } })).toBe(1);
    expect(await db().attendanceRecord.count({ where: { activityId: id, formId: nsForm.id, status: "VOIDED" } })).toBe(1);

    // Keselarasan trigger DB dengan kategori legacy RAPAT (kind = NONPELATIHAN)
    const legacyRapatCat = await db().activityCategory.findUniqueOrThrow({ where: { code: "RAPAT" }, select: { id: true } });
    const pelCat = await db().activityCategory.findUniqueOrThrow({ where: { code: "PELATIHAN" }, select: { id: true } });
    const { id: legId } = await createDraft({ createKey: randomUUID(), categoryCode: "RAPAT_KOORDINASI" }, actor);
    await db().activity.update({ where: { id: legId }, data: { categoryId: legacyRapatCat.id } });
    const legDetail = await getActivity(legId);
    expect(legDetail.category.sourceCode).toBe("RAPAT");
    expect(legDetail.category.label).toBe("Rapat");
    expect(legDetail.narasumber.enabled).toBe(true);
    // Tidak boleh pindah ke PELATIHAN saat form NARASUMBER ada
    await expect(db().activity.update({ where: { id: legId }, data: { categoryId: pelCat.id, kind: "PELATIHAN" } })).rejects.toThrow();
  });
});
