-- M9.5 (WP-1 & WP-3):
-- 1) Perubahan nomenklatur tampilan kategori RAPAT_KOORDINASI: "Rapat Koordinasi" -> "Rapat"
--    (tetap mempertahankan internal code 'RAPAT_KOORDINASI', PK, relasi, dan pemetaan legacy 'RAPAT').
-- 2) Generalisasi guard trigger NARASUMBER dari khusus FGD ke seluruh kegiatan NONPELATIHAN,
--    sambil tetap melarang NARASUMBER pada PELATIHAN dan melindungi bukti kehadiran existing.
-- NON-DESTRUKTIF: 0 tabel baru, 0 kolom baru, 0 perubahan enum, 0 perubahan privilege absen_runtime,
-- 0 mutasi pada kegiatan, roster, QR, kehadiran, tanda tangan, snapshot arsip, maupun audit log lama.

-- 1) Perbarui display name kategori RAPAT_KOORDINASI menjadi 'Rapat' (identifier internal tetap utuh).
UPDATE "activity_category"
   SET "name" = 'Rapat'
 WHERE "code" = 'RAPAT_KOORDINASI';

-- 2) Generalisasi `attendance_form_narasumber_guard`: izinkan NARASUMBER untuk seluruh kategori NONPELATIHAN,
--    tolak pada PELATIHAN, dan tetap cegah penonaktifan bila sudah memiliki catatan kehadiran.
CREATE OR REPLACE FUNCTION "attendance_form_narasumber_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_kind "activity_kind";
  v_cat_kind "activity_kind";
BEGIN
  IF NEW."form_type" = 'NARASUMBER' THEN
    SELECT a."kind", c."kind"
      INTO v_kind, v_cat_kind
      FROM "activity" a
      JOIN "activity_category" c ON c."id" = a."category_id"
     WHERE a."id" = NEW."activity_id";
    IF v_kind IS DISTINCT FROM 'NONPELATIHAN' OR v_cat_kind IS DISTINCT FROM 'NONPELATIHAN' THEN
      RAISE EXCEPTION 'Daftar hadir Narasumber hanya tersedia untuk kegiatan nonpelatihan.'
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

-- 3) Generalisasi `activity_narasumber_category_lock`: izinkan pindah antar-kategori NONPELATIHAN,
--    tetapi tetap tolak perubahan kategori/jenis kegiatan menjadi PELATIHAN bila form NARASUMBER masih melekat.
CREATE OR REPLACE FUNCTION "activity_narasumber_category_lock"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_cat_kind "activity_kind";
BEGIN
  IF NEW."category_id" IS DISTINCT FROM OLD."category_id" OR NEW."kind" IS DISTINCT FROM OLD."kind" THEN
    IF EXISTS (SELECT 1 FROM "attendance_form" WHERE "activity_id" = NEW."id" AND "form_type" = 'NARASUMBER') THEN
      SELECT "kind" INTO v_cat_kind FROM "activity_category" WHERE "id" = NEW."category_id";
      IF NEW."kind" IS DISTINCT FROM 'NONPELATIHAN' OR v_cat_kind IS DISTINCT FROM 'NONPELATIHAN' THEN
        RAISE EXCEPTION 'Jenis kegiatan tidak dapat diubah menjadi Pelatihan karena memiliki daftar hadir Narasumber.'
          USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
