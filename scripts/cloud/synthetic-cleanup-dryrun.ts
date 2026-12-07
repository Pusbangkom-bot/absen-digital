/**
 * M9.4.1 (WP-3) — Dry-Run Read-Only Inventory & Rencana Pembersihan Data Sintetis.
 *
 * KONTRAK KEAMANAN KETAT:
 * - 100% READ-ONLY (`SET default_transaction_read_only = on`). TIDAK PERNAH menjalankan DELETE, UPDATE,
 *   TRUNCATE, DROP, reset, maupun penghapusan proyek cloud.
 * - Klasifikasi kegiatan mensyaratkan kombinasi fingerprint struktural `SYNTHETIC_FIXTURES` DAN provenance spesifik
 *   terhadap kegiatan terkait (`audit_log.activity_id` milik kegiatan dengan `request_id = 'm4-fixture'`, lokasi
 *   `"Ruang Sintetis"`, dan roster sintetis spesifik kegiatan) — BUKAN sekadar nama kegiatan atau audit seed global.
 * - Tidak ada penghapusan otomatis untuk data yang belum terklasifikasi (`ACTUAL_OR_UNCLASSIFIED`) maupun kandidat
 *   review manual (`CANDIDATE_MANUAL_UAT`) — seluruhnya dilindungi fail-closed.
 * - Tidak pernah mengakali trigger immutability (`document_archive_version`, `attendance_signature`, `audit_log`).
 *
 * Penggunaan:
 *   npx tsx scripts/cloud/synthetic-cleanup-dryrun.ts --local-test
 *   npx tsx --env-file=<berkas-privat.env> scripts/cloud/synthetic-cleanup-dryrun.ts --cloud-staging --konfirmasi=<db>@<host>
 */
import "dotenv/config";
import { Client } from "pg";
import { assertIdentity, assertResetAllowed, IDENTITY_SQL, parseLocalTarget, readLocalClusterId } from "../lib/db-guard";
import { SYNTHETIC_FIXTURES, VOLUME_AUDIT_PREFIX, type FixtureSpec } from "../lib/synthetic-seed";
import { confirmationOk, connect as connectCloud, resolveCloudTarget } from "./cloud-db";

export type ActivityClassification =
  | "VERIFIED_SEED_FIXTURE"
  | "VERIFIED_TRIAL_ACTIVITY"
  | "CANDIDATE_MANUAL_UAT"
  | "ACTUAL_OR_UNCLASSIFIED";

export type CleanupPath =
  | "PROTECTED_DO_NOT_DELETE"
  | "MANUAL_PO_REVIEW_REQUIRED"
  | "HARD_DELETE_DRAFT_EXISTING"
  | "LOGICAL_TOMBSTONE_EXISTING"
  | "BLOCKED_BY_ACTIVE_RECORDS_USE_DB_REPLACEMENT"
  | "BLOCKED_BY_IMMUTABLE_ARCHIVE_USE_DB_REPLACEMENT";

export type ActivityProbe = {
  id: string;
  name: string;
  kind: "PELATIHAN" | "NONPELATIHAN";
  categoryCode: string;
  activityForm: string | null;
  status: "DRAF" | "DIPUBLIKASIKAN" | "FINAL";
  deletedAt: string | null;
  trialMarkedAt: string | null;
  trialSource: string | null;
  location: string | null;
  organizerName: string | null;
  enabledForms: string[];
  learningSessions: number;
  auxWindows: string[];
  rosterCount: number;
  activeAttendanceCount: number;
  totalAttendanceCount: number;
  archiveVersionCount: number;
  snapshotArchiveCount: number;
  binaryArchiveCount: number;
  /** Provenance spesifik kegiatan: apakah `audit_log` milik `activity_id` ini tercatat dibuat oleh seeder (`request_id = 'm4-fixture'`). */
  hasActivitySeedAudit: boolean;
  /** Catatan informasional: apakah `activity_id` ini menjadi referensi log volume `seed-volume-v1-*` (tidak cukup sebagai bukti klasifikasi tunggal). */
  hasSeedVolumeAudit: boolean;
  /** Rasio roster aktif milik kegiatan ini yang cocok pola sintetis (manual/eksternal/Instansi Fiktif/nama Sintetis atau NIP sintetis). */
  syntheticRosterRatio: number;
  syntheticNipRatio: number;
};

export type ClassifiedActivity = ActivityProbe & {
  classification: ActivityClassification;
  matchedFixtureKey: string | null;
  cleanupPath: CleanupPath;
  reasons: string[];
};

const SPEC_BY_NAME = new Map<string, FixtureSpec>(SYNTHETIC_FIXTURES.map((s) => [s.name, s]));

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const sa = [...a].sort();
  const sb = [...b].sort();
  return sa.every((v, i) => v === sb[i]);
}

/**
 * Klasifikasi multi-sinyal berbasis fingerprint struktural DAN provenance spesifik terhadap kegiatan terkait.
 * Fail-closed: nama saja atau audit seed global (`seed-volume-v1-*`) TIDAK PERNAH cukup untuk `VERIFIED_SEED_FIXTURE`.
 * Kegiatan tanpa provenance spesifik atau dengan struktur menyimpang tidak pernah diarahkan ke penghapusan otomatis.
 */
export function classifyActivity(a: ActivityProbe): ClassifiedActivity {
  const reasons: string[] = [];
  let classification: ActivityClassification = "ACTUAL_OR_UNCLASSIFIED";
  let matchedFixtureKey: string | null = null;

  const hasSpecificSeedProvenance =
    a.hasActivitySeedAudit || (a.location === "Ruang Sintetis" && a.rosterCount > 0 && a.syntheticRosterRatio >= 0.99);

  const spec = SPEC_BY_NAME.get(a.name);
  if (spec) {
    const structChecks: Array<[string, boolean]> = [
      ["kind", a.kind === spec.kind],
      ["categoryCode", a.categoryCode === spec.categoryCode],
      ["activityForm", (a.activityForm ?? null) === (spec.activityForm ?? null)],
      ["enabledForms", sameSet(a.enabledForms, spec.enabledForms)],
      ["learningSessions", a.learningSessions === spec.learningSessions],
      ["auxWindows", sameSet(a.auxWindows, spec.auxWindows)],
      ["rosterCount", a.rosterCount === spec.rosterCount],
    ];
    const allStructMatch = structChecks.every(([, ok]) => ok);
    if (allStructMatch && hasSpecificSeedProvenance) {
      classification = "VERIFIED_SEED_FIXTURE";
      matchedFixtureKey = spec.key;
      reasons.push(`Cocok penuh fingerprint struktural fixture M9.3 '${spec.key}' (jenis, kategori, form, sesi, jendela pendukung, jumlah roster).`);
      if (a.hasActivitySeedAudit) {
        reasons.push("Provenance spesifik kegiatan terverifikasi melalui audit_log.activity_id dengan request_id='m4-fixture'.");
      }
      if (a.location === "Ruang Sintetis" && a.rosterCount > 0 && a.syntheticRosterRatio >= 0.99) {
        reasons.push("Provenance spesifik kegiatan terverifikasi melalui lokasi 'Ruang Sintetis' dan 100% roster sintetis kegiatan.");
      }
      if (a.hasSeedVolumeAudit) {
        reasons.push(`Info tambahan: dirujuk oleh log volume '${VOLUME_AUDIT_PREFIX}*' (tidak dipakai sebagai penentu klasifikasi).`);
      }
    } else if (allStructMatch && !hasSpecificSeedProvenance) {
      classification = "CANDIDATE_MANUAL_UAT";
      reasons.push(
        `Nama & struktur mirip fixture '${spec.key}', tetapi TIDAK memiliki provenance spesifik kegiatan (tanpa audit seed kegiatan maupun bukti lokasi/roster sintetis penuh) — wajib review manual PO, tidak dihapus otomatis.`,
      );
    } else {
      classification = "CANDIDATE_MANUAL_UAT";
      const mismatches = structChecks.filter(([, ok]) => !ok).map(([k]) => k);
      reasons.push(`Nama mirip fixture '${spec.key}', tetapi struktur berbeda pada: ${mismatches.join(", ")} — wajib review PO, tidak dihapus otomatis.`);
    }
  } else if (a.trialMarkedAt && (a.trialSource === "ADMIN_NO_RECORDS" || a.trialSource === "PO_AUTHORIZATION")) {
    classification = "VERIFIED_TRIAL_ACTIVITY";
    reasons.push(`Ditandai eksplisit pada record kegiatan sebagai uji coba (${a.trialSource}).`);
  } else {
    const looksManualUat =
      /\b(uat|sintetis|simulasi|uji coba)\b/i.test(a.name) &&
      (a.hasActivitySeedAudit || a.syntheticRosterRatio >= 0.9 || a.syntheticNipRatio >= 0.9 || /sintetis/i.test(a.organizerName ?? ""));
    if (looksManualUat) {
      classification = "CANDIDATE_MANUAL_UAT";
      reasons.push("Indikasi kegiatan uji manual PO berdasarkan penamaan + provenance kegiatan terkait; wajib konfirmasi manual PO (tidak pernah dihapus otomatis).");
    } else {
      classification = "ACTUAL_OR_UNCLASSIFIED";
      reasons.push("Tidak memiliki provenance seed/trial spesifik kegiatan — dilindungi fail-closed sebagai data aktual / belum terklasifikasi (dilarang dihapus otomatis).");
    }
  }

  const cleanupPath = determineCleanupPath(a, classification);
  return { ...a, classification, matchedFixtureKey, cleanupPath, reasons };
}

export function determineCleanupPath(a: ActivityProbe, cls: ActivityClassification): CleanupPath {
  if (cls === "ACTUAL_OR_UNCLASSIFIED") return "PROTECTED_DO_NOT_DELETE";
  if (cls === "CANDIDATE_MANUAL_UAT") return "MANUAL_PO_REVIEW_REQUIRED";
  if (a.status === "FINAL" || a.archiveVersionCount > 0) return "BLOCKED_BY_IMMUTABLE_ARCHIVE_USE_DB_REPLACEMENT";
  if (a.status === "DRAF" && a.totalAttendanceCount === 0) return "HARD_DELETE_DRAFT_EXISTING";
  if (a.activeAttendanceCount === 0 && a.totalAttendanceCount === 0) return "LOGICAL_TOMBSTONE_EXISTING";
  return "BLOCKED_BY_ACTIVE_RECORDS_USE_DB_REPLACEMENT";
}

export type CleanupDryRunReport = {
  mode: "local-test" | "cloud-staging";
  readOnlyVerified: true;
  target: { database: string; host: string; port: number };
  generatedAt: string;
  activities: {
    total: number;
    verifiedSeedFixtures: number;
    verifiedTrialActivities: number;
    candidateManualUat: number;
    actualOrUnclassified: number;
    byCleanupPath: Record<CleanupPath, number>;
    items: ClassifiedActivity[];
  };
  relationsInventory: {
    rosterEntries: number;
    qrTokens: number;
    attendanceActive: number;
    attendanceVoided: number;
    attendanceVoids: number;
    signatures: number;
    seminarKitItems: number;
    seminarKitVersions: number;
    seminarKitAttendanceItems: number;
    checkinForms: number;
    finalizationJobs: number;
    finalizationStaging: number;
    snapshotArchiveVersions: number;
    binaryArchiveVersions: number;
    binaryArchiveDocs: number;
    binaryArchiveBlobs: number;
    masterPersonsInternal: number;
    masterPersonsExternal: number;
    masterWorkUnits: number;
    masterOrganizers: number;
    auditLogTotal: number;
    auditLogSeedVolume: number;
    activityLogCleanups: number;
    activityLogHidden: number;
    importBatches: number;
    importRows: number;
    adminAccountsActive: number;
  };
  preservedEntities: string[];
  recommendedStrategy: "LOGICAL_CLEANUP_SUFFICIENT" | "FRESH_DATABASE_REPLACEMENT_RECOMMENDED" | "STOP_UNCLASSIFIED_DATA_PRESENT";
  exitCriteria: string[];
};

async function collectInventory(c: Client, mode: "local-test" | "cloud-staging", target: { database: string; host: string; port: number }): Promise<CleanupDryRunReport> {
  const actRows = (
    await c.query(`
      SELECT
        a.id, a.name, a.kind, cat.code AS category_code, a.activity_form, a.status,
        a.deleted_at, a.trial_marked_at, a.trial_source, a.location, a.organizer_name,
        COALESCE((SELECT array_agg(af.form_type::text ORDER BY af.form_type) FROM attendance_form af WHERE af.activity_id = a.id AND af.enabled = true), ARRAY[]::text[]) AS enabled_forms,
        (SELECT count(*)::int FROM session s WHERE s.activity_id = a.id AND s.aux_form_id IS NULL AND s.status = 'ACTIVE') AS learning_sessions,
        COALESCE((SELECT array_agg(af.form_type::text ORDER BY af.form_type) FROM session s JOIN attendance_form af ON af.id = s.aux_form_id WHERE s.activity_id = a.id AND s.aux_form_id IS NOT NULL AND s.status = 'ACTIVE'), ARRAY[]::text[]) AS aux_windows,
        (SELECT count(*)::int FROM roster_entry re WHERE re.activity_id = a.id AND re.status = 'ACTIVE') AS roster_count,
        (SELECT count(*)::int FROM attendance_record ar WHERE ar.activity_id = a.id AND ar.status = 'ACTIVE') AS active_att,
        (SELECT count(*)::int FROM attendance_record ar WHERE ar.activity_id = a.id) AS total_att,
        (SELECT count(*)::int FROM document_archive_version dav WHERE dav.activity_id = a.id) AS archive_versions,
        (SELECT count(*)::int FROM document_archive_version dav WHERE dav.activity_id = a.id AND dav.manifest->>'archiveMode' = 'snapshot') AS snapshot_archives,
        (SELECT count(*)::int FROM document_archive da WHERE da.activity_id = a.id) AS binary_archives,
        EXISTS(SELECT 1 FROM audit_log al WHERE al.activity_id = a.id AND al.request_id = 'm4-fixture') AS has_act_seed_audit,
        EXISTS(SELECT 1 FROM audit_log al WHERE al.activity_id = a.id AND al.request_id LIKE 'seed-volume-v1-%') AS has_seed_vol,
        COALESCE((
          SELECT CASE WHEN count(*) = 0 THEN 0
                 ELSE (count(*) FILTER (
                   WHERE (re.origin = 'MANUAL' AND re.person_kind = 'EXTERNAL' AND re.snap_unit_name = 'Instansi Fiktif' AND re.snap_name ~ '^(Peserta|Pengajar|Narasumber) Sintetis [0-9]+$')
                      OR (re.snap_nip IS NOT NULL AND re.snap_nip ~ '^(19[7-9][0-9]0[1-9]0[1-9]2099|9999)')
                 )::float / count(*)::float) END
          FROM roster_entry re WHERE re.activity_id = a.id AND re.status = 'ACTIVE'
        ), 0) AS synth_roster_ratio,
        COALESCE((
          SELECT CASE WHEN count(*) FILTER (WHERE re.snap_nip IS NOT NULL) = 0 THEN 0
                 ELSE (count(*) FILTER (WHERE re.snap_nip ~ '^(19[7-9][0-9]0[1-9]0[1-9]2099|9999)')::float / count(*) FILTER (WHERE re.snap_nip IS NOT NULL)::float) END
          FROM roster_entry re WHERE re.activity_id = a.id
        ), 0) AS synth_nip_ratio
      FROM activity a
      JOIN activity_category cat ON cat.id = a.category_id
      ORDER BY a.created_at ASC
    `)
  ).rows;

  const classified: ClassifiedActivity[] = actRows.map((r) =>
    classifyActivity({
      id: r.id,
      name: r.name,
      kind: r.kind,
      categoryCode: r.category_code,
      activityForm: r.activity_form,
      status: r.status,
      deletedAt: r.deleted_at ? new Date(r.deleted_at).toISOString() : null,
      trialMarkedAt: r.trial_marked_at ? new Date(r.trial_marked_at).toISOString() : null,
      trialSource: r.trial_source,
      location: r.location ?? null,
      organizerName: r.organizer_name,
      enabledForms: r.enabled_forms ?? [],
      learningSessions: Number(r.learning_sessions ?? 0),
      auxWindows: r.aux_windows ?? [],
      rosterCount: Number(r.roster_count ?? 0),
      activeAttendanceCount: Number(r.active_att ?? 0),
      totalAttendanceCount: Number(r.total_att ?? 0),
      archiveVersionCount: Number(r.archive_versions ?? 0),
      snapshotArchiveCount: Number(r.snapshot_archives ?? 0),
      binaryArchiveCount: Number(r.binary_archives ?? 0),
      hasActivitySeedAudit: Boolean(r.has_act_seed_audit),
      hasSeedVolumeAudit: Boolean(r.has_seed_vol),
      syntheticRosterRatio: Number(r.synth_roster_ratio ?? 0),
      syntheticNipRatio: Number(r.synth_nip_ratio ?? 0),
    }),
  );

  const count = async (sql: string) => Number((await c.query(sql)).rows[0]?.n ?? 0);
  const relationsInventory = {
    rosterEntries: await count("SELECT count(*)::int AS n FROM roster_entry"),
    qrTokens: await count("SELECT count(*)::int AS n FROM attendance_form"),
    attendanceActive: await count("SELECT count(*)::int AS n FROM attendance_record WHERE status = 'ACTIVE'"),
    attendanceVoided: await count("SELECT count(*)::int AS n FROM attendance_record WHERE status = 'VOIDED'"),
    attendanceVoids: await count("SELECT count(*)::int AS n FROM attendance_void"),
    signatures: await count("SELECT count(*)::int AS n FROM attendance_signature"),
    seminarKitItems: await count("SELECT count(*)::int AS n FROM kit_item"),
    seminarKitVersions: await count("SELECT count(*)::int AS n FROM kit_version"),
    seminarKitAttendanceItems: await count("SELECT count(*)::int AS n FROM attendance_kit_item"),
    checkinForms: await count("SELECT count(*)::int AS n FROM attendance_form WHERE form_type = 'CHECKIN'"),
    finalizationJobs: await count("SELECT count(*)::int AS n FROM finalization_job"),
    finalizationStaging: await count("SELECT count(*)::int AS n FROM finalization_staging"),
    snapshotArchiveVersions: await count("SELECT count(*)::int AS n FROM document_archive_version WHERE manifest->>'archiveMode' = 'snapshot'"),
    binaryArchiveVersions: await count("SELECT count(*)::int AS n FROM document_archive_version WHERE COALESCE(manifest->>'archiveMode', 'binary') <> 'snapshot'"),
    binaryArchiveDocs: await count("SELECT count(*)::int AS n FROM document_archive"),
    binaryArchiveBlobs: await count("SELECT count(*)::int AS n FROM document_archive_blob"),
    masterPersonsInternal: await count("SELECT count(*)::int AS n FROM person WHERE kind = 'INTERNAL' AND status = 'ACTIVE'"),
    masterPersonsExternal: await count("SELECT count(*)::int AS n FROM person WHERE kind = 'EXTERNAL' AND status = 'ACTIVE'"),
    masterWorkUnits: await count("SELECT count(*)::int AS n FROM work_unit"),
    masterOrganizers: await count("SELECT count(*)::int AS n FROM organizer_unit"),
    auditLogTotal: await count("SELECT count(*)::int AS n FROM audit_log"),
    auditLogSeedVolume: await count("SELECT count(*)::int AS n FROM audit_log WHERE request_id LIKE 'seed-volume-v1-%'"),
    activityLogCleanups: await count("SELECT count(*)::int AS n FROM activity_log_cleanup"),
    activityLogHidden: await count("SELECT count(*)::int AS n FROM activity_log_hidden"),
    importBatches: await count("SELECT count(*)::int AS n FROM import_batch"),
    importRows: await count("SELECT count(*)::int AS n FROM import_row"),
    adminAccountsActive: await count("SELECT count(*)::int AS n FROM admin_account WHERE is_active = true"),
  };

  const byCleanupPath: Record<CleanupPath, number> = {
    PROTECTED_DO_NOT_DELETE: 0,
    MANUAL_PO_REVIEW_REQUIRED: 0,
    HARD_DELETE_DRAFT_EXISTING: 0,
    LOGICAL_TOMBSTONE_EXISTING: 0,
    BLOCKED_BY_ACTIVE_RECORDS_USE_DB_REPLACEMENT: 0,
    BLOCKED_BY_IMMUTABLE_ARCHIVE_USE_DB_REPLACEMENT: 0,
  };
  for (const it of classified) byCleanupPath[it.cleanupPath]++;

  const actualOrUnclassified = classified.filter((x) => x.classification === "ACTUAL_OR_UNCLASSIFIED").length;
  const needsDbReplacement =
    byCleanupPath.BLOCKED_BY_IMMUTABLE_ARCHIVE_USE_DB_REPLACEMENT > 0 ||
    byCleanupPath.BLOCKED_BY_ACTIVE_RECORDS_USE_DB_REPLACEMENT > 0 ||
    relationsInventory.snapshotArchiveVersions > 0 ||
    relationsInventory.binaryArchiveVersions > 0 ||
    relationsInventory.attendanceActive > 0 ||
    relationsInventory.auditLogSeedVolume > 0;

  const recommendedStrategy =
    actualOrUnclassified > 0
      ? "STOP_UNCLASSIFIED_DATA_PRESENT"
      : needsDbReplacement
        ? "FRESH_DATABASE_REPLACEMENT_RECOMMENDED"
        : "LOGICAL_CLEANUP_SUFFICIENT";

  return {
    mode,
    readOnlyVerified: true,
    target,
    generatedAt: new Date().toISOString(),
    activities: {
      total: classified.length,
      verifiedSeedFixtures: classified.filter((x) => x.classification === "VERIFIED_SEED_FIXTURE").length,
      verifiedTrialActivities: classified.filter((x) => x.classification === "VERIFIED_TRIAL_ACTIVITY").length,
      candidateManualUat: classified.filter((x) => x.classification === "CANDIDATE_MANUAL_UAT").length,
      actualOrUnclassified,
      byCleanupPath,
      items: classified,
    },
    relationsInventory,
    preservedEntities: [
      "admin_account (akun administrator aktif)",
      "activity_category (kategori sistem baku)",
      "retention_policy_version (kebijakan retensi)",
      "organizer_unit / work_unit / person HANYA bila klasifikasi & otorisasi penggunaannya dikonfirmasi PO",
    ],
    recommendedStrategy,
    exitCriteria: [
      "Database resmi baru benar-benar kosong (fresh empty database, BUKAN clone dari staging) sebelum migrasi resmi dijalankan",
      "0 kegiatan sintetis / uji coba tampil di Daftar Kegiatan, Dashboard, Monitoring, Tab Dokumen, maupun Tab Arsip",
      "0 catatan kehadiran, tanda tangan, atau log volume audit sintetis (seed-volume-v1-*) tersisa pada database target resmi",
      "1 akun administrator aktif dapat login normal dengan startup preflight OK dan privilege least-privilege absen_runtime terverifikasi",
      "Backup pra-cutover telah lulus restore test aktual ke database terisolasi (bukan sekadar pg_restore --list)",
      "Kapasitas & kuota paket gratis (Neon Free & Netlify Free) telah diverifikasi PO sebelum provisioning",
      "Priority Zero (Neon Singapura) dan otorisasi penggunaan data aktual tetap OPEN hingga disetujui resmi sebelum data pegawai aktual masuk",
    ],
  };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--local-test")) {
    const t = parseLocalTarget(process.env.TEST_DATABASE_URL, "TEST_DATABASE_URL");
    assertResetAllowed(t.database);
    const clusterId = readLocalClusterId(process.cwd());
    const c = new Client({ host: t.host, port: t.port, database: t.database, user: t.user, password: t.password, application_name: "absen-cleanup-dryrun" });
    await c.connect();
    try {
      await c.query("SET default_transaction_read_only = on");
      assertIdentity((await c.query(IDENTITY_SQL)).rows[0] as never, t, clusterId);
      const report = await collectInventory(c, "local-test", { database: t.database, host: t.host, port: t.port });
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } finally {
      await c.end();
    }
    return;
  }

  if (args.includes("--cloud-staging")) {
    const t = resolveCloudTarget(process.env);
    if (!confirmationOk(t, args)) {
      throw new Error(`Menolak: tambahkan argumen --konfirmasi=${t.database}@${t.host}`);
    }
    const c = await connectCloud(t, true); // readOnly = true wajib!
    try {
      const report = await collectInventory(c, "cloud-staging", { database: t.database, host: t.host, port: t.port });
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } finally {
      await c.end();
    }
    return;
  }

  console.error("Gunakan --local-test (absen_test lokal) atau --cloud-staging --konfirmasi=<db>@<host> (read-only).");
  process.exit(2);
}

if (process.argv[1] && /synthetic-cleanup-dryrun\.ts$/.test(process.argv[1])) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
