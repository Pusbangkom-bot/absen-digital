/**
 * M8 (RSK-82) — versi skema yang DIHARAPKAN build ini. Disinkronkan dengan folder `prisma/migrations` dan dijaga oleh
 * uji unit `tests/unit/m8-preflight.test.ts` (uji gagal bila migrasi ditambah tanpa memperbarui daftar ini).
 * Startup preflight membandingkan daftar ini dengan `_prisma_migrations` sebelum server dianggap siap.
 */
export const EXPECTED_MIGRATIONS = [
  "20261201122729_m1_init",
  "20261202080000_m2_master_data",
  "20261203010000_m2_closeout_nip",
  "20261203100000_m3_activity_management",
  "20261204100000_m4_attendance_engine",
  "20261205100000_m5_activity_tombstone",
  "20261206100000_m6_session_gate_history",
  "20261207090000_m61_form_types",
  "20261207090100_m61_training_admin",
  "20261207090200_m61_void_trigger_generated",
  "20261208090000_m61_trial_document_cleanup",
  "20261209090000_m7_finalization_archive_correction",
  "20261211090000_m8_simplification_hardening",
  "20261213090000_m8c_activity_log_visibility",
  "20261214090000_m941_narasumber_form_type",
  "20261214090100_m941_fgd_narasumber_constraints",
  "20261215090000_m95_generalize_narasumber_rapat",
] as const;

/** Tabel/kolom yang wajib ada agar layanan & pelaksana job dapat berjalan (pemeriksaan struktur ringan). */
export const REQUIRED_COLUMNS: ReadonlyArray<readonly [table: string, column: string]> = [
  ["activity", "activity_form"],
  ["activity_category", "legacy_target_code"],
  ["finalization_job", "lease_owner"],
  ["finalization_staging", "codec"],
  ["document_archive_blob", "codec"],
  ["correction_grant", "token_sha256"],
  ["attendance_record", "status"],
  ["audit_log", "action"],
  ["activity_log_hidden", "audit_log_id"],
  ["activity_log_cleanup", "request_key"],
];
