-- ───────────────────────────────────────────────────────────────────────────
-- M8 Closeout — Pembersihan tampilan Riwayat Aktivitas (penghapusan LOGIS dari daftar operasional).
-- `audit_log` TIDAK diubah: tidak ada UPDATE/DELETE, trigger append-only tetap, sequence tidak direset.
-- Dua tabel baru, keduanya APPEND-ONLY:
--   activity_log_cleanup  = jurnal tindakan pembersihan (cakupan, alasan, cutoff, jumlah, sesi admin, waktu DB)
--   activity_log_hidden   = penanda "disembunyikan dari daftar" per baris audit (FK RESTRICT ke audit_log)
-- Peristiwa audit TERLINDUNGI tidak dapat disembunyikan (ditegakkan trigger DB): catatan tindakan pembersihan itu
-- sendiri, kegagalan keutuhan arsip, penahanan pemusnahan & kebijakan retensi, serta peristiwa non-admin.
-- ───────────────────────────────────────────────────────────────────────────

CREATE TABLE "activity_log_cleanup" (
    "id" UUID NOT NULL,
    "request_key" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp(),
    "actor_session_id" UUID,
    "scope" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "cutoff_audit_id" BIGINT,
    "filter" JSONB,
    "hidden_count" INTEGER NOT NULL,

    CONSTRAINT "activity_log_cleanup_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "activity_log_cleanup_scope_check" CHECK ("scope" IN ('SELECTED', 'FILTER', 'ALL')),
    CONSTRAINT "activity_log_cleanup_reason_check" CHECK (char_length(btrim("reason")) BETWEEN 3 AND 500),
    CONSTRAINT "activity_log_cleanup_count_check" CHECK ("hidden_count" >= 0),
    CONSTRAINT "activity_log_cleanup_cutoff_check" CHECK ("scope" = 'SELECTED' OR "cutoff_audit_id" IS NOT NULL)
);

CREATE UNIQUE INDEX "activity_log_cleanup_request_key_key" ON "activity_log_cleanup"("request_key");
CREATE INDEX "activity_log_cleanup_created_at_idx" ON "activity_log_cleanup"("created_at");

CREATE TABLE "activity_log_hidden" (
    "audit_log_id" BIGINT NOT NULL,
    "cleanup_id" UUID NOT NULL,

    CONSTRAINT "activity_log_hidden_pkey" PRIMARY KEY ("audit_log_id")
);

CREATE INDEX "activity_log_hidden_cleanup_id_idx" ON "activity_log_hidden"("cleanup_id");

ALTER TABLE "activity_log_hidden" ADD CONSTRAINT "activity_log_hidden_audit_log_id_fkey" FOREIGN KEY ("audit_log_id") REFERENCES "audit_log"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "activity_log_hidden" ADD CONSTRAINT "activity_log_hidden_cleanup_id_fkey" FOREIGN KEY ("cleanup_id") REFERENCES "activity_log_cleanup"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Append-only: UPDATE/DELETE/TRUNCATE ditolak untuk kedua tabel.
CREATE FUNCTION "activity_log_visibility_reject_mutation"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Riwayat pembersihan bersifat append-only (operasi % ditolak)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER "activity_log_cleanup_append_only" BEFORE UPDATE OR DELETE ON "activity_log_cleanup"
  FOR EACH ROW EXECUTE FUNCTION "activity_log_visibility_reject_mutation"();
CREATE TRIGGER "activity_log_cleanup_no_truncate" BEFORE TRUNCATE ON "activity_log_cleanup"
  FOR EACH STATEMENT EXECUTE FUNCTION "activity_log_visibility_reject_mutation"();
CREATE TRIGGER "activity_log_hidden_append_only" BEFORE UPDATE OR DELETE ON "activity_log_hidden"
  FOR EACH ROW EXECUTE FUNCTION "activity_log_visibility_reject_mutation"();
CREATE TRIGGER "activity_log_hidden_no_truncate" BEFORE TRUNCATE ON "activity_log_hidden"
  FOR EACH STATEMENT EXECUTE FUNCTION "activity_log_visibility_reject_mutation"();

-- Peristiwa terlindungi tidak dapat disembunyikan (lapisan audit yang tidak dapat dipadamkan pembersihan normal).
CREATE FUNCTION "activity_log_hidden_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  a TEXT;
  k TEXT;
BEGIN
  SELECT "action", "actor_kind"::text INTO a, k FROM "audit_log" WHERE "id" = NEW."audit_log_id";
  IF a IS NULL THEN
    RAISE EXCEPTION 'Catatan audit tidak ditemukan' USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF k NOT IN ('ADMIN', 'SYSTEM')
     OR a LIKE 'activity\_log.%'
     OR a IN ('archive.integrity_failed', 'retention.hold.place', 'retention.hold.release', 'retention.policy.version') THEN
    RAISE EXCEPTION 'Catatan audit terlindungi tidak dapat disembunyikan' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "activity_log_hidden_protected" BEFORE INSERT ON "activity_log_hidden"
  FOR EACH ROW EXECUTE FUNCTION "activity_log_hidden_guard"();
