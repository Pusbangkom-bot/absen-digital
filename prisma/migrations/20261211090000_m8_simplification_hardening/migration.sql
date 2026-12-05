-- M8 — Penyederhanaan produk & hardening (Master Prompt M8 §3, §4, §6, §8). ADITIF; tidak mengubah baris bukti
-- (catatan, TTD, pembatalan, snapshot, arsip, audit). Tidak ada DROP tabel/kolom/trigger historis.

-- ── 1. Jenis kegiatan: enam kategori aktif + pemetaan kategori lama (M8.1) ─────────────────────────────
ALTER TABLE "activity_category" ADD COLUMN "legacy_target_code" TEXT;

INSERT INTO "activity_category" ("id", "code", "name", "kind", "is_system", "is_active", "sort_order", "updated_at") VALUES
  (gen_random_uuid(), 'RAPAT_KOORDINASI', 'Rapat Koordinasi', 'NONPELATIHAN', true, true, 2, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'SOSIALISASI', 'Sosialisasi', 'NONPELATIHAN', true, true, 3, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'PRODUKSI_KONTEN', 'Produksi Konten Pembelajaran', 'NONPELATIHAN', true, true, 5, CURRENT_TIMESTAMP)
ON CONFLICT ("code") DO NOTHING;

UPDATE "activity_category" SET "sort_order" = 1 WHERE "code" = 'PELATIHAN';
UPDATE "activity_category" SET "sort_order" = 4 WHERE "code" = 'FGD';
UPDATE "activity_category" SET "sort_order" = 6 WHERE "code" = 'LAINNYA';
-- Kategori lama: tidak dapat dipilih lagi; kegiatan lama TETAP merujuk kategori sumbernya (tidak ditulis ulang).
UPDATE "activity_category" SET "is_active" = false, "legacy_target_code" = 'RAPAT_KOORDINASI', "sort_order" = 101 WHERE "code" = 'RAPAT';
UPDATE "activity_category" SET "is_active" = false, "legacy_target_code" = 'LAINNYA', "sort_order" = 102 WHERE "code" = 'PODCAST_VIDEO';
UPDATE "activity_category" SET "is_active" = false, "legacy_target_code" = 'LAINNYA', "sort_order" = 103 WHERE "code" = 'BENCHMARKING';
UPDATE "activity_category" SET "is_active" = false, "legacy_target_code" = 'LAINNYA', "sort_order" = 104 WHERE "code" = 'PENDAMPINGAN';
UPDATE "activity_category" SET "is_active" = false, "legacy_target_code" = 'LAINNYA', "sort_order" = 105 WHERE "code" = 'SOSIALISASI_SEMINAR';

ALTER TABLE "activity_category" ADD CONSTRAINT "activity_category_legacy_target" CHECK (
  ("is_active" AND "legacy_target_code" IS NULL) OR (NOT "is_active" AND "legacy_target_code" IS NOT NULL)
);

-- Bentuk Kegiatan manual (khusus Kegiatan Lainnya; disimpan di tingkat kegiatan, bukan enum/template).
ALTER TABLE "activity" ADD COLUMN "activity_form" VARCHAR(100);
ALTER TABLE "activity" ADD CONSTRAINT "activity_form_text" CHECK (
  "activity_form" IS NULL OR (char_length(btrim("activity_form")) BETWEEN 1 AND 100 AND "activity_form" = btrim("activity_form"))
);

-- ── 2. KI-M7-01: penolakan append-only dengan pesan yang benar untuk setiap tabel ──────────────────────
-- IF bersarang: ekspresi yang merujuk OLD."status" hanya dievaluasi untuk attendance_record (attendance_signature
-- tidak punya kolom status → sebelumnya galat "record old has no field status"). Perlindungan tidak dilonggarkan.
CREATE OR REPLACE FUNCTION "attendance_reject_mutation"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'attendance_record' THEN
    IF OLD."status" = 'ACTIVE' AND NEW."status" = 'VOIDED'
       AND (to_jsonb(NEW) - 'status' - 'entry_form_type') = (to_jsonb(OLD) - 'status' - 'entry_form_type')
       AND EXISTS (SELECT 1 FROM "attendance_void" v WHERE v."record_id" = OLD."id") THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'Catatan kehadiran dan tanda tangan bersifat append-only (hanya pembatalan terkontrol yang diizinkan).'
    USING ERRCODE = 'restrict_violation';
END;
$$;

-- ── 3. KI-M7-02 / DEC-184: akses isi ulang baru hanya 1/6/12/24 jam ───────────────────────────────────
-- Trigger INSERT (bukan CHECK) agar baris historis tidak divalidasi ulang dan pencabutan akses lama tetap mungkin.
CREATE FUNCTION "correction_grant_m8_validity"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW."valid_until" - NEW."created_at") NOT IN (INTERVAL '1 hour', INTERVAL '6 hours', INTERVAL '12 hours', INTERVAL '24 hours') THEN
    RAISE EXCEPTION 'correction_grant_m8_validity: masa berlaku hanya 1, 6, 12, atau 24 jam' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "correction_grant_m8_validity" BEFORE INSERT ON "correction_grant" FOR EACH ROW EXECUTE FUNCTION "correction_grant_m8_validity"();

-- ── 4. Hapus kegiatan seragam (M8.2) ─────────────────────────────────────────────────────────────────
-- Mode uji coba dipensiunkan: kolom/penanda lama tetap sebagai sejarah. Aturan hapus logis kini SAMA untuk semua
-- kegiatan: tidak ada catatan AKTIF dan tidak ada job finalisasi aktif. Riwayat VOIDED bukan penghalang.
CREATE OR REPLACE FUNCTION "activity_trial_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- 1) (historis) Penanda uji coba hanya bila belum pernah ada catatan.
  IF OLD."trial_marked_at" IS NULL AND NEW."trial_marked_at" IS NOT NULL AND NEW."trial_source" = 'ADMIN_NO_RECORDS'
     AND EXISTS (SELECT 1 FROM "attendance_record" r WHERE r."activity_id" = NEW."id") THEN
    RAISE EXCEPTION 'activity_trial_guard: kegiatan sudah memiliki catatan kehadiran' USING ERRCODE = 'check_violation';
  END IF;
  -- 2) (historis) Penanda yang sudah ada tidak dapat diubah.
  IF OLD."trial_marked_at" IS NOT NULL AND (
       NEW."trial_marked_at" IS DISTINCT FROM OLD."trial_marked_at" OR NEW."trial_source" IS DISTINCT FROM OLD."trial_source"
       OR NEW."trial_reason" IS DISTINCT FROM OLD."trial_reason" OR NEW."trial_marked_by_session" IS DISTINCT FROM OLD."trial_marked_by_session") THEN
    IF NEW."trial_marked_at" IS NOT NULL OR OLD."documents_cleared_at" IS NOT NULL THEN
      RAISE EXCEPTION 'activity_trial_guard: penanda uji coba tidak dapat diubah' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  -- 3) (historis) Status pembersihan permanen.
  IF OLD."documents_cleared_at" IS NOT NULL AND (
       NEW."documents_cleared_at" IS DISTINCT FROM OLD."documents_cleared_at" OR NEW."documents_cleared_reason" IS DISTINCT FROM OLD."documents_cleared_reason"
       OR NEW."documents_cleared_by_session" IS DISTINCT FROM OLD."documents_cleared_by_session") THEN
    RAISE EXCEPTION 'activity_trial_guard: status pembersihan tidak dapat diubah' USING ERRCODE = 'check_violation';
  END IF;
  -- 4) Pembersihan (historis) hanya tanpa catatan aktif.
  IF OLD."documents_cleared_at" IS NULL AND NEW."documents_cleared_at" IS NOT NULL
     AND EXISTS (SELECT 1 FROM "attendance_record" r WHERE r."activity_id" = NEW."id" AND r."status" = 'ACTIVE') THEN
    RAISE EXCEPTION 'activity_trial_guard: masih ada catatan aktif' USING ERRCODE = 'check_violation';
  END IF;
  -- 5) M8: hapus logis untuk SEMUA kegiatan hanya bila tidak ada catatan AKTIF dan tidak ada job finalisasi aktif.
  IF OLD."deleted_at" IS NULL AND NEW."deleted_at" IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM "attendance_record" r WHERE r."activity_id" = NEW."id" AND r."status" = 'ACTIVE') THEN
      RAISE EXCEPTION 'activity_delete_guard: masih ada tanda tangan aktif' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM "finalization_job" j WHERE j."activity_id" = NEW."id" AND j."status" IN ('QUEUED', 'RUNNING', 'VERIFYING')) THEN
      RAISE EXCEPTION 'activity_delete_guard: kegiatan sedang difinalisasi' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  -- 6) M8: hapus logis tidak dapat dibatalkan (tombstone permanen).
  IF OLD."deleted_at" IS NOT NULL AND NEW."deleted_at" IS DISTINCT FROM OLD."deleted_at" THEN
    RAISE EXCEPTION 'activity_delete_guard: penghapusan tidak dapat dibatalkan' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- Kegiatan yang pernah berarsip kini BOLEH dihapus logis (setelah dibuka kembali, tanpa catatan aktif); arsip tetap
-- immutable. FINAL tetap tidak dapat dihapus (CHECK activity_final_state). Penanda uji coba/pembersihan pada
-- kegiatan berarsip tetap ditolak.
CREATE OR REPLACE FUNCTION "activity_m7_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE archived BOOLEAN;
BEGIN
  archived := EXISTS (SELECT 1 FROM "document_archive_version" v WHERE v."activity_id" = NEW."id");
  IF NEW."status" = 'FINAL' AND OLD."status" <> 'FINAL' THEN
    IF NEW."final_version_no" IS NULL OR NEW."final_version_no" <= COALESCE(OLD."final_version_no", 0)
       OR NOT EXISTS (SELECT 1 FROM "document_archive_version" v WHERE v."activity_id" = NEW."id" AND v."version_no" = NEW."final_version_no") THEN
      RAISE EXCEPTION 'activity_m7_guard: FINAL wajib bersama versi arsip baru' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW."final_version_no" IS DISTINCT FROM OLD."final_version_no" AND NOT (NEW."status" = 'FINAL' AND OLD."status" <> 'FINAL') THEN
    RAISE EXCEPTION 'activity_m7_guard: nomor versi final hanya berubah saat finalisasi' USING ERRCODE = 'check_violation';
  END IF;
  IF archived AND (
       (OLD."trial_marked_at" IS NULL AND NEW."trial_marked_at" IS NOT NULL)
    OR (OLD."documents_cleared_at" IS NULL AND NEW."documents_cleared_at" IS NOT NULL)) THEN
    RAISE EXCEPTION 'activity_m7_guard: kegiatan memiliki arsip final' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- ── 5. Penyimpanan arsip lossless (M8.6): codec gzip opsional, byte asli & SHA-256 asli tetap di metadata ──
ALTER TABLE "document_archive_blob" ADD COLUMN "codec" TEXT NOT NULL DEFAULT 'raw';
ALTER TABLE "document_archive_blob" ADD COLUMN "stored_size" INTEGER;
ALTER TABLE "document_archive_blob" ADD COLUMN "stored_sha256" CHAR(64);
ALTER TABLE "document_archive_blob" ADD CONSTRAINT "document_archive_blob_codec" CHECK (
  ("codec" = 'raw' AND "stored_size" IS NULL AND "stored_sha256" IS NULL)
  OR ("codec" = 'gzip' AND "stored_size" = octet_length("pdf") AND "stored_sha256" ~ '^[0-9a-f]{64}$')
);
ALTER TABLE "finalization_staging" ADD COLUMN "codec" TEXT NOT NULL DEFAULT 'raw';
ALTER TABLE "finalization_staging" ADD COLUMN "stored_sha256" CHAR(64);
ALTER TABLE "finalization_staging" ADD CONSTRAINT "finalization_staging_codec" CHECK (
  ("codec" = 'raw' AND "stored_sha256" IS NULL) OR ("codec" = 'gzip' AND "stored_sha256" ~ '^[0-9a-f]{64}$')
);
