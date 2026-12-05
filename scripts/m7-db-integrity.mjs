/**
 * M7 — pemeriksaan integritas basis data (READ-ONLY). Pemakaian: node scripts/m7-db-integrity.mjs <nama_db> [...]
 * Memeriksa: constraint tervalidasi, trigger pelindung aktif, FK tanpa CASCADE pada tabel bukti, arsip (SHA-256 & ukuran
 * blob = metadata, versi lengkap), invarian FINAL ⇔ versi arsip, satu job aktif per kegiatan, staging yatim,
 * grant terpakai ⇔ catatan, catatan ACTIVE unik per (form, sesi, entri); M8 Closeout: invarian Riwayat Aktivitas. Tidak menulis apa pun.
 */
import "dotenv/config";
import pg from "pg";
const base = new URL(process.env.DATABASE_URL);
const checks = {
  constraintsNotValidated: `SELECT count(*)::int n FROM pg_constraint c JOIN pg_namespace s ON s.oid = c.connamespace WHERE s.nspname = 'public' AND NOT c.convalidated`,
  userTriggersDisabled: `SELECT count(*)::int n FROM pg_trigger t JOIN pg_class r ON r.oid = t.tgrelid JOIN pg_namespace s ON s.oid = r.relnamespace WHERE s.nspname = 'public' AND NOT t.tgisinternal AND t.tgenabled = 'D'`,
  evidenceFkCascade: `SELECT count(*)::int n FROM pg_constraint c WHERE c.contype = 'f' AND c.confdeltype = 'c' AND c.conrelid::regclass::text IN ('attendance_record','attendance_signature','attendance_void','attendance_kit_item','document_archive','document_archive_blob','document_archive_version','correction_grant','other_identity_resolution','retention_hold_event','audit_log')`,
  // M8: raw → SHA/ukuran byte tersimpan = asli; gzip → SHA/ukuran byte tersimpan = stored_* (SHA asli diverifikasi saat unduh/skrip arsip).
  archiveHashMismatch: `SELECT count(*)::int n FROM document_archive a JOIN document_archive_blob b ON b.archive_id = a.id WHERE CASE WHEN COALESCE(to_jsonb(b) ->> 'codec', 'raw') = 'raw' THEN encode(sha256(b.pdf), 'hex') <> a.sha256 OR octet_length(b.pdf) <> a.byte_size ELSE encode(sha256(b.pdf), 'hex') <> (to_jsonb(b) ->> 'stored_sha256') OR octet_length(b.pdf)::text <> (to_jsonb(b) ->> 'stored_size') END`,
  archiveWithoutBlob: `SELECT count(*)::int n FROM document_archive a LEFT JOIN document_archive_blob b ON b.archive_id = a.id WHERE b.archive_id IS NULL`,
  versionDocCountMismatch: `SELECT count(*)::int n FROM document_archive_version v WHERE v.doc_count <> (SELECT count(*) FROM document_archive a WHERE a.version_id = v.id)`,
  finalWithoutArchive: `SELECT count(*)::int n FROM activity a WHERE a.status = 'FINAL' AND NOT EXISTS (SELECT 1 FROM document_archive_version v WHERE v.activity_id = a.id AND v.version_no = a.final_version_no)`,
  finalTrialOrCleared: `SELECT count(*)::int n FROM activity WHERE status = 'FINAL' AND (trial_marked_at IS NOT NULL OR documents_cleared_at IS NOT NULL OR deleted_at IS NOT NULL)`,
  multipleActiveJobs: `SELECT count(*)::int n FROM (SELECT activity_id FROM finalization_job WHERE status IN ('QUEUED','RUNNING','VERIFYING') GROUP BY 1 HAVING count(*) > 1) x`,
  stagingOfInactiveJobs: `SELECT count(*)::int n FROM finalization_staging s JOIN finalization_job j ON j.id = s.job_id WHERE j.status NOT IN ('QUEUED','RUNNING','VERIFYING')`,
  succeededWithoutVersion: `SELECT count(*)::int n FROM finalization_job WHERE status = 'SUCCEEDED' AND archive_version_id IS NULL`,
  usedGrantWithoutRecord: `SELECT count(*)::int n FROM correction_grant g WHERE g.used_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM attendance_record r WHERE r.id = g.used_record_id AND r.correction_grant_id = g.id)`,
  grantUsedAndRevoked: `SELECT count(*)::int n FROM correction_grant WHERE used_at IS NOT NULL AND revoked_at IS NOT NULL`,
  // M8 Closeout: Riwayat Aktivitas — penanda tersembunyi tidak merujuk peristiwa terlindungi; jurnal = jumlah penanda; trigger ada.
  hiddenProtectedEvents: `SELECT count(*)::int n FROM activity_log_hidden h JOIN audit_log a ON a.id = h.audit_log_id WHERE a.action LIKE 'activity\_log.%' OR a.action IN ('archive.integrity_failed','retention.hold.place','retention.hold.release','retention.policy.version') OR a.actor_kind NOT IN ('ADMIN','SYSTEM')`,
  cleanupCountMismatch: `SELECT count(*)::int n FROM activity_log_cleanup c WHERE c.hidden_count <> (SELECT count(*) FROM activity_log_hidden h WHERE h.cleanup_id = c.id)`,
  cleanupWithoutAudit: `SELECT count(*)::int n FROM activity_log_cleanup c WHERE NOT EXISTS (SELECT 1 FROM audit_log a WHERE a.action = 'activity_log.cleanup' AND a.entity_id = c.id::text)`,
  visibilityTriggersMissing: `SELECT (5 - (SELECT count(*) FROM pg_trigger t JOIN pg_class r ON r.oid = t.tgrelid WHERE NOT t.tgisinternal AND t.tgenabled <> 'D' AND r.relname IN ('activity_log_cleanup','activity_log_hidden')))::int n FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM activity_log_cleanup LIMIT 0) OR true`,
  duplicateActiveRecords: `SELECT count(*)::int n FROM (SELECT form_id, session_id, roster_entry_id FROM attendance_record WHERE status = 'ACTIVE' GROUP BY 1,2,3 HAVING count(*) > 1) x`,
  voidedWithoutVoidRow: `SELECT count(*)::int n FROM attendance_record r WHERE r.status = 'VOIDED' AND NOT EXISTS (SELECT 1 FROM attendance_void v WHERE v.record_id = r.id)`,
  recordsWithoutSignature: `SELECT count(*)::int n FROM attendance_record r WHERE NOT EXISTS (SELECT 1 FROM attendance_signature s WHERE s.id = r.signature_id)`,
};
const out = {};
for (const d of process.argv.slice(2)) {
  const u = new URL(base); u.pathname = "/" + d;
  const c = new pg.Client({ connectionString: u.toString() });
  await c.connect();
  await c.query("SET default_transaction_read_only = on");
  const has = new Set((await c.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`)).rows.map((r) => r.tablename));
  const r = {};
  for (const [k, q] of Object.entries(checks)) {
    const needs = [...q.matchAll(/(?:FROM|JOIN)\s+([a-z_]+)/g)].map((m) => m[1]).find((t) => !t.startsWith("pg_") && !has.has(t));
    if (needs) { r[k] = "N/A (tabel belum ada pada skema ini)"; continue; }
    r[k] = (await c.query(q)).rows[0].n;
  }
  r.archives = has.has("document_archive") ? (await c.query(`SELECT count(*)::int n FROM document_archive`)).rows[0].n : "N/A";
  r.ok = Object.entries(r).filter(([k]) => k !== "archives").every(([, v]) => v === 0 || String(v).startsWith("N/A"));
  out[d] = r;
  await c.end();
}
process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
