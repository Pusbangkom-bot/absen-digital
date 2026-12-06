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
