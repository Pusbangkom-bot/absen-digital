-- M6.1 Final Recovery §7 — Hapus Dokumen kegiatan UJI COBA (pengecualian lingkup M7 yang diotorisasi PO).
-- NON-DESTRUKTIF: hanya menambah kolom ber-NULL, CHECK, dan trigger. Tidak ada data yang diubah/dihapus;
-- tidak ada trigger perlindungan lama yang dinonaktifkan. attendance_record/attendance_signature/
-- attendance_void/attendance_kit_item TIDAK disentuh.

ALTER TABLE "activity"
  ADD COLUMN "trial_marked_at" TIMESTAMPTZ(6),
  ADD COLUMN "trial_source" TEXT,
  ADD COLUMN "trial_reason" TEXT,
  ADD COLUMN "trial_marked_by_session" UUID,
  ADD COLUMN "documents_cleared_at" TIMESTAMPTZ(6),
  ADD COLUMN "documents_cleared_reason" TEXT,
  ADD COLUMN "documents_cleared_by_session" UUID;

-- Penanda uji coba: lengkap atau kosong sama sekali. Sumber:
--   ADMIN_NO_RECORDS  = ditandai admin SEBELUM ada catatan kehadiran apa pun (aktif/dibatalkan);
--   PO_AUTHORIZATION  = otorisasi khusus PO untuk kegiatan percobaan lama (skrip lokal interaktif).
ALTER TABLE "activity" ADD CONSTRAINT "activity_trial_marker" CHECK (
  ("trial_marked_at" IS NULL AND "trial_source" IS NULL AND "trial_reason" IS NULL AND "trial_marked_by_session" IS NULL)
  OR ("trial_marked_at" IS NOT NULL AND "trial_source" IN ('ADMIN_NO_RECORDS', 'PO_AUTHORIZATION')
      AND "trial_reason" IS NOT NULL AND char_length("trial_reason") BETWEEN 3 AND 500)
);
-- Pembersihan dokumen hanya untuk kegiatan uji coba terpublikasi, wajib alasan.
ALTER TABLE "activity" ADD CONSTRAINT "activity_documents_cleared" CHECK (
  ("documents_cleared_at" IS NULL AND "documents_cleared_reason" IS NULL AND "documents_cleared_by_session" IS NULL)
  OR ("documents_cleared_at" IS NOT NULL AND "trial_marked_at" IS NOT NULL AND "status" = 'DIPUBLIKASIKAN'
      AND "documents_cleared_reason" IS NOT NULL AND char_length("documents_cleared_reason") BETWEEN 3 AND 500)
);

-- Pertahanan berlapis (aplikasi tetap otoritatif & memberi pesan ramah):
CREATE FUNCTION "activity_trial_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- 1) Penanda uji coba oleh admin hanya bila BELUM pernah ada catatan kehadiran.
  IF OLD."trial_marked_at" IS NULL AND NEW."trial_marked_at" IS NOT NULL AND NEW."trial_source" = 'ADMIN_NO_RECORDS'
     AND EXISTS (SELECT 1 FROM "attendance_record" r WHERE r."activity_id" = NEW."id") THEN
    RAISE EXCEPTION 'activity_trial_guard: kegiatan sudah memiliki catatan kehadiran' USING ERRCODE = 'check_violation';
  END IF;
  -- 2) Penanda yang sudah ada tidak dapat diubah; hanya dapat dicabut seluruhnya selama dokumen belum dibersihkan.
  IF OLD."trial_marked_at" IS NOT NULL AND (
       NEW."trial_marked_at" IS DISTINCT FROM OLD."trial_marked_at" OR NEW."trial_source" IS DISTINCT FROM OLD."trial_source"
       OR NEW."trial_reason" IS DISTINCT FROM OLD."trial_reason" OR NEW."trial_marked_by_session" IS DISTINCT FROM OLD."trial_marked_by_session") THEN
    IF NEW."trial_marked_at" IS NOT NULL OR OLD."documents_cleared_at" IS NOT NULL THEN
      RAISE EXCEPTION 'activity_trial_guard: penanda uji coba tidak dapat diubah' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  -- 3) Status pembersihan permanen (tidak dapat diubah/dicabut).
  IF OLD."documents_cleared_at" IS NOT NULL AND (
       NEW."documents_cleared_at" IS DISTINCT FROM OLD."documents_cleared_at" OR NEW."documents_cleared_reason" IS DISTINCT FROM OLD."documents_cleared_reason"
       OR NEW."documents_cleared_by_session" IS DISTINCT FROM OLD."documents_cleared_by_session") THEN
    RAISE EXCEPTION 'activity_trial_guard: status pembersihan tidak dapat diubah' USING ERRCODE = 'check_violation';
  END IF;
  -- 4) Pembersihan hanya bila tidak ada catatan AKTIF pada jenis daftar hadir mana pun.
  IF OLD."documents_cleared_at" IS NULL AND NEW."documents_cleared_at" IS NOT NULL
     AND EXISTS (SELECT 1 FROM "attendance_record" r WHERE r."activity_id" = NEW."id" AND r."status" = 'ACTIVE') THEN
    RAISE EXCEPTION 'activity_trial_guard: masih ada catatan aktif' USING ERRCODE = 'check_violation';
  END IF;
  -- 5) Hapus logis kegiatan yang pernah memiliki catatan HANYA bila kegiatan uji coba sudah dibersihkan
  --    dan tidak ada catatan aktif.
  IF OLD."deleted_at" IS NULL AND NEW."deleted_at" IS NOT NULL
     AND EXISTS (SELECT 1 FROM "attendance_record" r WHERE r."activity_id" = NEW."id")
     AND (NEW."documents_cleared_at" IS NULL
          OR EXISTS (SELECT 1 FROM "attendance_record" r WHERE r."activity_id" = NEW."id" AND r."status" = 'ACTIVE')) THEN
    RAISE EXCEPTION 'activity_trial_guard: kegiatan memiliki catatan kehadiran' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "activity_trial_guard" BEFORE UPDATE ON "activity" FOR EACH ROW EXECUTE FUNCTION "activity_trial_guard"();

-- 6) Tidak ada catatan baru pada kegiatan yang sudah dibersihkan atau dihapus logis.
CREATE FUNCTION "attendance_record_live_activity"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "activity" a WHERE a."id" = NEW."activity_id" AND (a."documents_cleared_at" IS NOT NULL OR a."deleted_at" IS NOT NULL)) THEN
    RAISE EXCEPTION 'attendance_record_live_activity: kegiatan tidak menerima catatan' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "attendance_record_live_activity" BEFORE INSERT ON "attendance_record" FOR EACH ROW EXECUTE FUNCTION "attendance_record_live_activity"();
