-- M4 Attendance Engine, QR & E-sign + Minor Enhancement Database Pegawai (docs/milestones/M4/02).
-- NON-DESTRUKTIF: hanya menambah enum value, kolom ber-default, tabel, indeks, constraint, trigger.

-- CreateEnum
CREATE TYPE "attendance_status" AS ENUM ('ACTIVE', 'VOIDED');

-- CreateEnum
CREATE TYPE "bulk_scope" AS ENUM ('IDS', 'FILTER');

-- AlterEnum
ALTER TYPE "roster_origin" ADD VALUE 'LAINNYA';









-- AlterTable
ALTER TABLE "roster_entry" ADD COLUMN     "other_master_match" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "other_possible_duplicate" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "attendance_signature" (
    "id" UUID NOT NULL,
    "png" BYTEA NOT NULL,
    "mime" TEXT NOT NULL DEFAULT 'image/png',
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "byte_size" INTEGER NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "ink_pixels" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_signature_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attendance_record" (
    "id" UUID NOT NULL,
    "activity_id" UUID NOT NULL,
    "form_id" UUID NOT NULL,
    "form_type" "form_type" NOT NULL,
    "session_id" UUID NOT NULL,
    "roster_entry_id" UUID NOT NULL,
    "assignment_id" UUID,
    "signature_id" UUID NOT NULL,
    "status" "attendance_status" NOT NULL DEFAULT 'ACTIVE',
    "recorded_at" TIMESTAMPTZ(6) NOT NULL,
    "idempotency_key" UUID NOT NULL,
    "payload_sha256" CHAR(64) NOT NULL,
    "via_other" BOOLEAN NOT NULL DEFAULT false,
    "gate_manual" BOOLEAN NOT NULL DEFAULT false,
    "reopened_past" BOOLEAN NOT NULL DEFAULT false,
    "snap_name" TEXT NOT NULL,
    "snap_nip" VARCHAR(32),
    "snap_position_title" TEXT NOT NULL,
    "snap_unit_name" TEXT NOT NULL,
    "session_date" DATE NOT NULL,
    "session_end_date" DATE NOT NULL,
    "session_start" VARCHAR(5) NOT NULL,
    "session_end" VARCHAR(5) NOT NULL,
    "session_title" TEXT,
    "integrity_sha256" CHAR(64) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_record_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "person_bulk_batch" (
    "id" UUID NOT NULL,
    "kind" "person_kind" NOT NULL,
    "scope" "bulk_scope" NOT NULL,
    "person_ids" UUID[],
    "versions" INTEGER[],
    "filter" JSONB NOT NULL,
    "total" INTEGER NOT NULL,
    "deletable" INTEGER NOT NULL,
    "protected_count" INTEGER NOT NULL,
    "status" "import_status" NOT NULL DEFAULT 'PREVIEW',
    "created_by_session" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "decided_at" TIMESTAMPTZ(6),

    CONSTRAINT "person_bulk_batch_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "attendance_record_signature_id_key" ON "attendance_record"("signature_id");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_record_idempotency_key_key" ON "attendance_record"("idempotency_key");

-- CreateIndex
CREATE INDEX "attendance_record_session_id_form_id_status_idx" ON "attendance_record"("session_id", "form_id", "status");

-- CreateIndex
CREATE INDEX "attendance_record_roster_entry_id_idx" ON "attendance_record"("roster_entry_id");

-- CreateIndex
CREATE INDEX "attendance_record_activity_id_recorded_at_idx" ON "attendance_record"("activity_id", "recorded_at");

-- CreateIndex
CREATE INDEX "person_bulk_batch_status_expires_at_idx" ON "person_bulk_batch"("status", "expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "session_teacher_id_session_id_roster_entry_id_key" ON "session_teacher"("id", "session_id", "roster_entry_id");

-- AddForeignKey
ALTER TABLE "attendance_record" ADD CONSTRAINT "attendance_record_activity_id_fkey" FOREIGN KEY ("activity_id") REFERENCES "activity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_record" ADD CONSTRAINT "attendance_record_form_id_activity_id_form_type_fkey" FOREIGN KEY ("form_id", "activity_id", "form_type") REFERENCES "attendance_form"("id", "activity_id", "form_type") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_record" ADD CONSTRAINT "attendance_record_session_id_activity_id_fkey" FOREIGN KEY ("session_id", "activity_id") REFERENCES "session"("id", "activity_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_record" ADD CONSTRAINT "attendance_record_roster_entry_id_activity_id_form_type_fkey" FOREIGN KEY ("roster_entry_id", "activity_id", "form_type") REFERENCES "roster_entry"("id", "activity_id", "form_type") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_record" ADD CONSTRAINT "attendance_record_signature_id_fkey" FOREIGN KEY ("signature_id") REFERENCES "attendance_signature"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ─────────────────────────────────────────────────────────────────────────────
-- SQL manual M4 (Prisma 7 tidak memodelkan CHECK, partial unique index, FK parsial, trigger).
-- Catatan: nilai enum baru 'LAINNYA' tidak dipakai sebagai literal enum di migrasi yang sama
-- (dibandingkan sebagai teks) agar aman bila migrasi dijalankan dalam satu transaksi.
-- ─────────────────────────────────────────────────────────────────────────────

-- Lainnya: hanya daftar hadir UMUM (nonpelatihan), identitas eksternal tanpa tautan master (DEC-114, M4 §10).
ALTER TABLE "roster_entry" ADD CONSTRAINT "roster_entry_lainnya_scope" CHECK (
  "origin"::text <> 'LAINNYA' OR ("form_type"::text = 'UMUM' AND "person_kind"::text = 'EXTERNAL' AND "person_id" IS NULL)
);
ALTER TABLE "roster_entry" ADD CONSTRAINT "roster_entry_other_flags" CHECK (
  "origin"::text = 'LAINNYA' OR (NOT "other_master_match" AND NOT "other_possible_duplicate")
);

-- Kehadiran: ganda = (form, sesi, entri roster) AKTIF (DEC-069) — dijamin DB.
CREATE UNIQUE INDEX "attendance_record_active_unique" ON "attendance_record" ("form_id", "session_id", "roster_entry_id") WHERE "status" = 'ACTIVE';
-- Pengajar: catatan wajib merujuk penugasan (sesi, entri roster) yang sama; peserta/umum tanpa penugasan.
ALTER TABLE "attendance_record" ADD CONSTRAINT "attendance_record_assignment_fkey"
  FOREIGN KEY ("assignment_id", "session_id", "roster_entry_id") REFERENCES "session_teacher" ("id", "session_id", "roster_entry_id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "attendance_record" ADD CONSTRAINT "attendance_record_assignment_scope" CHECK (("form_type" = 'PENGAJAR') = ("assignment_id" IS NOT NULL));
ALTER TABLE "attendance_record" ADD CONSTRAINT "attendance_record_other_scope" CHECK (NOT "via_other" OR "form_type" = 'UMUM');
ALTER TABLE "attendance_record" ADD CONSTRAINT "attendance_record_hashes" CHECK ("payload_sha256" ~ '^[0-9a-f]{64}$' AND "integrity_sha256" ~ '^[0-9a-f]{64}$');
ALTER TABLE "attendance_record" ADD CONSTRAINT "attendance_record_nip_format" CHECK ("snap_nip" IS NULL OR "snap_nip" ~ '^[0-9]{6,32}$');
ALTER TABLE "attendance_record" ADD CONSTRAINT "attendance_record_session_snapshot" CHECK (
  "session_start" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "session_end" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "session_end_date" >= "session_date"
);
ALTER TABLE "attendance_record" ADD CONSTRAINT "attendance_record_text_lengths" CHECK (
  char_length("snap_name") BETWEEN 1 AND 300 AND char_length("snap_position_title") BETWEEN 1 AND 300 AND char_length("snap_unit_name") BETWEEN 1 AND 300
);

-- Tanda tangan privat: PNG tervalidasi, batas teknis TD-M4 (1 MiB, 2048×1024).
ALTER TABLE "attendance_signature" ADD CONSTRAINT "attendance_signature_png" CHECK (
  "mime" = 'image/png'
  AND "width" BETWEEN 1 AND 2048 AND "height" BETWEEN 1 AND 1024
  AND "byte_size" = octet_length("png") AND "byte_size" BETWEEN 8 AND 1048576
  AND "sha256" ~ '^[0-9a-f]{64}$' AND "ink_pixels" > 0
);

-- Append-only: catatan kehadiran & tanda tangan tidak dapat diubah/dihapus oleh aplikasi (koreksi = M7, DEC-057).
CREATE FUNCTION "attendance_reject_mutation"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Catatan kehadiran dan tanda tangan bersifat append-only (koreksi ditunda ke M7).'
    USING ERRCODE = 'restrict_violation';
END;
$$;
CREATE TRIGGER "attendance_record_append_only" BEFORE UPDATE OR DELETE ON "attendance_record"
  FOR EACH ROW EXECUTE FUNCTION "attendance_reject_mutation"();
CREATE TRIGGER "attendance_signature_append_only" BEFORE UPDATE OR DELETE ON "attendance_signature"
  FOR EACH ROW EXECUTE FUNCTION "attendance_reject_mutation"();

-- Snapshot hapus massal: ID & versi sejajar, batas aman.
ALTER TABLE "person_bulk_batch" ADD CONSTRAINT "person_bulk_batch_arrays" CHECK (
  "person_ids" IS NOT NULL AND "versions" IS NOT NULL AND cardinality("person_ids") = "total" AND cardinality("versions") = "total" AND "total" BETWEEN 1 AND 20000
  AND "deletable" + "protected_count" = "total" AND "deletable" >= 0 AND "protected_count" >= 0
);
