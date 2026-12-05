-- M5 Monitoring Center + Hapus Kegiatan (docs/milestones/M5/06).
-- NON-DESTRUKTIF: menambah kolom tombstone ber-NULL, CHECK, dan indeks parsial.
ALTER TABLE "activity" ADD COLUMN "deleted_at" TIMESTAMPTZ(6),
ADD COLUMN "deleted_by_session" UUID,
ADD COLUMN "deleted_reason" TEXT;

-- Tombstone hanya untuk kegiatan terpublikasi (draf dihapus permanen; FINAL tidak dapat dihapus) dan wajib alasan.
ALTER TABLE "activity" ADD CONSTRAINT "activity_tombstone" CHECK (
  "deleted_at" IS NULL OR ("status" = 'DIPUBLIKASIKAN' AND "deleted_reason" IS NOT NULL AND char_length("deleted_reason") BETWEEN 3 AND 500)
);
-- Akses normal selalu menyaring kegiatan hidup.
CREATE INDEX "activity_live_status_start" ON "activity" ("status", "start_date") WHERE "deleted_at" IS NULL;
-- Pola akses monitoring (agregasi per sesi × form).
CREATE INDEX "attendance_record_form_session_active" ON "attendance_record" ("form_id", "session_id", "roster_entry_id") INCLUDE ("recorded_at") WHERE "status" = 'ACTIVE';
