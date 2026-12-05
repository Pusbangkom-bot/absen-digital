-- M6.1 Training Administration Extension + pembatalan terkontrol (docs/milestones/M6.1/02).
-- NON-DESTRUKTIF: kolom tambahan (default/GENERATED, tanpa UPDATE baris lama), tabel baru, indeks, trigger.
-- Catatan kehadiran & tanda tangan lama TIDAK ditulis ulang; hash integritas v1 tetap berlaku.

-- 1) Form: status aktif (form pendukung dapat dinonaktifkan tanpa daur ulang token) & lokasi Check-in.
ALTER TABLE "attendance_form" ADD COLUMN "enabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "location" TEXT;
CREATE UNIQUE INDEX "attendance_form_id_activity_id_key" ON "attendance_form"("id", "activity_id");
ALTER TABLE "attendance_form" ADD CONSTRAINT "attendance_form_aux_scope" CHECK (
  ("form_type" IN ('SEMINAR_KIT', 'CHECKIN') OR "enabled")
  AND ("location" IS NULL OR ("form_type" = 'CHECKIN' AND char_length("location") BETWEEN 1 AND 200))
);
-- Form pendukung hanya untuk kegiatan PELATIHAN (dijaga juga di domain).
CREATE FUNCTION "attendance_form_aux_training_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."form_type" IN ('SEMINAR_KIT', 'CHECKIN')
     AND (SELECT "kind" FROM "activity" WHERE "id" = NEW."activity_id") <> 'PELATIHAN' THEN
    RAISE EXCEPTION 'Form administrasi pendukung hanya untuk kegiatan pelatihan.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "attendance_form_aux_training_only" BEFORE INSERT OR UPDATE ON "attendance_form"
  FOR EACH ROW EXECUTE FUNCTION "attendance_form_aux_training_only"();

-- 2) Jendela logis form pendukung = baris "session" bertipe (aux_form_id). NULL = sesi utama (mata pelatihan/absensi).
ALTER TABLE "session" ADD COLUMN "aux_form_id" UUID;
ALTER TABLE "session" ADD CONSTRAINT "session_aux_form_id_activity_id_fkey" FOREIGN KEY ("aux_form_id", "activity_id") REFERENCES "attendance_form"("id", "activity_id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- Tepat satu jendela logis per form pendukung (identitas stabil; jadwal ulang = update baris yang sama).
CREATE UNIQUE INDEX "session_aux_form_unique" ON "session" ("aux_form_id") WHERE "aux_form_id" IS NOT NULL;
-- Jendela pendukung tidak berjudul mapel; indeks "sesi identik" hanya untuk sesi utama.
ALTER TABLE "session" ADD CONSTRAINT "session_aux_no_title" CHECK ("aux_form_id" IS NULL OR ("title" IS NULL AND "title_key" IS NULL));
DROP INDEX "session_identical_active";
CREATE UNIQUE INDEX "session_identical_active" ON "session" ("activity_id", "local_date", "end_local_date", "start_time", "end_time", (coalesce("title_key", '')))
  WHERE "status" = 'ACTIVE' AND "aux_form_id" IS NULL;
-- Penugasan pengajar tidak pernah pada jendela pendukung.
CREATE FUNCTION "session_teacher_learning_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT "aux_form_id" FROM "session" WHERE "id" = NEW."session_id") IS NOT NULL THEN
    RAISE EXCEPTION 'Penugasan pengajar hanya pada sesi mata pelatihan.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "session_teacher_learning_only" BEFORE INSERT OR UPDATE ON "session_teacher"
  FOR EACH ROW EXECUTE FUNCTION "session_teacher_learning_only"();

-- 3) Seminar Kit berversi.
CREATE TABLE "kit_item" (
    "id" UUID NOT NULL,
    "activity_id" UUID NOT NULL,
    "form_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "kit_item_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "kit_item_id_form_id_key" ON "kit_item"("id", "form_id");
CREATE INDEX "kit_item_form_id_idx" ON "kit_item"("form_id");
ALTER TABLE "kit_item" ADD CONSTRAINT "kit_item_form_id_activity_id_fkey" FOREIGN KEY ("form_id", "activity_id") REFERENCES "attendance_form"("id", "activity_id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "kit_version" (
    "id" UUID NOT NULL,
    "activity_id" UUID NOT NULL,
    "form_id" UUID NOT NULL,
    "version_no" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_session" UUID,
    CONSTRAINT "kit_version_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "kit_version_no_positive" CHECK ("version_no" >= 1)
);
CREATE UNIQUE INDEX "kit_version_form_id_version_no_key" ON "kit_version"("form_id", "version_no");
CREATE UNIQUE INDEX "kit_version_id_form_id_key" ON "kit_version"("id", "form_id");
ALTER TABLE "kit_version" ADD CONSTRAINT "kit_version_form_id_activity_id_fkey" FOREIGN KEY ("form_id", "activity_id") REFERENCES "attendance_form"("id", "activity_id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "kit_version_item" (
    "version_id" UUID NOT NULL,
    "form_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "label" TEXT NOT NULL,
    CONSTRAINT "kit_version_item_pkey" PRIMARY KEY ("version_id", "item_id"),
    CONSTRAINT "kit_version_item_label" CHECK (char_length("label") BETWEEN 1 AND 120 AND "label" = btrim("label")),
    CONSTRAINT "kit_version_item_position" CHECK ("position" BETWEEN 1 AND 50)
);
CREATE UNIQUE INDEX "kit_version_item_version_id_position_key" ON "kit_version_item"("version_id", "position");
ALTER TABLE "kit_version_item" ADD CONSTRAINT "kit_version_item_version_id_form_id_fkey" FOREIGN KEY ("version_id", "form_id") REFERENCES "kit_version"("id", "form_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "kit_version_item" ADD CONSTRAINT "kit_version_item_item_id_form_id_fkey" FOREIGN KEY ("item_id", "form_id") REFERENCES "kit_item"("id", "form_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- 4) Catatan kehadiran: versi integritas, versi kit, rujukan roster bersama (GENERATED, tanpa UPDATE baris lama).
ALTER TABLE "attendance_record" ADD COLUMN "integrity_version" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN "kit_version_id" UUID;
ALTER TABLE "attendance_record" ADD COLUMN "entry_form_type" "form_type" GENERATED ALWAYS AS (
  CASE WHEN "form_type" IN ('SEMINAR_KIT', 'CHECKIN') THEN 'PESERTA'::"form_type" ELSE "form_type" END
) STORED;
ALTER TABLE "attendance_record" DROP CONSTRAINT "attendance_record_roster_entry_id_activity_id_form_type_fkey";
ALTER TABLE "attendance_record" ADD CONSTRAINT "attendance_record_roster_entry_id_activity_id_entry_form_type_fkey" FOREIGN KEY ("roster_entry_id", "activity_id", "entry_form_type") REFERENCES "roster_entry"("id", "activity_id", "form_type") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "attendance_record" ADD CONSTRAINT "attendance_record_kit_version_id_fkey" FOREIGN KEY ("kit_version_id") REFERENCES "kit_version"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "attendance_record" ADD CONSTRAINT "attendance_record_kit_scope" CHECK (
  ("form_type" = 'SEMINAR_KIT') = ("kit_version_id" IS NOT NULL)
  AND ("form_type" <> 'SEMINAR_KIT' OR "integrity_version" = 2)
  AND "integrity_version" IN (1, 2)
);

CREATE TABLE "attendance_kit_item" (
    "record_id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "label" TEXT NOT NULL,
    "checked" BOOLEAN NOT NULL,
    CONSTRAINT "attendance_kit_item_pkey" PRIMARY KEY ("record_id", "item_id")
);
CREATE UNIQUE INDEX "attendance_kit_item_record_id_position_key" ON "attendance_kit_item"("record_id", "position");
CREATE INDEX "attendance_kit_item_item_id_idx" ON "attendance_kit_item"("item_id");
ALTER TABLE "attendance_kit_item" ADD CONSTRAINT "attendance_kit_item_record_id_fkey" FOREIGN KEY ("record_id") REFERENCES "attendance_record"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "attendance_kit_item" ADD CONSTRAINT "attendance_kit_item_version_item_fkey" FOREIGN KEY ("version_id", "item_id") REFERENCES "kit_version_item"("version_id", "item_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- 5) Pembatalan terkontrol (ACTIVE → VOIDED) — peristiwa append-only.
CREATE TABLE "attendance_void" (
    "id" UUID NOT NULL,
    "record_id" UUID NOT NULL,
    "activity_id" UUID NOT NULL,
    "form_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "reason_code" VARCHAR(32) NOT NULL,
    "reason_text" TEXT,
    "voided_at" TIMESTAMPTZ(6) NOT NULL,
    "actor_session_id" UUID,
    "request_id" TEXT,
    CONSTRAINT "attendance_void_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "attendance_void_reason" CHECK (
      "reason_code" IN ('SALAH_NAMA', 'SALAH_SESI', 'UJI_COBA', 'LAINNYA')
      AND ("reason_text" IS NULL OR char_length("reason_text") BETWEEN 3 AND 200)
      AND ("reason_code" <> 'LAINNYA' OR "reason_text" IS NOT NULL)
    )
);
CREATE UNIQUE INDEX "attendance_void_record_id_key" ON "attendance_void"("record_id");
CREATE INDEX "attendance_void_activity_id_voided_at_idx" ON "attendance_void"("activity_id", "voided_at");
ALTER TABLE "attendance_void" ADD CONSTRAINT "attendance_void_record_id_fkey" FOREIGN KEY ("record_id") REFERENCES "attendance_record"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- 6) Append-only: tabel baru + satu-satunya transisi yang diizinkan pada attendance_record.
CREATE FUNCTION "m61_reject_mutation"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Data bukti bersifat append-only.' USING ERRCODE = 'restrict_violation';
END;
$$;
CREATE TRIGGER "kit_version_append_only" BEFORE UPDATE ON "kit_version" FOR EACH ROW EXECUTE FUNCTION "m61_reject_mutation"();
CREATE TRIGGER "kit_version_item_append_only" BEFORE UPDATE ON "kit_version_item" FOR EACH ROW EXECUTE FUNCTION "m61_reject_mutation"();
CREATE TRIGGER "attendance_kit_item_append_only" BEFORE UPDATE OR DELETE ON "attendance_kit_item" FOR EACH ROW EXECUTE FUNCTION "m61_reject_mutation"();
CREATE TRIGGER "attendance_void_append_only" BEFORE UPDATE OR DELETE ON "attendance_void" FOR EACH ROW EXECUTE FUNCTION "m61_reject_mutation"();

-- attendance_record: hanya ACTIVE → VOIDED, tanpa perubahan kolom lain, dan WAJIB ada peristiwa attendance_void
-- untuk catatan tersebut dalam transaksi yang sama. Tanda tangan (attendance_signature) tetap sepenuhnya append-only.
CREATE OR REPLACE FUNCTION "attendance_reject_mutation"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'attendance_record'
     AND OLD."status" = 'ACTIVE' AND NEW."status" = 'VOIDED'
     AND (to_jsonb(NEW) - 'status') = (to_jsonb(OLD) - 'status')
     AND EXISTS (SELECT 1 FROM "attendance_void" v WHERE v."record_id" = OLD."id") THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Catatan kehadiran dan tanda tangan bersifat append-only (hanya pembatalan terkontrol yang diizinkan).'
    USING ERRCODE = 'restrict_violation';
END;
$$;
