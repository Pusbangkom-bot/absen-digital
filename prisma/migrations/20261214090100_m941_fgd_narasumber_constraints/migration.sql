-- M9.4.1 (WP-1): constraint & trigger domain untuk Daftar Hadir Narasumber FGD.
-- NON-DESTRUKTIF: tanpa tabel/kolom baru, tanpa mutasi data FGD atau arsip historis existing,
-- tanpa perubahan privilege role runtime (absen_runtime).

-- 1) Izinkan `enabled = false` pada form NARASUMBER (seperti SEMINAR_KIT & CHECKIN) agar dapat dinonaktifkan saat tidak diperlukan.
ALTER TABLE "attendance_form" DROP CONSTRAINT "attendance_form_aux_scope";
ALTER TABLE "attendance_form" ADD CONSTRAINT "attendance_form_aux_scope" CHECK (
  ("form_type" IN ('SEMINAR_KIT', 'CHECKIN', 'NARASUMBER') OR "enabled")
  AND ("location" IS NULL OR ("form_type" = 'CHECKIN' AND char_length("location") BETWEEN 1 AND 200))
);

-- 2) Form NARASUMBER HANYA boleh dibuat/diubah pada kegiatan berkategori FGD (kind = NONPELATIHAN),
--    dan form NARASUMBER yang sudah memiliki catatan kehadiran tidak boleh dinonaktifkan.
CREATE FUNCTION "attendance_form_narasumber_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_kind "activity_kind";
  v_cat_code TEXT;
BEGIN
  IF NEW."form_type" = 'NARASUMBER' THEN
    SELECT a."kind", c."code"
      INTO v_kind, v_cat_code
      FROM "activity" a
      JOIN "activity_category" c ON c."id" = a."category_id"
     WHERE a."id" = NEW."activity_id";
    IF v_kind IS DISTINCT FROM 'NONPELATIHAN' OR v_cat_code IS DISTINCT FROM 'FGD' THEN
      RAISE EXCEPTION 'Daftar hadir Narasumber hanya tersedia untuk kegiatan kategori FGD.'
        USING ERRCODE = 'check_violation';
    END IF;
    IF TG_OP = 'UPDATE' AND OLD."enabled" = true AND NEW."enabled" = false THEN
      IF EXISTS (SELECT 1 FROM "attendance_record" WHERE "form_id" = NEW."id") THEN
        RAISE EXCEPTION 'Daftar hadir Narasumber yang sudah memiliki catatan kehadiran tidak dapat dinonaktifkan.'
          USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "attendance_form_narasumber_guard"
  BEFORE INSERT OR UPDATE ON "attendance_form"
  FOR EACH ROW EXECUTE FUNCTION "attendance_form_narasumber_guard"();

-- 3) Cegah perubahan kategori/jenis kegiatan keluar dari FGD bila kegiatan sudah memiliki form NARASUMBER.
CREATE FUNCTION "activity_narasumber_category_lock"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_cat_code TEXT;
BEGIN
  IF NEW."category_id" IS DISTINCT FROM OLD."category_id" OR NEW."kind" IS DISTINCT FROM OLD."kind" THEN
    IF EXISTS (SELECT 1 FROM "attendance_form" WHERE "activity_id" = NEW."id" AND "form_type" = 'NARASUMBER') THEN
      SELECT "code" INTO v_cat_code FROM "activity_category" WHERE "id" = NEW."category_id";
      IF NEW."kind" IS DISTINCT FROM 'NONPELATIHAN' OR v_cat_code IS DISTINCT FROM 'FGD' THEN
        RAISE EXCEPTION 'Kategori kegiatan tidak dapat diubah keluar dari FGD karena memiliki daftar hadir Narasumber.'
          USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "activity_narasumber_category_lock"
  BEFORE UPDATE OF "category_id", "kind" ON "activity"
  FOR EACH ROW EXECUTE FUNCTION "activity_narasumber_category_lock"();

-- 4) Perluas CHECK `document_archive_kind` agar mendukung arsip PDF legacy/server-side jenis NARASUMBER.
ALTER TABLE "document_archive" DROP CONSTRAINT "document_archive_kind";
ALTER TABLE "document_archive" ADD CONSTRAINT "document_archive_kind"
  CHECK ("kind" IN ('PESERTA', 'PENGAJAR', 'UMUM', 'SEMINAR_KIT', 'CHECKIN', 'NARASUMBER'));
