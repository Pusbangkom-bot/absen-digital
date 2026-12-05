-- M7 — Finalization, Archive & Correction (Master Prompt M7 + lampiran UI/UX).
-- NON-DESTRUKTIF: hanya tabel/kolom/indeks/CHECK/trigger baru. Tidak ada data yang diubah/dihapus; trigger
-- perlindungan lama tidak dinonaktifkan. Bukti kehadiran tetap append-only.

-- ── 1. Penanda versi final pada kegiatan ────────────────────────────────────────────────────────────
ALTER TABLE "activity" ADD COLUMN "final_version_no" INTEGER;
ALTER TABLE "activity" ADD CONSTRAINT "activity_final_state" CHECK (
  "status" <> 'FINAL' OR ("trial_marked_at" IS NULL AND "documents_cleared_at" IS NULL AND "final_version_no" IS NOT NULL AND "deleted_at" IS NULL)
);

-- ── 2. Job finalisasi persisten (lease/fencing) & staging privat sementara ──────────────────────────
CREATE TYPE "FinalizationJobStatus" AS ENUM ('QUEUED', 'RUNNING', 'VERIFYING', 'SUCCEEDED', 'FAILED', 'CANCELLED');

CREATE TABLE "finalization_job" (
  "id" UUID NOT NULL,
  "activity_id" UUID NOT NULL,
  "request_key" UUID NOT NULL,
  "status" "FinalizationJobStatus" NOT NULL DEFAULT 'QUEUED',
  "reason" TEXT NOT NULL,
  "requested_by_session" UUID,
  "requested_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "source_fingerprint" TEXT NOT NULL,
  "docs_total" INTEGER NOT NULL,
  "docs_done" INTEGER NOT NULL DEFAULT 0,
  "steps" JSONB NOT NULL DEFAULT '[]',
  "attempt" INTEGER NOT NULL DEFAULT 0,
  "lease_owner" TEXT,
  "lease_expires_at" TIMESTAMPTZ(6),
  "heartbeat_at" TIMESTAMPTZ(6),
  "cancel_requested_at" TIMESTAMPTZ(6),
  "started_at" TIMESTAMPTZ(6),
  "finished_at" TIMESTAMPTZ(6),
  "error_code" TEXT,
  "error_message" TEXT,
  "archive_version_id" UUID,
  CONSTRAINT "finalization_job_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "finalization_job_activity_fkey" FOREIGN KEY ("activity_id") REFERENCES "activity"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "finalization_job_reason" CHECK (char_length("reason") BETWEEN 3 AND 500),
  CONSTRAINT "finalization_job_docs" CHECK ("docs_total" BETWEEN 2 AND 8 AND "docs_done" BETWEEN 0 AND "docs_total")
);
CREATE UNIQUE INDEX "finalization_job_request_key" ON "finalization_job" ("request_key");
-- Satu job aktif per kegiatan (idempotensi klik ganda + pagar perubahan).
CREATE UNIQUE INDEX "finalization_job_one_active" ON "finalization_job" ("activity_id") WHERE "status" IN ('QUEUED', 'RUNNING', 'VERIFYING');
CREATE INDEX "finalization_job_activity_requested" ON "finalization_job" ("activity_id", "requested_at" DESC);
CREATE INDEX "finalization_job_claim" ON "finalization_job" ("status", "lease_expires_at") WHERE "status" IN ('QUEUED', 'RUNNING', 'VERIFYING');

-- Staging: hasil sementara job yang belum commit (boleh dihapus saat gagal/batal; BUKAN arsip).
CREATE TABLE "finalization_staging" (
  "job_id" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "orientation" TEXT NOT NULL,
  "pdf" BYTEA NOT NULL,
  "sha256" CHAR(64) NOT NULL,
  "byte_size" INTEGER NOT NULL,
  "page_count" INTEGER NOT NULL,
  "row_count" INTEGER NOT NULL,
  "signature_count" INTEGER NOT NULL,
  "render_ms" INTEGER NOT NULL,
  CONSTRAINT "finalization_staging_pkey" PRIMARY KEY ("job_id", "kind", "orientation"),
  CONSTRAINT "finalization_staging_job_fkey" FOREIGN KEY ("job_id") REFERENCES "finalization_job"("id") ON DELETE CASCADE ON UPDATE RESTRICT
);
ALTER TABLE "finalization_staging" ALTER COLUMN "pdf" SET STORAGE EXTERNAL; -- PDF sudah terkompresi

-- ── 3. Arsip final privat berversi (immutable) ──────────────────────────────────────────────────────
CREATE TABLE "document_archive_version" (
  "id" UUID NOT NULL,
  "activity_id" UUID NOT NULL,
  "version_no" INTEGER NOT NULL,
  "job_id" UUID NOT NULL,
  "finalized_at" TIMESTAMPTZ(6) NOT NULL,
  "finalized_by_session" UUID,
  "reason" TEXT NOT NULL,
  "snapshot_at" TIMESTAMPTZ(6) NOT NULL,
  "source_fingerprint" TEXT NOT NULL,
  "doc_count" INTEGER NOT NULL,
  "manifest" JSONB NOT NULL,
  "manifest_sha256" CHAR(64) NOT NULL,
  CONSTRAINT "document_archive_version_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "document_archive_version_activity_fkey" FOREIGN KEY ("activity_id") REFERENCES "activity"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "document_archive_version_job_fkey" FOREIGN KEY ("job_id") REFERENCES "finalization_job"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "document_archive_version_no" CHECK ("version_no" >= 1),
  CONSTRAINT "document_archive_version_docs" CHECK ("doc_count" BETWEEN 2 AND 8)
);
CREATE UNIQUE INDEX "document_archive_version_activity_no" ON "document_archive_version" ("activity_id", "version_no");
CREATE UNIQUE INDEX "document_archive_version_job" ON "document_archive_version" ("job_id");
ALTER TABLE "finalization_job" ADD CONSTRAINT "finalization_job_archive_fkey" FOREIGN KEY ("archive_version_id") REFERENCES "document_archive_version"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE TABLE "document_archive" (
  "id" UUID NOT NULL,
  "version_id" UUID NOT NULL,
  "activity_id" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "orientation" TEXT NOT NULL,
  "sha256" CHAR(64) NOT NULL,
  "byte_size" INTEGER NOT NULL,
  "page_count" INTEGER NOT NULL,
  "row_count" INTEGER NOT NULL,
  "signature_count" INTEGER NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "document_archive_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "document_archive_version_fkey" FOREIGN KEY ("version_id") REFERENCES "document_archive_version"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "document_archive_activity_fkey" FOREIGN KEY ("activity_id") REFERENCES "activity"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "document_archive_kind" CHECK ("kind" IN ('PESERTA', 'PENGAJAR', 'UMUM', 'SEMINAR_KIT', 'CHECKIN')),
  CONSTRAINT "document_archive_orientation" CHECK ("orientation" IN ('portrait', 'landscape')),
  CONSTRAINT "document_archive_size" CHECK ("byte_size" > 0 AND "page_count" > 0)
);
CREATE UNIQUE INDEX "document_archive_version_kind_orientation" ON "document_archive" ("version_id", "kind", "orientation");
CREATE INDEX "document_archive_activity" ON "document_archive" ("activity_id", "kind", "orientation");

-- Byte terpisah dari metadata (daftar tidak pernah memuat blob).
CREATE TABLE "document_archive_blob" (
  "archive_id" UUID NOT NULL,
  "pdf" BYTEA NOT NULL,
  CONSTRAINT "document_archive_blob_pkey" PRIMARY KEY ("archive_id"),
  CONSTRAINT "document_archive_blob_archive_fkey" FOREIGN KEY ("archive_id") REFERENCES "document_archive"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
ALTER TABLE "document_archive_blob" ALTER COLUMN "pdf" SET STORAGE EXTERNAL;

CREATE FUNCTION "m7_reject_mutation"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% bersifat immutable/append-only', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;
CREATE TRIGGER "document_archive_version_immutable" BEFORE UPDATE OR DELETE ON "document_archive_version" FOR EACH ROW EXECUTE FUNCTION "m7_reject_mutation"();
CREATE TRIGGER "document_archive_immutable" BEFORE UPDATE OR DELETE ON "document_archive" FOR EACH ROW EXECUTE FUNCTION "m7_reject_mutation"();
CREATE TRIGGER "document_archive_blob_immutable" BEFORE UPDATE OR DELETE ON "document_archive_blob" FOR EACH ROW EXECUTE FUNCTION "m7_reject_mutation"();
CREATE TRIGGER "document_archive_version_no_truncate" BEFORE TRUNCATE ON "document_archive_version" FOR EACH STATEMENT EXECUTE FUNCTION "m7_reject_mutation"();
CREATE TRIGGER "document_archive_no_truncate" BEFORE TRUNCATE ON "document_archive" FOR EACH STATEMENT EXECUTE FUNCTION "m7_reject_mutation"();
CREATE TRIGGER "document_archive_blob_no_truncate" BEFORE TRUNCATE ON "document_archive_blob" FOR EACH STATEMENT EXECUTE FUNCTION "m7_reject_mutation"();

-- Status job: hanya maju (terminal tidak dapat dibuka lagi); identitas job tidak berubah.
CREATE FUNCTION "finalization_job_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'finalization_job tidak dapat dihapus' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."activity_id" <> OLD."activity_id" OR NEW."request_key" <> OLD."request_key" OR NEW."reason" <> OLD."reason" OR NEW."source_fingerprint" <> OLD."source_fingerprint" THEN
    RAISE EXCEPTION 'finalization_job: identitas job tidak dapat diubah' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD."status" IN ('SUCCEEDED', 'FAILED', 'CANCELLED') AND (NEW."status" <> OLD."status" OR NEW."archive_version_id" IS DISTINCT FROM OLD."archive_version_id") THEN
    RAISE EXCEPTION 'finalization_job: status akhir tidak dapat diubah' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW."status" = 'SUCCEEDED' AND NEW."archive_version_id" IS NULL THEN
    RAISE EXCEPTION 'finalization_job: SUCCEEDED wajib merujuk versi arsip' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "finalization_job_guard" BEFORE UPDATE OR DELETE ON "finalization_job" FOR EACH ROW EXECUTE FUNCTION "finalization_job_guard"();

-- ── 4. Akses pengisian ulang individual (grant koreksi) ─────────────────────────────────────────────
CREATE TABLE "correction_grant" (
  "id" UUID NOT NULL,
  "activity_id" UUID NOT NULL,
  "form_id" UUID NOT NULL,
  "session_id" UUID NOT NULL,
  "roster_entry_id" UUID NOT NULL,
  "source_record_id" UUID,
  "token_sha256" CHAR(64) NOT NULL,
  "reason" TEXT NOT NULL,
  "valid_until" TIMESTAMPTZ(6) NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL,
  "created_by_session" UUID,
  "revoked_at" TIMESTAMPTZ(6),
  "revoked_reason" TEXT,
  "revoked_by_session" UUID,
  "used_at" TIMESTAMPTZ(6),
  "used_record_id" UUID,
  CONSTRAINT "correction_grant_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "correction_grant_activity_fkey" FOREIGN KEY ("activity_id") REFERENCES "activity"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "correction_grant_form_fkey" FOREIGN KEY ("form_id") REFERENCES "attendance_form"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "correction_grant_session_fkey" FOREIGN KEY ("session_id") REFERENCES "session"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "correction_grant_entry_fkey" FOREIGN KEY ("roster_entry_id") REFERENCES "roster_entry"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "correction_grant_source_fkey" FOREIGN KEY ("source_record_id") REFERENCES "attendance_record"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "correction_grant_used_fkey" FOREIGN KEY ("used_record_id") REFERENCES "attendance_record"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "correction_grant_reason" CHECK (char_length("reason") BETWEEN 3 AND 500),
  CONSTRAINT "correction_grant_validity" CHECK ("valid_until" > "created_at" AND "valid_until" <= "created_at" + INTERVAL '7 days'),
  CONSTRAINT "correction_grant_terminal" CHECK (NOT ("revoked_at" IS NOT NULL AND "used_at" IS NOT NULL)),
  CONSTRAINT "correction_grant_used" CHECK (("used_at" IS NULL) = ("used_record_id" IS NULL))
);
CREATE UNIQUE INDEX "correction_grant_token" ON "correction_grant" ("token_sha256");
-- Satu grant terbuka per orang × form × sesi/penugasan.
CREATE UNIQUE INDEX "correction_grant_one_open" ON "correction_grant" ("form_id", "session_id", "roster_entry_id") WHERE "revoked_at" IS NULL AND "used_at" IS NULL;
CREATE INDEX "correction_grant_activity" ON "correction_grant" ("activity_id", "created_at" DESC);

CREATE FUNCTION "correction_grant_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'correction_grant tidak dapat dihapus' USING ERRCODE = 'restrict_violation';
  END IF;
  -- Hanya transisi sekali jalan: terbuka → dicabut ATAU terbuka → terpakai. Kolom lain tetap.
  IF (to_jsonb(NEW) - 'revoked_at' - 'revoked_reason' - 'revoked_by_session' - 'used_at' - 'used_record_id')
     <> (to_jsonb(OLD) - 'revoked_at' - 'revoked_reason' - 'revoked_by_session' - 'used_at' - 'used_record_id')
     OR OLD."revoked_at" IS NOT NULL OR OLD."used_at" IS NOT NULL THEN
    RAISE EXCEPTION 'correction_grant: hanya pencabutan/pemakaian sekali yang diizinkan' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "correction_grant_guard" BEFORE UPDATE OR DELETE ON "correction_grant" FOR EACH ROW EXECUTE FUNCTION "correction_grant_guard"();

-- Catatan baru hasil pengisian ulang menaut ke grant (bukan menimpa catatan asal).
ALTER TABLE "attendance_record" ADD COLUMN "correction_grant_id" UUID;
ALTER TABLE "attendance_record" ADD CONSTRAINT "attendance_record_correction_grant_fkey" FOREIGN KEY ("correction_grant_id") REFERENCES "correction_grant"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE UNIQUE INDEX "attendance_record_correction_grant" ON "attendance_record" ("correction_grant_id") WHERE "correction_grant_id" IS NOT NULL;

-- ── 5. Kredensial otorisasi khusus PO (berbeda dari password admin bersama) ─────────────────────────
CREATE TABLE "po_authorization_credential" (
  "id" UUID NOT NULL,
  "secret_hash" TEXT NOT NULL,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "revoked_at" TIMESTAMPTZ(6),
  CONSTRAINT "po_authorization_credential_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "po_authorization_credential_argon2id" CHECK ("secret_hash" LIKE '$argon2id$%')
);
CREATE UNIQUE INDEX "po_authorization_credential_single_active" ON "po_authorization_credential" ("is_active") WHERE "is_active";

-- ── 6. Resolusi identitas Lainnya (append-only; snapshot/TTD tidak berubah) ──────────────────────────
CREATE TABLE "other_identity_resolution" (
  "id" UUID NOT NULL,
  "activity_id" UUID NOT NULL,
  "roster_entry_id" UUID NOT NULL,
  "action" TEXT NOT NULL,
  "person_id" UUID,
  "reason" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "created_by_session" UUID,
  CONSTRAINT "other_identity_resolution_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "other_identity_resolution_activity_fkey" FOREIGN KEY ("activity_id") REFERENCES "activity"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "other_identity_resolution_entry_fkey" FOREIGN KEY ("roster_entry_id") REFERENCES "roster_entry"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "other_identity_resolution_person_fkey" FOREIGN KEY ("person_id") REFERENCES "person"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "other_identity_resolution_action" CHECK ("action" IN ('VERIFIED_EXTERNAL', 'LINKED_MASTER', 'PROMOTED_MASTER', 'REOPENED')),
  CONSTRAINT "other_identity_resolution_person" CHECK (("action" IN ('LINKED_MASTER', 'PROMOTED_MASTER')) = ("person_id" IS NOT NULL)),
  CONSTRAINT "other_identity_resolution_reason" CHECK (char_length("reason") BETWEEN 3 AND 500)
);
CREATE INDEX "other_identity_resolution_entry" ON "other_identity_resolution" ("roster_entry_id", "created_at" DESC);
CREATE TRIGGER "other_identity_resolution_append_only" BEFORE UPDATE OR DELETE ON "other_identity_resolution" FOR EACH ROW EXECUTE FUNCTION "m7_reject_mutation"();

-- ── 7. Kesiapan retensi JRA (tanpa default durasi, tanpa pemusnahan otomatis) ───────────────────────
CREATE TABLE "retention_policy_version" (
  "id" UUID NOT NULL,
  "version_no" INTEGER NOT NULL,
  "classification_code" TEXT,
  "classification_name" TEXT,
  "legal_basis" TEXT,
  "retention_trigger" TEXT,
  "active_period" TEXT,
  "inactive_period" TEXT,
  "final_disposition" TEXT NOT NULL DEFAULT 'BELUM_DITETAPKAN',
  "verification_status" TEXT NOT NULL DEFAULT 'BELUM_DITETAPKAN',
  "notes" TEXT,
  "reason" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "created_by_session" UUID,
  CONSTRAINT "retention_policy_version_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "retention_policy_version_disposition" CHECK ("final_disposition" IN ('BELUM_DITETAPKAN', 'MUSNAH', 'PERMANEN', 'DINILAI_KEMBALI')),
  CONSTRAINT "retention_policy_version_verification" CHECK ("verification_status" IN ('BELUM_DITETAPKAN', 'DRAF', 'TERVERIFIKASI')),
  -- Terverifikasi hanya bila dasar hukum, klasifikasi, pemicu, masa aktif/inaktif & nasib akhir terisi.
  CONSTRAINT "retention_policy_version_verified_complete" CHECK ("verification_status" <> 'TERVERIFIKASI' OR (
    "classification_code" IS NOT NULL AND "legal_basis" IS NOT NULL AND "retention_trigger" IS NOT NULL
    AND "active_period" IS NOT NULL AND "inactive_period" IS NOT NULL AND "final_disposition" <> 'BELUM_DITETAPKAN')),
  CONSTRAINT "retention_policy_version_reason" CHECK (char_length("reason") BETWEEN 3 AND 500)
);
CREATE UNIQUE INDEX "retention_policy_version_no" ON "retention_policy_version" ("version_no");
CREATE TRIGGER "retention_policy_version_append_only" BEFORE UPDATE OR DELETE ON "retention_policy_version" FOR EACH ROW EXECUTE FUNCTION "m7_reject_mutation"();

CREATE TABLE "retention_hold_event" (
  "id" UUID NOT NULL,
  "activity_id" UUID NOT NULL,
  "action" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "created_by_session" UUID,
  CONSTRAINT "retention_hold_event_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "retention_hold_event_activity_fkey" FOREIGN KEY ("activity_id") REFERENCES "activity"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "retention_hold_event_action" CHECK ("action" IN ('PLACE', 'RELEASE')),
  CONSTRAINT "retention_hold_event_reason" CHECK (char_length("reason") BETWEEN 3 AND 500)
);
CREATE INDEX "retention_hold_event_activity" ON "retention_hold_event" ("activity_id", "created_at" DESC);
CREATE TRIGGER "retention_hold_event_append_only" BEFORE UPDATE OR DELETE ON "retention_hold_event" FOR EACH ROW EXECUTE FUNCTION "m7_reject_mutation"();

-- ── 8. Pagar kegiatan M7 (pertahanan berlapis; aplikasi tetap otoritatif) ───────────────────────────
CREATE FUNCTION "activity_m7_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE archived BOOLEAN;
BEGIN
  archived := EXISTS (SELECT 1 FROM "document_archive_version" v WHERE v."activity_id" = NEW."id");
  -- FINAL hanya bersama versi arsip baru yang sudah ada (commit atomik job).
  IF NEW."status" = 'FINAL' AND OLD."status" <> 'FINAL' THEN
    IF NEW."final_version_no" IS NULL OR NEW."final_version_no" <= COALESCE(OLD."final_version_no", 0)
       OR NOT EXISTS (SELECT 1 FROM "document_archive_version" v WHERE v."activity_id" = NEW."id" AND v."version_no" = NEW."final_version_no") THEN
      RAISE EXCEPTION 'activity_m7_guard: FINAL wajib bersama versi arsip baru' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW."final_version_no" IS DISTINCT FROM OLD."final_version_no" AND NOT (NEW."status" = 'FINAL' AND OLD."status" <> 'FINAL') THEN
    RAISE EXCEPTION 'activity_m7_guard: nomor versi final hanya berubah saat finalisasi' USING ERRCODE = 'check_violation';
  END IF;
  -- Kegiatan yang pernah memiliki arsip resmi tidak dapat ditandai uji coba, dibersihkan, atau dihapus.
  IF archived AND (
       (OLD."trial_marked_at" IS NULL AND NEW."trial_marked_at" IS NOT NULL)
    OR (OLD."documents_cleared_at" IS NULL AND NEW."documents_cleared_at" IS NOT NULL)
    OR (OLD."deleted_at" IS NULL AND NEW."deleted_at" IS NOT NULL)) THEN
    RAISE EXCEPTION 'activity_m7_guard: kegiatan memiliki arsip final' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "activity_m7_guard" BEFORE UPDATE ON "activity" FOR EACH ROW EXECUTE FUNCTION "activity_m7_guard"();

-- Selama job finalisasi aktif: tidak ada catatan, pembatalan, atau grant baru pada kegiatan itu.
CREATE FUNCTION "m7_finalization_fence"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "finalization_job" j WHERE j."activity_id" = NEW."activity_id" AND j."status" IN ('QUEUED', 'RUNNING', 'VERIFYING')) THEN
    RAISE EXCEPTION 'm7_finalization_fence: kegiatan sedang difinalisasi' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "attendance_record_finalization_fence" BEFORE INSERT ON "attendance_record" FOR EACH ROW EXECUTE FUNCTION "m7_finalization_fence"();
CREATE TRIGGER "attendance_void_finalization_fence" BEFORE INSERT ON "attendance_void" FOR EACH ROW EXECUTE FUNCTION "m7_finalization_fence"();
CREATE TRIGGER "correction_grant_finalization_fence" BEFORE INSERT ON "correction_grant" FOR EACH ROW EXECUTE FUNCTION "m7_finalization_fence"();
