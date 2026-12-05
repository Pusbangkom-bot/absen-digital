-- M6 Riwayat buka/tutup sesi (docs/milestones/M6/05).
-- NON-DESTRUKTIF: tipe enum baru, tabel append-only baru, satu kolom bertanggal pada "session".
-- Tidak ada backfill historis: sesi yang sudah ada memperoleh gate_history_since = waktu migrasi
-- (UI menampilkan "Riwayat sebelum pencatatan belum tersedia").

CREATE TYPE "gate_event_source" AS ENUM ('MANUAL', 'REOPEN', 'RETURN_TO_SCHEDULE', 'AUTO');
CREATE TYPE "gate_event_state" AS ENUM ('TIDAK_AKTIF', 'FINAL', 'DIBATALKAN', 'BELUM_DIBUKA', 'TERBUKA', 'DITUTUP');

ALTER TABLE "session" ADD COLUMN "gate_history_since" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP;

CREATE TABLE "session_gate_event" (
    "id" UUID NOT NULL,
    "activity_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "form_id" UUID NOT NULL,
    "form_type" "form_type" NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "source" "gate_event_source" NOT NULL,
    "action" VARCHAR(32) NOT NULL,
    "prev_mode" "gate_mode" NOT NULL,
    "next_mode" "gate_mode" NOT NULL,
    "prev_state" "gate_event_state" NOT NULL,
    "next_state" "gate_event_state" NOT NULL,
    "open_at" TIMESTAMPTZ(6) NOT NULL,
    "close_at" TIMESTAMPTZ(6) NOT NULL,
    "reason" TEXT,
    "actor_session_id" UUID,
    "request_id" TEXT,

    CONSTRAINT "session_gate_event_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "session_gate_event_session_id_form_id_occurred_at_idx" ON "session_gate_event"("session_id", "form_id", "occurred_at");
CREATE INDEX "session_gate_event_activity_id_occurred_at_idx" ON "session_gate_event"("activity_id", "occurred_at");

-- FK komposit RESTRICT: peristiwa hanya untuk sesi & daftar hadir kegiatan yang sama; riwayat melindungi induknya.
ALTER TABLE "session_gate_event" ADD CONSTRAINT "session_gate_event_session_id_activity_id_fkey" FOREIGN KEY ("session_id", "activity_id") REFERENCES "session"("id", "activity_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "session_gate_event" ADD CONSTRAINT "session_gate_event_form_id_activity_id_form_type_fkey" FOREIGN KEY ("form_id", "activity_id", "form_type") REFERENCES "attendance_form"("id", "activity_id", "form_type") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Validasi ringan: alasan wajib untuk REOPEN; panjang alasan & kode tindakan dibatasi.
ALTER TABLE "session_gate_event" ADD CONSTRAINT "session_gate_event_reason" CHECK (
  ("source" <> 'REOPEN' OR ("reason" IS NOT NULL AND char_length("reason") >= 3))
  AND ("reason" IS NULL OR char_length("reason") <= 500)
  AND "open_at" <= "close_at"
);

-- Append-only: riwayat tidak dapat diubah/dihapus.
CREATE FUNCTION "session_gate_event_reject_mutation"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Riwayat buka/tutup sesi bersifat append-only.'
    USING ERRCODE = 'restrict_violation';
END;
$$;
CREATE TRIGGER "session_gate_event_append_only" BEFORE UPDATE OR DELETE ON "session_gate_event"
  FOR EACH ROW EXECUTE FUNCTION "session_gate_event_reject_mutation"();
