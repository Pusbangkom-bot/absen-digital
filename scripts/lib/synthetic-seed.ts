/**
 * Pengisian data SINTETIS (dipakai bersama UAT lokal `m8c-uat.ts` dan staging cloud `cloud/cloud-db.ts`).
 * Tidak pernah mereset, mengosongkan, atau menghapus data existing. Seluruh nama/NIP/TTD 100% fiktif.
 *
 * M9.3B.2-R1 (WP-B):
 * - Mode `resume: true` (`seed --lanjutkan`) memverifikasi identitas & kelengkapan penuh setiap fixture
 *   (jenis, kategori, bentuk, status, form aktif, sesi utama, jendela pendukung, roster, catatan hadir,
 *   konfigurasi Seminar Kit & lokasi Check-in) sebelum melanjutkan;
 * - Fixture lengkap dipertahankan tanpa perubahan; fixture tidak konsisten / setengah jadi / non-sintetis → FAIL CLOSED;
 * - Dilindungi PostgreSQL advisory lock untuk mencegah eksekusi seed serentak;
 * - 140 entri volume audit ditambahkan secara idempoten melalui `recordAuditMany` memakai penanda
 *   `requestId = "seed-volume-v1-001"..140` (tidak pernah bergantung pada total baris `audit_log` dan tidak menyentuh log lama);
 * - Akun administrator aktif yang sudah ada dipertahankan utuh tanpa rotasi sandi.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { addDays, dateOnly, dayDiff } from "../../src/modules/activities/domain/time";

export interface PopulateOptions {
  withFinalization: boolean;
  credentialFile: string | null;
  baseUrl: string;
  credentialNote: string;
  /** Mode recovery idempoten: verifikasi fixture existing & lengkapi hanya yang belum ada. Default false (wajib DB kosong). */
  resume?: boolean;
  /** Callback progres non-sensitif per tahap. */
  onProgress?: (message: string) => void;
  /** Hanya untuk uji failure-injection / konkurensi terisolasi. */
  onBeforeFixture?: (index: number, name: string) => Promise<void> | void;
  /** URL koneksi opsional untuk advisory lock (bawaan: `process.env.DATABASE_URL`). */
  lockConnectionString?: string;
  /** Biarkan koneksi Prisma tetap terbuka (dipakai oleh uji integrasi agar tidak memutus pool bersama). */
  keepDbOpen?: boolean;
}

export interface PopulateResult {
  createdFixtures: string[];
  skippedFixtures: string[];
  volumeAuditInserted: number;
  volumeAuditSkipped: number;
  adminCreated: boolean;
  adminPreserved: boolean;
}

export interface FixtureSpec {
  key: string;
  name: string;
  kind: "NONPELATIHAN" | "PELATIHAN";
  categoryCode: "RAPAT_KOORDINASI" | "PELATIHAN" | "SOSIALISASI" | "LAINNYA" | "FGD";
  activityForm?: string;
  finalizedWhenEnabled?: boolean;
  enabledForms: readonly string[];
  learningSessions: number;
  auxWindows: readonly string[];
  rosterCount: number;
  attendanceCount: number;
  kitLatestVersionNo?: number;
  kitLatestItemCount?: number;
  checkinLocation?: string;
}

/** Kunci advisory lock khusus proses seed sintetis (PostgreSQL session-level lock; lepas otomatis bila koneksi putus). */
export const SYNTHETIC_SEED_LOCK_KEY = 88930201;
export const VOLUME_AUDIT_PREFIX = "seed-volume-v1-";
export const VOLUME_AUDIT_TOTAL = 140;

export const SYNTHETIC_FIXTURES: readonly FixtureSpec[] = [
  {
    key: "rakor",
    name: "Rapat Koordinasi Penyetaraan Dokumen (Sintetis)",
    kind: "NONPELATIHAN",
    categoryCode: "RAPAT_KOORDINASI",
    enabledForms: ["UMUM"],
    learningSessions: 5,
    auxWindows: [],
    rosterCount: 16,
    attendanceCount: 5,
  },
  {
    key: "t2",
    name: "Pelatihan Penulisan Naskah Akademik (Sintetis)",
    kind: "PELATIHAN",
    categoryCode: "PELATIHAN",
    enabledForms: ["PENGAJAR", "PESERTA"],
    learningSessions: 2,
    auxWindows: [],
    rosterCount: 14,
    attendanceCount: 3,
  },
  {
    key: "t3",
    name: "Pelatihan Analisis Kebijakan (Sintetis)",
    kind: "PELATIHAN",
    categoryCode: "PELATIHAN",
    enabledForms: ["PENGAJAR", "PESERTA", "SEMINAR_KIT"],
    learningSessions: 1,
    auxWindows: ["SEMINAR_KIT"],
    rosterCount: 9,
    attendanceCount: 0,
    kitLatestVersionNo: 1,
    kitLatestItemCount: 3,
  },
  {
    key: "t4",
    name: "Pelatihan Kepemimpinan Pengawas (Sintetis)",
    kind: "PELATIHAN",
    categoryCode: "PELATIHAN",
    enabledForms: ["CHECKIN", "PENGAJAR", "PESERTA", "SEMINAR_KIT"],
    learningSessions: 2,
    auxWindows: ["CHECKIN", "SEMINAR_KIT"],
    rosterCount: 12,
    attendanceCount: 0,
    kitLatestVersionNo: 1,
    kitLatestItemCount: 2,
    checkinLocation: "Wisma Sintetis Blok A",
  },
  {
    key: "sos",
    name: "Sosialisasi Tata Naskah Dinas (Sintetis)",
    kind: "NONPELATIHAN",
    categoryCode: "SOSIALISASI",
    enabledForms: ["UMUM"],
    learningSessions: 1,
    auxWindows: [],
    rosterCount: 3,
    attendanceCount: 1,
  },
  {
    key: "lain",
    name: "Bimbingan Teknis Arsip Digital (Sintetis)",
    kind: "NONPELATIHAN",
    categoryCode: "LAINNYA",
    activityForm: "Bimbingan Teknis",
    enabledForms: ["UMUM"],
    learningSessions: 1,
    auxWindows: [],
    rosterCount: 4,
    attendanceCount: 0,
  },
  {
    key: "fin",
    name: "FGD Evaluasi Program (Sintetis)",
    kind: "NONPELATIHAN",
    categoryCode: "FGD",
    finalizedWhenEnabled: true,
    enabledForms: ["UMUM"],
    learningSessions: 1,
    auxWindows: [],
    rosterCount: 5,
    attendanceCount: 4,
  },
  {
    key: "kitCase",
    name: "Pelatihan Uji Jadwal Seminar Kit (Sintetis)",
    kind: "PELATIHAN",
    categoryCode: "PELATIHAN",
    enabledForms: ["CHECKIN", "PENGAJAR", "PESERTA", "SEMINAR_KIT"],
    learningSessions: 1,
    auxWindows: ["CHECKIN"],
    rosterCount: 7,
    attendanceCount: 0,
    kitLatestVersionNo: 3,
    kitLatestItemCount: 3,
    checkinLocation: "Wisma Sintetis Blok B",
  },
  {
    key: "mon1",
    name: "Pelatihan Monitoring 1 Sesi (Sintetis)",
    kind: "PELATIHAN",
    categoryCode: "PELATIHAN",
    enabledForms: ["PENGAJAR", "PESERTA"],
    learningSessions: 1,
    auxWindows: [],
    rosterCount: 18,
    attendanceCount: 11,
  },
  {
    key: "mon5",
    name: "Pelatihan Monitoring 5 Sesi (Sintetis)",
    kind: "PELATIHAN",
    categoryCode: "PELATIHAN",
    enabledForms: ["PENGAJAR", "PESERTA"],
    learningSessions: 5,
    auxWindows: [],
    rosterCount: 18,
    attendanceCount: 32,
  },
  {
    key: "mon30",
    name: "Pelatihan Monitoring 30 Sesi (Sintetis)",
    kind: "PELATIHAN",
    categoryCode: "PELATIHAN",
    enabledForms: ["PENGAJAR", "PESERTA"],
    learningSessions: 30,
    auxWindows: [],
    rosterCount: 18,
    attendanceCount: 171,
  },
] as const;

export class SeedRecoveryError extends Error {}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const KIT_CASE_FIXTURE_NAME = "Pelatihan Uji Jadwal Seminar Kit (Sintetis)";
export const KIT_CASE_CHECKIN_LOCATION = "Wisma Sintetis Blok B";
export const KIT_CASE_EXPECTED_KIT_VERSIONS: readonly (readonly string[])[] = [
  ["Tas pelatihan"],
  ["Tas pelatihan", "Modul cetak"],
  ["Tas pelatihan", "Modul cetak", "Alat tulis"],
] as const;

export type KitCaseRepairStep =
  | "enable_seminar_kit"
  | "kit_v1"
  | "kit_v2"
  | "kit_v3"
  | "enable_checkin"
  | "checkin_location"
  | "checkin_window";

export interface KitCaseFingerprintSnapshot {
  id: string;
  name: string;
  kind: string;
  categoryCode: string;
  status: string;
  deletedAt: Date | null;
  location: string | null;
  startDate: string | null;
  endDate: string | null;
  totalAttendanceCount: number;
  learningSessions: Array<{
    status: string;
    title: string | null;
    localDate: string | null;
    startTime: string;
    endTime: string;
    teacherNames: string[];
  }>;
  roster: Array<{
    status: string;
    formType: string;
    origin: string;
    personKind: string;
    snapName: string;
    snapNip: string | null;
    snapUnitName: string;
  }>;
  forms: Array<{
    formType: string;
    enabled: boolean;
    location: string | null;
    auxWindows: Array<{
      status: string;
      localDate: string | null;
      endLocalDate: string | null;
      startTime: string;
      endTime: string;
    }>;
    kitVersions: Array<{
      versionNo: number;
      items: Array<{ position: number; itemId: string; label: string }>;
    }>;
  }>;
}

export interface KitCaseFingerprintEvaluation {
  eligible: boolean;
  alreadyComplete: boolean;
  issues: string[];
  missingSteps: KitCaseRepairStep[];
  expectedCheckinWindow: { startDate: string; startTime: string; endDate: string; endTime: string } | null;
}

const EXPECTED_KIT_CASE_PARTICIPANTS = Array.from({ length: 6 }, (_, i) => `Peserta Sintetis ${String(i + 1).padStart(2, "0")}`);
const EXPECTED_KIT_CASE_TEACHERS = ["Pengajar Sintetis 01"];
const ALLOWED_KIT_CASE_FORM_TYPES = new Set(["PESERTA", "PENGAJAR", "SEMINAR_KIT", "CHECKIN"]);

/**
 * Verifikasi fingerprint eksak fixture kedelapan (`kitCase`) secara murni & fail-closed.
 * Tidak hanya mengandalkan ID atau nama: memverifikasi status, tanggal, sesi pembelajaran, guru, roster lengkap,
 * nol catatan kehadiran, form utama, serta memastikan status form pendukung saat ini adalah prefix sah dari
 * urutan pembuatan `populateSynthetic()` (belum mulai, berhenti di tengah langkah, atau sudah selesai penuh).
 */
export function evaluateKitCaseFingerprint(
  snapshot: KitCaseFingerprintSnapshot,
  expectedActivityId: string,
): KitCaseFingerprintEvaluation {
  const issues: string[] = [];

  if (snapshot.id !== expectedActivityId) {
    issues.push(`id kegiatan=${snapshot.id} tidak cocok dengan target --id-kegiatan=${expectedActivityId}`);
  }
  if (snapshot.name !== KIT_CASE_FIXTURE_NAME) {
    issues.push(`nama kegiatan="${snapshot.name}" (diharapkan "${KIT_CASE_FIXTURE_NAME}")`);
  }
  if (snapshot.deletedAt !== null) {
    issues.push("kegiatan sudah dihapus secara logis (deletedAt != null)");
  }
  if (snapshot.kind !== "PELATIHAN") {
    issues.push(`kind=${snapshot.kind} (diharapkan PELATIHAN)`);
  }
  if (snapshot.categoryCode !== "PELATIHAN") {
    issues.push(`category=${snapshot.categoryCode} (diharapkan PELATIHAN)`);
  }
  if (snapshot.status !== "DIPUBLIKASIKAN") {
    issues.push(`status=${snapshot.status} (diharapkan DIPUBLIKASIKAN)`);
  }
  if (snapshot.location !== "Ruang Sintetis") {
    issues.push(`location=${snapshot.location ?? "null"} (diharapkan "Ruang Sintetis")`);
  }
  if (!snapshot.startDate || !snapshot.endDate || dayDiff(snapshot.startDate, snapshot.endDate) !== 1) {
    issues.push(`rentang tanggal=${snapshot.startDate ?? "null"}..${snapshot.endDate ?? "null"} (diharapkan 2 hari berturut-turut)`);
  }
  if (snapshot.totalAttendanceCount !== 0) {
    issues.push(`attendance=${snapshot.totalAttendanceCount} (diharapkan 0 catatan kehadiran aktif maupun dibatalkan)`);
  }

  // Sesi pembelajaran: tepat 1 sesi aktif "Materi Pembuka" 08:00–12:00 pada startDate, 0 sesi batal, 1 pengajar
  const activeLearning = snapshot.learningSessions.filter((s) => s.status === "ACTIVE");
  const nonActiveLearning = snapshot.learningSessions.filter((s) => s.status !== "ACTIVE");
  if (nonActiveLearning.length > 0 || activeLearning.length !== 1) {
    issues.push(`sesi pembelajaran aktif=${activeLearning.length}, non-aktif=${nonActiveLearning.length} (diharapkan 1 aktif, 0 non-aktif)`);
  } else {
    const s = activeLearning[0]!;
    if (s.title !== "Materi Pembuka") issues.push(`judul sesi="${s.title ?? "null"}" (diharapkan "Materi Pembuka")`);
    if (s.startTime !== "08:00" || s.endTime !== "12:00") issues.push(`jam sesi=${s.startTime}-${s.endTime} (diharapkan 08:00-12:00)`);
    if (snapshot.startDate && s.localDate !== snapshot.startDate) {
      issues.push(`tanggal sesi=${s.localDate ?? "null"} (diharapkan ${snapshot.startDate})`);
    }
    if (JSON.stringify(sorted(s.teacherNames)) !== JSON.stringify(EXPECTED_KIT_CASE_TEACHERS)) {
      issues.push(`pengajar sesi=${s.teacherNames.join(",") || "kosong"} (diharapkan ${EXPECTED_KIT_CASE_TEACHERS.join(",")})`);
    }
  }

  // Roster: 0 non-aktif, tepat 6 PESERTA + 1 PENGAJAR sintetis eksak
  const nonActiveRoster = snapshot.roster.filter((r) => r.status !== "ACTIVE");
  const activeRoster = snapshot.roster.filter((r) => r.status === "ACTIVE");
  if (nonActiveRoster.length > 0 || activeRoster.length !== 7) {
    issues.push(`roster aktif=${activeRoster.length}, non-aktif=${nonActiveRoster.length} (diharapkan 7 aktif, 0 non-aktif)`);
  } else {
    const peserta = activeRoster.filter((r) => r.formType === "PESERTA");
    const pengajar = activeRoster.filter((r) => r.formType === "PENGAJAR");
    const otherRole = activeRoster.filter((r) => r.formType !== "PESERTA" && r.formType !== "PENGAJAR");
    if (otherRole.length > 0 || peserta.length !== 6 || pengajar.length !== 1) {
      issues.push(`komposisi roster PESERTA=${peserta.length}, PENGAJAR=${pengajar.length}, lainnya=${otherRole.length} (diharapkan 6 PESERTA, 1 PENGAJAR)`);
    }
    if (JSON.stringify(sorted(peserta.map((r) => r.snapName))) !== JSON.stringify(EXPECTED_KIT_CASE_PARTICIPANTS)) {
      issues.push("nama peserta roster tidak sesuai fingerprint sintetis Peserta Sintetis 01..06");
    }
    if (JSON.stringify(sorted(pengajar.map((r) => r.snapName))) !== JSON.stringify(EXPECTED_KIT_CASE_TEACHERS)) {
      issues.push("nama pengajar roster tidak sesuai fingerprint sintetis Pengajar Sintetis 01");
    }
    const invalidMeta = activeRoster.filter((r) => r.origin !== "MANUAL" || r.personKind !== "EXTERNAL" || r.snapNip !== null || r.snapUnitName !== "Instansi Fiktif");
    if (invalidMeta.length > 0) {
      issues.push(`terdapat ${invalidMeta.length} entri roster dengan metadata non-sintetis (origin/kind/nip/instansi tidak cocok)`);
    }
  }

  // Form utama & pendukung
  const unexpectedForms = snapshot.forms.filter((f) => !ALLOWED_KIT_CASE_FORM_TYPES.has(f.formType));
  if (unexpectedForms.length > 0) {
    issues.push(`form tidak dikenal: ${unexpectedForms.map((f) => f.formType).join(",")}`);
  }
  const pesertaForm = snapshot.forms.find((f) => f.formType === "PESERTA");
  const pengajarForm = snapshot.forms.find((f) => f.formType === "PENGAJAR");
  if (!pesertaForm?.enabled || !pengajarForm?.enabled) {
    issues.push("form utama PESERTA dan/atau PENGAJAR tidak aktif");
  }

  const expectedCheckinWindow = snapshot.startDate
    ? { startDate: addDays(snapshot.startDate, -1), startTime: "14:00", endDate: snapshot.startDate, endTime: "10:00" }
    : null;

  const missingSteps: KitCaseRepairStep[] = [];

  // Periksa SEMINAR_KIT & versi kit (harus kosong atau prefix eksak v1..v3)
  const kitForm = snapshot.forms.find((f) => f.formType === "SEMINAR_KIT");
  if (!kitForm) {
    missingSteps.push("enable_seminar_kit", "kit_v1", "kit_v2", "kit_v3");
  } else {
    if (!kitForm.enabled) {
      issues.push("form SEMINAR_KIT ada tetapi berstatus nonaktif (tidak sesuai pola partial seed)");
    }
    if (kitForm.auxWindows.length > 0) {
      issues.push(`form SEMINAR_KIT memiliki ${kitForm.auxWindows.length} jendela jadwal (seharusnya kosong pada fixture ini)`);
    }
    const versions = [...kitForm.kitVersions].sort((a, b) => a.versionNo - b.versionNo);
    if (versions.length > KIT_CASE_EXPECTED_KIT_VERSIONS.length) {
      issues.push(`jumlah versi Seminar Kit=${versions.length} melebihi 3`);
    } else {
      let prevItemIds: string[] = [];
      for (let i = 0; i < versions.length; i++) {
        const v = versions[i]!;
        const expectedNo = i + 1;
        const expectedLabels = KIT_CASE_EXPECTED_KIT_VERSIONS[i]!;
        if (v.versionNo !== expectedNo) {
          issues.push(`urutan versionNo Seminar Kit tidak konsisten (ditemukan v${v.versionNo}, diharapkan v${expectedNo})`);
          break;
        }
        const sortedItems = [...v.items].sort((a, b) => a.position - b.position);
        const actualLabels = sortedItems.map((it) => it.label);
        if (JSON.stringify(actualLabels) !== JSON.stringify(expectedLabels)) {
          issues.push(`isi Seminar Kit v${expectedNo}=[${actualLabels.join(", ")}] tidak sesuai [${expectedLabels.join(", ")}]`);
          break;
        }
        // Pastikan itemId stabil dipertahankan dari versi sebelumnya
        for (let p = 0; p < prevItemIds.length; p++) {
          if (sortedItems[p]?.itemId !== prevItemIds[p]) {
            issues.push(`itemId Seminar Kit v${expectedNo} posisi ${p + 1} tidak konsisten dengan versi sebelumnya`);
            break;
          }
        }
        prevItemIds = sortedItems.map((it) => it.itemId);
      }
      if (versions.length < 1) missingSteps.push("kit_v1");
      if (versions.length < 2) missingSteps.push("kit_v2");
      if (versions.length < 3) missingSteps.push("kit_v3");
    }
  }

  // Periksa CHECKIN, lokasi, dan jendela jadwal
  const checkinForm = snapshot.forms.find((f) => f.formType === "CHECKIN");
  if (!checkinForm) {
    missingSteps.push("enable_checkin", "checkin_location", "checkin_window");
  } else {
    if (!checkinForm.enabled) {
      issues.push("form CHECKIN ada tetapi berstatus nonaktif (tidak sesuai pola partial seed)");
    }
    if (checkinForm.location === null) {
      missingSteps.push("checkin_location");
    } else if (checkinForm.location !== KIT_CASE_CHECKIN_LOCATION) {
      issues.push(`checkinLocation="${checkinForm.location}" (diharapkan null atau "${KIT_CASE_CHECKIN_LOCATION}")`);
    }
    if (checkinForm.auxWindows.length === 0) {
      missingSteps.push("checkin_window");
    } else if (checkinForm.auxWindows.length > 1) {
      issues.push(`jendela CHECKIN berjumlah ${checkinForm.auxWindows.length} (diharapkan 0 atau 1)`);
    } else {
      const w = checkinForm.auxWindows[0]!;
      const matchesWindow =
        w.status === "ACTIVE" &&
        expectedCheckinWindow !== null &&
        w.localDate === expectedCheckinWindow.startDate &&
        w.startTime === expectedCheckinWindow.startTime &&
        w.endLocalDate === expectedCheckinWindow.endDate &&
        w.endTime === expectedCheckinWindow.endTime;
      if (!matchesWindow) {
        issues.push(
          `jendela CHECKIN=${w.status} ${w.localDate ?? "null"} ${w.startTime}–${w.endLocalDate ?? "null"} ${w.endTime} tidak sesuai ekspektasi`,
        );
      }
    }
  }

  const eligible = issues.length === 0;
  return {
    eligible,
    alreadyComplete: eligible && missingSteps.length === 0,
    issues,
    missingSteps: eligible ? missingSteps : [],
    expectedCheckinWindow,
  };
}

export interface RepairKitCaseOptions {
  /** ID kegiatan target (wajib UUID eksak — diverifikasi bersama seluruh fingerprint fixture). */
  activityId: string;
  /** Callback progres non-sensitif per tahap. */
  onProgress?: (message: string) => void;
  /** Hook opsional khusus pengujian failure-injection / konkurensi terisolasi. */
  onBeforeStep?: (step: KitCaseRepairStep) => Promise<void> | void;
  /** URL koneksi opsional untuk advisory lock (bawaan: `process.env.DATABASE_URL`). */
  lockConnectionString?: string;
  /** Biarkan koneksi Prisma tetap terbuka (dipakai oleh uji integrasi agar tidak memutus pool bersama). */
  keepDbOpen?: boolean;
}

export interface RepairKitCaseResult {
  activityId: string;
  activityName: string;
  alreadyComplete: boolean;
  appliedSteps: KitCaseRepairStep[];
  kitVersionNo: number;
  checkinWindow: { startDate: string; startTime: string; endDate: string; endTime: string };
}

function sorted(xs: readonly string[]): string[] {
  return [...xs].sort();
}

type DbModule = typeof import("../../src/shared/db");

async function verifySingleFixture(db: DbModule["db"], spec: FixtureSpec, withFinalization: boolean): Promise<{ found: boolean; id: string | null; issues: string[] }> {
  const matches = await db().activity.findMany({
    where: { name: spec.name, deletedAt: null },
    select: {
      id: true,
      kind: true,
      status: true,
      activityForm: true,
      category: { select: { code: true } },
      forms: {
        select: {
          id: true,
          formType: true,
          enabled: true,
          location: true,
          auxWindows: { where: { status: "ACTIVE" }, select: { id: true } },
          kitVersions: { orderBy: { versionNo: "desc" }, take: 1, select: { versionNo: true, _count: { select: { items: true } } } },
        },
      },
      sessions: { where: { auxFormId: null, status: "ACTIVE" }, select: { id: true } },
      _count: { select: { roster: { where: { status: "ACTIVE" } }, attendance: { where: { status: "ACTIVE" } } } },
    },
  });
  if (matches.length === 0) return { found: false, id: null, issues: [] };
  if (matches.length > 1) return { found: true, id: null, issues: [`duplikat ${matches.length} kegiatan bernama sama`] };

  const a = matches[0]!;
  const issues: string[] = [];
  const expectedStatus = spec.finalizedWhenEnabled && withFinalization ? "FINAL" : "DIPUBLIKASIKAN";

  if (a.kind !== spec.kind) issues.push(`kind=${a.kind} (diharapkan ${spec.kind})`);
  if (a.status !== expectedStatus) issues.push(`status=${a.status} (diharapkan ${expectedStatus})`);
  if (a.category.code !== spec.categoryCode) issues.push(`category=${a.category.code} (diharapkan ${spec.categoryCode})`);
  if (spec.activityForm !== undefined && a.activityForm !== spec.activityForm) {
    issues.push(`activityForm=${a.activityForm ?? "null"} (diharapkan ${spec.activityForm})`);
  }

  const enabledForms = sorted(a.forms.filter((f) => f.enabled).map((f) => f.formType));
  const expForms = sorted(spec.enabledForms);
  if (JSON.stringify(enabledForms) !== JSON.stringify(expForms)) {
    issues.push(`enabledForms=${enabledForms.join(",")} (diharapkan ${expForms.join(",")})`);
  }

  if (a.sessions.length !== spec.learningSessions) {
    issues.push(`sessions=${a.sessions.length} (diharapkan ${spec.learningSessions})`);
  }

  const auxWindows = sorted(a.forms.filter((f) => f.auxWindows.length > 0).map((f) => f.formType));
  const expAux = sorted(spec.auxWindows);
  if (JSON.stringify(auxWindows) !== JSON.stringify(expAux)) {
    issues.push(`auxWindows=${auxWindows.join(",")} (diharapkan ${expAux.join(",")})`);
  }

  if (a._count.roster !== spec.rosterCount) {
    issues.push(`roster=${a._count.roster} (diharapkan ${spec.rosterCount})`);
  }
  if (a._count.attendance !== spec.attendanceCount) {
    issues.push(`attendance=${a._count.attendance} (diharapkan ${spec.attendanceCount})`);
  }

  if (spec.kitLatestVersionNo !== undefined) {
    const kitForm = a.forms.find((f) => f.formType === "SEMINAR_KIT");
    const latest = kitForm?.kitVersions[0];
    if (!latest || latest.versionNo !== spec.kitLatestVersionNo || latest._count.items !== spec.kitLatestItemCount) {
      issues.push(`kitVersion=${latest ? `v${latest.versionNo}/${latest._count.items}item` : "kosong"} (diharapkan v${spec.kitLatestVersionNo}/${spec.kitLatestItemCount}item)`);
    }
  }
  if (spec.checkinLocation !== undefined) {
    const ci = a.forms.find((f) => f.formType === "CHECKIN");
    if (ci?.location !== spec.checkinLocation) {
      issues.push(`checkinLocation=${ci?.location ?? "null"} (diharapkan ${spec.checkinLocation})`);
    }
  }

  return { found: true, id: a.id, issues };
}

async function acquireSeedAdvisoryLock(connectionString: string): Promise<Client> {
  const lockClient = new Client({ connectionString, application_name: "absen-seed-lock" });
  await lockClient.connect();
  const res = await lockClient.query("SELECT pg_try_advisory_lock($1) AS locked", [SYNTHETIC_SEED_LOCK_KEY]);
  if (res.rows[0]?.locked !== true) {
    await lockClient.end().catch(() => undefined);
    throw new SeedRecoveryError("Proses seed sintetis lain sedang berjalan pada database ini. Tunggu hingga selesai sebelum menjalankan ulang.");
  }
  return lockClient;
}

export async function populateSynthetic(opts: PopulateOptions): Promise<PopulateResult> {
  const resume = opts.resume === true;
  const log = opts.onProgress ?? (() => undefined);
  const lockUrl = opts.lockConnectionString ?? process.env.DATABASE_URL;
  if (!lockUrl) throw new SeedRecoveryError("DATABASE_URL tidak tersedia untuk mengunci proses seed.");

  const lockClient = await acquireSeedAdvisoryLock(lockUrl);
  const { db } = await import("../../src/shared/db");

  try {
    const fx = await import("../../tests/support/attendance-fixtures");
    const acts = await import("../../src/modules/activities");
    const att = await import("../../src/modules/attendance");
    const archive = await import("../../src/modules/archive");
    const { setAdminCredentials } = await import("../../src/modules/auth");
    const { recordAuditMany } = await import("../../src/modules/audit");
    const { actor } = fx;

    const wib = (d: number) => new Date(Date.now() + 7 * 3600_000 + d * 86_400_000).toISOString().slice(0, 10);
    let n = 9000;
    const sign = (token: string, sessionId: string, entryId: string, extra: object = {}) =>
      att.submitAttendance({ token, sessionId, entryId, idempotencyKey: randomUUID(), signature: fx.signatureDataUrl(n++), ...extra });
    const setCategory = (id: string, code: string) =>
      db().$executeRaw`UPDATE "activity" SET "category_id" = (SELECT "id" FROM "activity_category" WHERE "code" = ${code}) WHERE "id" = ${id}::uuid`;
    const people = (prefix: string, k: number) =>
      Array.from({ length: k }, (_, i) => ({ key: `${prefix}${i + 1}`, name: `${prefix === "p" ? "Peserta" : "Pengajar"} Sintetis ${String(i + 1).padStart(2, "0")}` }));

    // 1. Fail-closed pre-inspection: pastikan database benar-benar kosong (mode normal) atau sintetis murni & konsisten (mode resume).
    const [personCount, unitCount, batchCount, rowCount, liveActivities, activeAdminCount] = await Promise.all([
      db().person.count(),
      db().workUnit.count(),
      db().importBatch.count(),
      db().importRow.count(),
      db().activity.findMany({ where: { deletedAt: null }, select: { id: true, name: true } }),
      db().adminAccount.count({ where: { isActive: true } }),
    ]);

    if (!resume && liveActivities.length > 0) {
      throw new SeedRecoveryError("Database sudah berisi kegiatan — mode seed normal hanya untuk DB kosong (gunakan resume/--lanjutkan untuk recovery).");
    }
    if (personCount > 0 || unitCount > 0 || batchCount > 0 || rowCount > 0) {
      throw new SeedRecoveryError(
        `Database mengandung data master/impor (person=${personCount}, work_unit=${unitCount}, import_batch=${batchCount}, import_row=${rowCount}) — recovery seed sintetis ditolak (fail-closed).`,
      );
    }

    const knownNames = new Set(SYNTHETIC_FIXTURES.map((f) => f.name));
    const unknownActivities = liveActivities.filter((a) => !knownNames.has(a.name));
    if (unknownActivities.length > 0) {
      throw new SeedRecoveryError(
        `Database berisi ${unknownActivities.length} kegiatan di luar daftar fixture sintetis yang dikenal — recovery ditolak (fail-closed).`,
      );
    }

    // Periksa kelengkapan seluruh fixture yang sudah ada (fail-closed bila ada yang setengah jadi / tidak konsisten).
    const existingByKey = new Map<string, string>();
    const inconsistent: string[] = [];
    for (const spec of SYNTHETIC_FIXTURES) {
      const check = await verifySingleFixture(db, spec, opts.withFinalization);
      if (check.found) {
        if (check.issues.length > 0 || !check.id) {
          inconsistent.push(`- ${spec.name}: ${check.issues.join("; ")}`);
        } else {
          existingByKey.set(spec.key, check.id);
        }
      }
    }
    if (inconsistent.length > 0) {
      throw new SeedRecoveryError(
        `Ditemukan fixture sintetis yang tidak konsisten atau setengah jadi (tidak akan ditimpa atau dihapus otomatis):\n${inconsistent.join("\n")}`,
      );
    }

    if (activeAdminCount === 0 && !opts.credentialFile) {
      throw new SeedRecoveryError("Belum ada akun administrator aktif dan berkas keluaran kredensial tidak disediakan.");
    }

    // 2. Bangun hanya fixture yang belum tersedia, lalu verifikasi kelengkapannya segera sesudah dibuat.
    const creators: Record<string, () => Promise<string>> = {
      rakor: async () => {
        const rakor = await fx.buildNonTraining({ name: SYNTHETIC_FIXTURES[0]!.name, start: wib(-1), end: wib(3), mode: "HARIAN", startTime: "08:00", endTime: "16:00", participants: people("p", 16) });
        await setCategory(rakor.id, "RAPAT_KOORDINASI");
        const rs = Object.values(rakor.sessions);
        await acts.setGatePolicy(rakor.id, rs[0]!, rakor.formIds.UMUM!, { mode: "PAKSA_BUKA", reason: "Data UAT" }, actor);
        for (const k of ["p1", "p2", "p3", "p4", "p5"]) await sign(rakor.tokens.UMUM!, rs[0]!, rakor.entries[k]!);
        await acts.setGatePolicy(rakor.id, rs[0]!, rakor.formIds.UMUM!, { mode: "IKUTI_JADWAL" }, actor);
        return rakor.id;
      },
      t2: async () => {
        const t2 = await fx.buildTraining({
          name: SYNTHETIC_FIXTURES[1]!.name,
          start: wib(0),
          end: wib(1),
          participants: people("p", 12),
          teachers: people("g", 2),
          sessions: [
            { key: "s1", date: wib(0), start: "00:00", end: "23:59", title: "Kerangka Naskah", teachers: ["g1"] },
            { key: "s2", date: wib(1), start: "08:00", end: "11:00", title: "Teknik Sitasi", teachers: ["g2"] },
          ],
        });
        for (const k of ["p1", "p2", "p3"]) await sign(t2.tokens.PESERTA!, t2.sessions.s1!, t2.entries[k]!);
        return t2.id;
      },
      t3: async () => {
        const t3 = await fx.buildTraining({ name: SYNTHETIC_FIXTURES[2]!.name, start: wib(1), end: wib(2), participants: people("p", 8), teachers: people("g", 1), sessions: [{ key: "s1", date: wib(1), start: "08:00", end: "12:00", title: "Kerangka Analisis", teachers: ["g1"] }] });
        await acts.enableAuxForm(t3.id, "SEMINAR_KIT", actor);
        await acts.saveKitConfig(t3.id, null, [{ label: "Tas pelatihan" }, { label: "Modul cetak" }, { label: "Alat tulis" }], actor);
        await acts.setAuxWindow(t3.id, "SEMINAR_KIT", { startDate: wib(1), startTime: "07:00", endDate: wib(1), endTime: "09:00", reason: "Atur jadwal" }, actor);
        return t3.id;
      },
      t4: async () => {
        const t4 = await fx.buildTraining({ name: SYNTHETIC_FIXTURES[3]!.name, start: wib(0), end: wib(2), participants: people("p", 10), teachers: people("g", 2), sessions: [{ key: "s1", date: wib(0), start: "00:00", end: "23:59", title: "Kepemimpinan Adaptif", teachers: ["g1"] }, { key: "s2", date: wib(2), start: "08:00", end: "12:00", title: "Coaching", teachers: ["g2"] }] });
        await acts.enableAuxForm(t4.id, "SEMINAR_KIT", actor);
        await acts.enableAuxForm(t4.id, "CHECKIN", actor);
        await acts.saveKitConfig(t4.id, null, [{ label: "Tas pelatihan" }, { label: "Kaos" }], actor);
        await acts.setCheckinLocation(t4.id, "Wisma Sintetis Blok A", actor);
        await acts.setAuxWindow(t4.id, "SEMINAR_KIT", { startDate: wib(0), startTime: "00:00", endDate: wib(0), endTime: "23:59", reason: "Atur jadwal" }, actor);
        await acts.setAuxWindow(t4.id, "CHECKIN", { startDate: wib(0), startTime: "00:00", endDate: wib(1), endTime: "12:00", reason: "Atur jadwal" }, actor);
        return t4.id;
      },
      sos: async () => {
        const sos = await fx.buildNonTraining({ name: SYNTHETIC_FIXTURES[4]!.name, start: wib(0), end: wib(0), mode: "SEKALI", startTime: "00:00", endTime: "23:59", participants: people("p", 3), forceOpen: true });
        await setCategory(sos.id, "SOSIALISASI");
        await sign(sos.tokens.UMUM!, Object.values(sos.sessions)[0]!, sos.entries.p1!);
        return sos.id;
      },
      lain: async () => {
        const lain = await fx.buildNonTraining({ name: SYNTHETIC_FIXTURES[5]!.name, start: wib(4), end: wib(4), mode: "SEKALI", participants: people("p", 4) });
        await db().$executeRaw`UPDATE "activity" SET "activity_form" = 'Bimbingan Teknis', "category_id" = (SELECT "id" FROM "activity_category" WHERE "code" = 'LAINNYA') WHERE "id" = ${lain.id}::uuid`;
        return lain.id;
      },
      fin: async () => {
        const fin = await fx.buildNonTraining({ name: SYNTHETIC_FIXTURES[6]!.name, start: wib(-2), end: wib(-2), mode: "SEKALI", participants: people("p", 5), forceOpen: true });
        await setCategory(fin.id, "FGD");
        const fs = Object.values(fin.sessions)[0]!;
        for (const k of ["p1", "p2", "p3", "p4"]) await sign(fin.tokens.UMUM!, fs, fin.entries[k]!);
        await acts.setGatePolicy(fin.id, fs, fin.formIds.UMUM!, { mode: "IKUTI_JADWAL" }, actor);
        if (opts.withFinalization) {
          await archive.requestFinalization(fin.id, { version: (await acts.getActivity(fin.id)).version, reason: "Kegiatan selesai", confirm: "FINAL", requestKey: randomUUID() }, actor);
          await archive.runFinalizationOnce("uat-seed");
        }
        return fin.id;
      },
      kitCase: async () => {
        const kitCase = await fx.buildTraining({ name: SYNTHETIC_FIXTURES[7]!.name, start: wib(1), end: wib(2), participants: people("p", 6), teachers: people("g", 1), sessions: [{ key: "s1", date: wib(1), start: "08:00", end: "12:00", title: "Materi Pembuka", teachers: ["g1"] }] });
        await acts.enableAuxForm(kitCase.id, "SEMINAR_KIT", actor);
        await acts.saveKitConfig(kitCase.id, null, [{ label: "Tas pelatihan" }], actor);
        const k1 = await db().kitVersionItem.findMany({ where: { version: { activityId: kitCase.id, versionNo: 1 } }, orderBy: { position: "asc" }, select: { itemId: true, label: true } });
        await acts.saveKitConfig(kitCase.id, 1, [...k1.map((i) => ({ id: i.itemId, label: i.label })), { label: "Modul cetak" }], actor);
        const k2 = await db().kitVersionItem.findMany({ where: { version: { activityId: kitCase.id, versionNo: 2 } }, orderBy: { position: "asc" }, select: { itemId: true, label: true } });
        await acts.saveKitConfig(kitCase.id, 2, [...k2.map((i) => ({ id: i.itemId, label: i.label })), { label: "Alat tulis" }], actor);
        await acts.enableAuxForm(kitCase.id, "CHECKIN", actor);
        await acts.setCheckinLocation(kitCase.id, "Wisma Sintetis Blok B", actor);
        await acts.setAuxWindow(kitCase.id, "CHECKIN", { startDate: wib(0), startTime: "14:00", endDate: wib(1), endTime: "10:00", reason: "Jadwal check-in" }, actor);
        return kitCase.id;
      },
    };

    for (const total of [1, 5, 30] as const) {
      creators[`mon${total}`] = async () => {
        const past = Math.floor(total / 2);
        const m = await fx.buildTraining({
          name: `Pelatihan Monitoring ${total} Sesi (Sintetis)`,
          start: wib(-past),
          end: wib(total - past - 1),
          participants: people("p", 16),
          teachers: people("g", 2),
          sessions: Array.from({ length: total }, (_, i) => ({ key: `s${i + 1}`, date: wib(i - past), start: "08:00", end: "16:00", title: `Mata Pelatihan ${i + 1}`, teachers: [i % 2 ? "g2" : "g1"] })),
        });
        const sids = Object.values(m.sessions);
        for (let i = 0; i <= past && i < sids.length; i++) {
          for (const f of [m.formIds.PESERTA!, m.formIds.PENGAJAR!]) await acts.setGatePolicy(m.id, sids[i]!, f, { mode: "PAKSA_BUKA", reason: "Data UAT matriks" }, actor);
          for (let p = 1; p <= 16; p++) if ((p + i) % 3 !== 0) await sign(m.tokens.PESERTA!, sids[i]!, m.entries[`p${p}`]!);
          for (const f of [m.formIds.PESERTA!, m.formIds.PENGAJAR!]) await acts.setGatePolicy(m.id, sids[i]!, f, { mode: "IKUTI_JADWAL" }, actor);
        }
        return m.id;
      };
    }

    const createdFixtures: string[] = [];
    const skippedFixtures: string[] = [];
    for (let idx = 0; idx < SYNTHETIC_FIXTURES.length; idx++) {
      const spec = SYNTHETIC_FIXTURES[idx]!;
      const label = `[${idx + 1}/${SYNTHETIC_FIXTURES.length}]`;
      if (existingByKey.has(spec.key)) {
        skippedFixtures.push(spec.name);
        log(`${label} ✓ ${spec.name} — sudah lengkap (dipertahankan)`);
        continue;
      }
      if (opts.onBeforeFixture) await opts.onBeforeFixture(idx, spec.name);
      log(`${label} + membuat ${spec.name}…`);
      const createdId = await creators[spec.key]!();
      const post = await verifySingleFixture(db, spec, opts.withFinalization);
      if (!post.found || post.issues.length > 0) {
        throw new SeedRecoveryError(`Verifikasi pasca-pembuatan gagal pada ${spec.name}: ${post.issues.join("; ")}`);
      }
      existingByKey.set(spec.key, createdId);
      createdFixtures.push(spec.name);
      log(`${label} ✔ ${spec.name} selesai (${spec.rosterCount} roster, ${spec.attendanceCount} hadir)`);
    }

    // 3. Bulk insert 140 entri volume audit secara idempoten (berdasarkan requestId unik + activityId target, BUKAN total baris audit_log).
    const refActivities = [existingByKey.get("rakor")!, existingByKey.get("t2")!, existingByKey.get("sos")!];
    const existingVolume = new Set(
      (
        await db().auditLog.findMany({
          where: { requestId: { startsWith: VOLUME_AUDIT_PREFIX }, activityId: { in: refActivities } },
          select: { requestId: true },
        })
      ).map((r) => r.requestId!),
    );
    const actions = ["activity.publish", "activity.gate.set", "document.download", "auth.login", "auth.logout", "attendance.void"];
    const missingAuditEntries = [];
    for (let i = 0; i < VOLUME_AUDIT_TOTAL; i++) {
      const reqId = `${VOLUME_AUDIT_PREFIX}${String(i + 1).padStart(3, "0")}`;
      if (existingVolume.has(reqId)) continue;
      missingAuditEntries.push({
        actorKind: "ADMIN" as const,
        actorSessionId: "55555555-5555-4555-8555-555555555555",
        action: actions[i % actions.length]!,
        entityType: "activity",
        activityId: refActivities[i % 3]!,
        requestId: reqId,
        ...(i % 7 === 0 ? { reason: "Catatan percobaan UAT" } : {}),
      });
    }
    if (missingAuditEntries.length > 0) {
      log(`[audit] + menyisipkan ${missingAuditEntries.length} entri volume audit sintetis (bulk)…`);
      await recordAuditMany(missingAuditEntries);
      log(`[audit] ✔ ${missingAuditEntries.length} entri volume audit ditambahkan`);
    } else {
      log(`[audit] ✓ ${VOLUME_AUDIT_TOTAL} entri volume audit sintetis sudah lengkap (dipertahankan)`);
    }

    // 4. Akun administrator: pertahankan akun aktif yang sudah ada; buat hanya jika 0 akun aktif.
    let adminCreated = false;
    let adminPreserved = false;
    const liveAdmins = await db().adminAccount.count({ where: { isActive: true } });
    if (liveAdmins > 0) {
      adminPreserved = true;
      log("[admin] ✓ akun administrator aktif sudah ada — dipertahankan tanpa perubahan");
    } else {
      if (!opts.credentialFile) {
        throw new SeedRecoveryError("Belum ada akun administrator aktif dan --keluaran tidak disediakan.");
      }
      const user = "admin_uat";
      const pass = `UAT-${randomBytes(12).toString("base64url")}`;
      await setAdminCredentials(user, pass);
      mkdirSync(path.dirname(opts.credentialFile), { recursive: true });
      writeFileSync(opts.credentialFile, [opts.credentialNote, `Alamat   : ${opts.baseUrl}`, `Pengguna : ${user}`, `Kata sandi: ${pass}`, ""].join("\r\n"), { mode: 0o600 });
      adminCreated = true;
      log("[admin] ✔ akun administrator sintetis dibuat (kredensial disimpan di berkas privat)");
    }

    return {
      createdFixtures,
      skippedFixtures,
      volumeAuditInserted: missingAuditEntries.length,
      volumeAuditSkipped: VOLUME_AUDIT_TOTAL - missingAuditEntries.length,
      adminCreated,
      adminPreserved,
    };
  } finally {
    await lockClient.query("SELECT pg_advisory_unlock($1)", [SYNTHETIC_SEED_LOCK_KEY]).catch(() => undefined);
    await lockClient.end().catch(() => undefined);
    if (!opts.keepDbOpen) await db().$disconnect().catch(() => undefined);
  }
}

/**
 * Targeted partial fixture repair khusus untuk fixture kedelapan (`Pelatihan Uji Jadwal Seminar Kit (Sintetis)`)
 * yang terhenti di tengah `populateSynthetic()` setelah `buildTraining()` memublikasikan kegiatan.
 *
 * Jaminan keamanan:
 * - Dilindungi PostgreSQL advisory lock (`SYNTHETIC_SEED_LOCK_KEY`) agar tidak berbalapan dengan repair lain atau `seed --lanjutkan`;
 * - Fail-closed pada seluruh guard global DB sintetis (0 person/work_unit/import, 0 kegiatan non-sintetis, seluruh fixture lain utuh);
 * - Memverifikasi ID kegiatan + nama eksak + seluruh fingerprint kegiatan (status, tanggal, sesi, guru, 7 roster, 0 kehadiran,
 *   form utama aktif, dan status form pendukung sebagai prefix sah) sebelum mutasi apa pun;
 * - Menggunakan layanan aplikasi resmi (`enableAuxForm`, `saveKitConfig`, `setCheckinLocation`, `setAuxWindow`)
 *   yang masing-masing berjalan dalam transaksi berkunci `lockActivity` (`FOR UPDATE`) dan mencatat `audit_log` sah;
 * - Idempoten & resumable: menjalankan ulang setelah selesai atau pasca-kegagalan tengah proses tidak menimbulkan duplikasi;
 * - Tidak menyentuh akun administrator, audit log lama, ID kegiatan, roster, sesi utama, maupun token QR form utama.
 */
export async function repairPartialKitCaseFixture(opts: RepairKitCaseOptions): Promise<RepairKitCaseResult> {
  if (!UUID_RE.test(opts.activityId)) {
    throw new SeedRecoveryError("Format --id-kegiatan tidak valid (wajib UUID eksak).");
  }
  const log = opts.onProgress ?? (() => undefined);
  const lockUrl = opts.lockConnectionString ?? process.env.DATABASE_URL;
  if (!lockUrl) throw new SeedRecoveryError("DATABASE_URL tidak tersedia untuk mengunci proses repair.");

  const lockClient = await acquireSeedAdvisoryLock(lockUrl);
  const { db } = await import("../../src/shared/db");

  try {
    const acts = await import("../../src/modules/activities");
    const repairActor = { sessionId: null, requestId: "seed-repair-kitcase-v1" };

    // 1. Guard global DB sintetis (identik dengan fail-closed posture `populateSynthetic`)
    const [personCount, unitCount, batchCount, rowCount, liveActivities] = await Promise.all([
      db().person.count(),
      db().workUnit.count(),
      db().importBatch.count(),
      db().importRow.count(),
      db().activity.findMany({ where: { deletedAt: null }, select: { id: true, name: true } }),
    ]);
    if (personCount > 0 || unitCount > 0 || batchCount > 0 || rowCount > 0) {
      throw new SeedRecoveryError(
        `Database mengandung data master/impor (person=${personCount}, work_unit=${unitCount}, import_batch=${batchCount}, import_row=${rowCount}) — repair ditolak (fail-closed).`,
      );
    }

    const knownNames = new Set(SYNTHETIC_FIXTURES.map((f) => f.name));
    const unknownActivities = liveActivities.filter((a) => !knownNames.has(a.name));
    if (unknownActivities.length > 0) {
      throw new SeedRecoveryError(
        `Database berisi ${unknownActivities.length} kegiatan di luar daftar fixture sintetis yang dikenal — repair ditolak (fail-closed).`,
      );
    }

    // Pastikan seluruh fixture sintetis LAIN yang sudah ada berada dalam kondisi lengkap & konsisten
    const otherInconsistent: string[] = [];
    for (const spec of SYNTHETIC_FIXTURES) {
      if (spec.key === "kitCase") continue;
      const check = await verifySingleFixture(db, spec, false);
      if (check.found && (check.issues.length > 0 || !check.id)) {
        otherInconsistent.push(`- ${spec.name}: ${check.issues.join("; ")}`);
      }
    }
    if (otherInconsistent.length > 0) {
      throw new SeedRecoveryError(
        `Ditemukan ketidakkonsistenan pada fixture lain di luar target repair (fail-closed):\n${otherInconsistent.join("\n")}`,
      );
    }

    // 2. Muat dan verifikasi identitas + fingerprint penuh target fixture kedelapan
    const kitMatches = await db().activity.findMany({
      where: { name: KIT_CASE_FIXTURE_NAME, deletedAt: null },
      select: { id: true },
    });
    if (kitMatches.length !== 1) {
      throw new SeedRecoveryError(
        `Ditemukan ${kitMatches.length} kegiatan aktif bernama "${KIT_CASE_FIXTURE_NAME}" (diharapkan tepat 1) — repair ditolak (fail-closed).`,
      );
    }

    const raw = await db().activity.findUnique({
      where: { id: opts.activityId },
      select: {
        id: true,
        name: true,
        kind: true,
        status: true,
        deletedAt: true,
        location: true,
        startDate: true,
        endDate: true,
        category: { select: { code: true } },
        _count: { select: { attendance: true } },
        sessions: {
          where: { auxFormId: null },
          select: {
            id: true,
            status: true,
            title: true,
            localDate: true,
            startTime: true,
            endTime: true,
            teachers: { where: { status: "ACTIVE" }, select: { rosterEntry: { select: { snapName: true } } } },
          },
        },
        roster: {
          select: {
            status: true,
            formType: true,
            origin: true,
            personKind: true,
            snapName: true,
            snapNip: true,
            snapUnitName: true,
          },
        },
        forms: {
          select: {
            id: true,
            formType: true,
            enabled: true,
            token: true,
            location: true,
            auxWindows: {
              select: { status: true, localDate: true, endLocalDate: true, startTime: true, endTime: true },
            },
            kitVersions: {
              orderBy: { versionNo: "asc" },
              select: {
                versionNo: true,
                items: { orderBy: { position: "asc" }, select: { position: true, itemId: true, label: true } },
              },
            },
          },
        },
      },
    });
    if (!raw || raw.id !== kitMatches[0]!.id) {
      throw new SeedRecoveryError(
        `Kegiatan dengan --id-kegiatan=${opts.activityId} tidak cocok dengan fixture "${KIT_CASE_FIXTURE_NAME}" — repair ditolak (fail-closed).`,
      );
    }

    const snapshot: KitCaseFingerprintSnapshot = {
      id: raw.id,
      name: raw.name,
      kind: raw.kind,
      categoryCode: raw.category.code,
      status: raw.status,
      deletedAt: raw.deletedAt,
      location: raw.location,
      startDate: dateOnly(raw.startDate),
      endDate: dateOnly(raw.endDate),
      totalAttendanceCount: raw._count.attendance,
      learningSessions: raw.sessions.map((s) => ({
        status: s.status,
        title: s.title,
        localDate: dateOnly(s.localDate),
        startTime: s.startTime,
        endTime: s.endTime,
        teacherNames: s.teachers.map((t) => t.rosterEntry.snapName),
      })),
      roster: raw.roster,
      forms: raw.forms.map((f) => ({
        formType: f.formType,
        enabled: f.enabled,
        location: f.location,
        auxWindows: f.auxWindows.map((w) => ({
          status: w.status,
          localDate: dateOnly(w.localDate),
          endLocalDate: dateOnly(w.endLocalDate),
          startTime: w.startTime,
          endTime: w.endTime,
        })),
        kitVersions: f.kitVersions,
      })),
    };

    const evaluation = evaluateKitCaseFingerprint(snapshot, opts.activityId);
    if (!evaluation.eligible || !evaluation.expectedCheckinWindow) {
      throw new SeedRecoveryError(
        `Verifikasi fingerprint fixture target gagal (fail-closed, tidak ada perubahan dilakukan):\n- ${evaluation.issues.join("\n- ")}`,
      );
    }

    const kitCaseSpec = SYNTHETIC_FIXTURES.find((s) => s.key === "kitCase")!;
    if (evaluation.alreadyComplete) {
      const check = await verifySingleFixture(db, kitCaseSpec, false);
      if (!check.found || check.issues.length > 0) {
        throw new SeedRecoveryError(`Verifikasi ulang fixture gagal: ${check.issues.join("; ")}`);
      }
      log(`[repair] ✓ ${KIT_CASE_FIXTURE_NAME} (${raw.id}) sudah lengkap — tidak ada perubahan`);
      return {
        activityId: raw.id,
        activityName: raw.name,
        alreadyComplete: true,
        appliedSteps: [],
        kitVersionNo: 3,
        checkinWindow: evaluation.expectedCheckinWindow,
      };
    }

    // Catat token & ID form utama serta sesi utama sebelum repair untuk verifikasi preservasi pasca-repair
    const beforeMainTokens = Object.fromEntries(
      raw.forms.filter((f) => f.formType === "PESERTA" || f.formType === "PENGAJAR").map((f) => [f.formType, `${f.id}:${f.token}`]),
    );
    const beforeLearningSessionId = raw.sessions[0]!.id;

    // 3. Jalankan HANYA langkah yang belum selesai melalui application services existing
    const appliedSteps: KitCaseRepairStep[] = [];
    for (const step of evaluation.missingSteps) {
      if (opts.onBeforeStep) await opts.onBeforeStep(step);
      switch (step) {
        case "enable_seminar_kit":
          log("[repair] + mengaktifkan form SEMINAR_KIT…");
          await acts.enableAuxForm(raw.id, "SEMINAR_KIT", repairActor);
          break;
        case "kit_v1":
          log("[repair] + membentuk Seminar Kit v1 (1 item)…");
          await acts.saveKitConfig(raw.id, null, [{ label: "Tas pelatihan" }], repairActor);
          break;
        case "kit_v2": {
          log("[repair] + membentuk Seminar Kit v2 (2 item)…");
          const k1 = await db().kitVersionItem.findMany({
            where: { version: { activityId: raw.id, versionNo: 1 } },
            orderBy: { position: "asc" },
            select: { itemId: true, label: true },
          });
          if (k1.length !== 1) throw new SeedRecoveryError("Seminar Kit v1 tidak ditemukan/tidak valid sebelum membentuk v2.");
          await acts.saveKitConfig(raw.id, 1, [...k1.map((i) => ({ id: i.itemId, label: i.label })), { label: "Modul cetak" }], repairActor);
          break;
        }
        case "kit_v3": {
          log("[repair] + membentuk Seminar Kit v3 (3 item)…");
          const k2 = await db().kitVersionItem.findMany({
            where: { version: { activityId: raw.id, versionNo: 2 } },
            orderBy: { position: "asc" },
            select: { itemId: true, label: true },
          });
          if (k2.length !== 2) throw new SeedRecoveryError("Seminar Kit v2 tidak ditemukan/tidak valid sebelum membentuk v3.");
          await acts.saveKitConfig(raw.id, 2, [...k2.map((i) => ({ id: i.itemId, label: i.label })), { label: "Alat tulis" }], repairActor);
          break;
        }
        case "enable_checkin":
          log("[repair] + mengaktifkan form CHECKIN…");
          await acts.enableAuxForm(raw.id, "CHECKIN", repairActor);
          break;
        case "checkin_location":
          log(`[repair] + menetapkan lokasi Check-in (${KIT_CASE_CHECKIN_LOCATION})…`);
          await acts.setCheckinLocation(raw.id, KIT_CASE_CHECKIN_LOCATION, repairActor);
          break;
        case "checkin_window":
          log(
            `[repair] + menetapkan jadwal jendela CHECKIN (${evaluation.expectedCheckinWindow.startDate} ${evaluation.expectedCheckinWindow.startTime} – ${evaluation.expectedCheckinWindow.endDate} ${evaluation.expectedCheckinWindow.endTime})…`,
          );
          await acts.setAuxWindow(
            raw.id,
            "CHECKIN",
            { ...evaluation.expectedCheckinWindow, reason: "Jadwal check-in" },
            repairActor,
          );
          break;
      }
      appliedSteps.push(step);
    }

    // 4. Verifikasi menyeluruh pasca-repair: lulus verifySingleFixture + data/QR/sesi lama 100% utuh
    const post = await verifySingleFixture(db, kitCaseSpec, false);
    if (!post.found || post.id !== raw.id || post.issues.length > 0) {
      throw new SeedRecoveryError(`Verifikasi pasca-repair gagal pada ${KIT_CASE_FIXTURE_NAME}: ${post.issues.join("; ")}`);
    }
    const afterForms = await db().attendanceForm.findMany({
      where: { activityId: raw.id, formType: { in: ["PESERTA", "PENGAJAR"] } },
      select: { id: true, formType: true, token: true },
    });
    const afterMainTokens = Object.fromEntries(afterForms.map((f) => [f.formType, `${f.id}:${f.token}`]));
    if (JSON.stringify(afterMainTokens) !== JSON.stringify(beforeMainTokens)) {
      throw new SeedRecoveryError("Invarian pasca-repair gagal: ID atau token QR form utama berubah.");
    }
    const afterLearning = await db().session.findMany({
      where: { activityId: raw.id, auxFormId: null, status: "ACTIVE" },
      select: { id: true },
    });
    if (afterLearning.length !== 1 || afterLearning[0]!.id !== beforeLearningSessionId) {
      throw new SeedRecoveryError("Invarian pasca-repair gagal: sesi pembelajaran utama berubah.");
    }

    log(`[repair] ✔ ${KIT_CASE_FIXTURE_NAME} selesai diperbaiki (${appliedSteps.length} langkah diterapkan)`);
    return {
      activityId: raw.id,
      activityName: raw.name,
      alreadyComplete: false,
      appliedSteps,
      kitVersionNo: 3,
      checkinWindow: evaluation.expectedCheckinWindow,
    };
  } finally {
    await lockClient.query("SELECT pg_advisory_unlock($1)", [SYNTHETIC_SEED_LOCK_KEY]).catch(() => undefined);
    await lockClient.end().catch(() => undefined);
    if (!opts.keepDbOpen) await db().$disconnect().catch(() => undefined);
  }
}
