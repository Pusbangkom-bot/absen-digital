-- M3 Activity Management & Scheduling (DEC-108–118). Forward-only, non-destruktif.
-- Bagian 1: dihasilkan prisma migrate diff (tanpa DropIndex indeks SQL manual M2 yang memang di luar model).
-- CreateEnum
CREATE TYPE "activity_status" AS ENUM ('DRAF', 'DIPUBLIKASIKAN', 'FINAL');

-- CreateEnum
CREATE TYPE "attendance_mode" AS ENUM ('SEKALI', 'HARIAN');

-- CreateEnum
CREATE TYPE "form_type" AS ENUM ('PESERTA', 'PENGAJAR', 'UMUM');

-- CreateEnum
CREATE TYPE "session_status" AS ENUM ('ACTIVE', 'CANCELLED');

-- CreateEnum
CREATE TYPE "gate_mode" AS ENUM ('IKUTI_JADWAL', 'PAKSA_BUKA', 'PAKSA_TUTUP');

-- CreateEnum
CREATE TYPE "roster_origin" AS ENUM ('MASTER', 'MANUAL');

-- CreateEnum
CREATE TYPE "entry_status" AS ENUM ('ACTIVE', 'REMOVED');

-- AlterEnum
ALTER TYPE "import_kind" ADD VALUE 'SCHEDULE';






-- AlterTable
ALTER TABLE "activity_category" ADD COLUMN     "sort_order" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "import_batch" ADD COLUMN     "activity_id" UUID;

-- CreateTable
CREATE TABLE "activity" (
    "id" UUID NOT NULL,
    "create_key" UUID,
    "category_id" UUID NOT NULL,
    "kind" "activity_kind" NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "organizer_id" UUID,
    "organizer_name" TEXT,
    "start_date" DATE,
    "end_date" DATE,
    "location" TEXT,
    "status" "activity_status" NOT NULL DEFAULT 'DRAF',
    "attendance_mode" "attendance_mode",
    "allow_other" BOOLEAN NOT NULL DEFAULT false,
    "dates_reviewed" BOOLEAN NOT NULL DEFAULT true,
    "duplicated_from_id" UUID,
    "wizard_step" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "published_at" TIMESTAMPTZ(6),
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "activity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attendance_form" (
    "id" UUID NOT NULL,
    "activity_id" UUID NOT NULL,
    "form_type" "form_type" NOT NULL,
    "token" TEXT NOT NULL,
    "open_before_min" INTEGER NOT NULL DEFAULT 0,
    "close_after_min" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "attendance_form_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "session" (
    "id" UUID NOT NULL,
    "activity_id" UUID NOT NULL,
    "local_date" DATE NOT NULL,
    "end_local_date" DATE NOT NULL,
    "start_time" VARCHAR(5) NOT NULL,
    "end_time" VARCHAR(5) NOT NULL,
    "starts_at" TIMESTAMPTZ(6) NOT NULL,
    "ends_at" TIMESTAMPTZ(6) NOT NULL,
    "title" TEXT,
    "title_key" TEXT,
    "status" "session_status" NOT NULL DEFAULT 'ACTIVE',
    "cancel_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "session_form_policy" (
    "id" UUID NOT NULL,
    "activity_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "form_id" UUID NOT NULL,
    "form_type" "form_type" NOT NULL,
    "mode" "gate_mode" NOT NULL DEFAULT 'IKUTI_JADWAL',
    "open_before_min" INTEGER,
    "close_after_min" INTEGER,
    "reason" TEXT,
    "changed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "changed_by_session" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "session_form_policy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roster_entry" (
    "id" UUID NOT NULL,
    "activity_id" UUID NOT NULL,
    "form_id" UUID NOT NULL,
    "form_type" "form_type" NOT NULL,
    "origin" "roster_origin" NOT NULL,
    "person_id" UUID,
    "person_kind" "person_kind" NOT NULL,
    "work_unit_id" UUID,
    "snap_name" TEXT NOT NULL,
    "snap_nip" VARCHAR(32),
    "snap_position_title" TEXT NOT NULL,
    "snap_unit_name" TEXT NOT NULL,
    "snap_position_level" "position_level" NOT NULL,
    "snap_level_source" "level_source" NOT NULL DEFAULT 'AUTO',
    "snap_rank_scheme" "rank_scheme",
    "snap_rank_grade" VARCHAR(5),
    "snap_birth_date" DATE,
    "sort_key" TEXT NOT NULL,
    "name_sort_key" TEXT NOT NULL,
    "sort_key_version" INTEGER NOT NULL,
    "added_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "added_after_publish" BOOLEAN NOT NULL DEFAULT false,
    "status" "entry_status" NOT NULL DEFAULT 'ACTIVE',
    "removed_at" TIMESTAMPTZ(6),
    "removed_reason" TEXT,
    "snapshot_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "roster_entry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "session_teacher" (
    "id" UUID NOT NULL,
    "activity_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "roster_entry_id" UUID NOT NULL,
    "form_type" "form_type" NOT NULL DEFAULT 'PENGAJAR',
    "position" INTEGER NOT NULL DEFAULT 1,
    "status" "entry_status" NOT NULL DEFAULT 'ACTIVE',
    "added_after_publish" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removed_at" TIMESTAMPTZ(6),

    CONSTRAINT "session_teacher_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "activity_create_key_key" ON "activity"("create_key");

-- CreateIndex
CREATE INDEX "activity_status_start_date_idx" ON "activity"("status", "start_date");

-- CreateIndex
CREATE INDEX "activity_organizer_id_idx" ON "activity"("organizer_id");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_form_token_key" ON "attendance_form"("token");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_form_activity_id_form_type_key" ON "attendance_form"("activity_id", "form_type");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_form_id_activity_id_form_type_key" ON "attendance_form"("id", "activity_id", "form_type");

-- CreateIndex
CREATE INDEX "session_activity_id_starts_at_idx" ON "session"("activity_id", "starts_at");

-- CreateIndex
CREATE UNIQUE INDEX "session_id_activity_id_key" ON "session"("id", "activity_id");

-- CreateIndex
CREATE UNIQUE INDEX "session_form_policy_session_id_form_id_key" ON "session_form_policy"("session_id", "form_id");

-- CreateIndex
CREATE INDEX "roster_entry_form_id_status_sort_key_idx" ON "roster_entry"("form_id", "status", "sort_key");

-- CreateIndex
CREATE INDEX "roster_entry_person_id_idx" ON "roster_entry"("person_id");

-- CreateIndex
CREATE UNIQUE INDEX "roster_entry_id_activity_id_form_type_key" ON "roster_entry"("id", "activity_id", "form_type");

-- CreateIndex
CREATE INDEX "session_teacher_session_id_status_idx" ON "session_teacher"("session_id", "status");

-- CreateIndex
CREATE INDEX "session_teacher_roster_entry_id_idx" ON "session_teacher"("roster_entry_id");

-- AddForeignKey
ALTER TABLE "import_batch" ADD CONSTRAINT "import_batch_activity_id_fkey" FOREIGN KEY ("activity_id") REFERENCES "activity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "activity" ADD CONSTRAINT "activity_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "activity_category"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "activity" ADD CONSTRAINT "activity_organizer_id_fkey" FOREIGN KEY ("organizer_id") REFERENCES "organizer_unit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "activity" ADD CONSTRAINT "activity_duplicated_from_id_fkey" FOREIGN KEY ("duplicated_from_id") REFERENCES "activity"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_form" ADD CONSTRAINT "attendance_form_activity_id_fkey" FOREIGN KEY ("activity_id") REFERENCES "activity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "session" ADD CONSTRAINT "session_activity_id_fkey" FOREIGN KEY ("activity_id") REFERENCES "activity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "session_form_policy" ADD CONSTRAINT "session_form_policy_session_id_activity_id_fkey" FOREIGN KEY ("session_id", "activity_id") REFERENCES "session"("id", "activity_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "session_form_policy" ADD CONSTRAINT "session_form_policy_form_id_activity_id_form_type_fkey" FOREIGN KEY ("form_id", "activity_id", "form_type") REFERENCES "attendance_form"("id", "activity_id", "form_type") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roster_entry" ADD CONSTRAINT "roster_entry_activity_id_fkey" FOREIGN KEY ("activity_id") REFERENCES "activity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roster_entry" ADD CONSTRAINT "roster_entry_form_id_activity_id_form_type_fkey" FOREIGN KEY ("form_id", "activity_id", "form_type") REFERENCES "attendance_form"("id", "activity_id", "form_type") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roster_entry" ADD CONSTRAINT "roster_entry_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "person"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roster_entry" ADD CONSTRAINT "roster_entry_work_unit_id_fkey" FOREIGN KEY ("work_unit_id") REFERENCES "work_unit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "session_teacher" ADD CONSTRAINT "session_teacher_session_id_activity_id_fkey" FOREIGN KEY ("session_id", "activity_id") REFERENCES "session"("id", "activity_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "session_teacher" ADD CONSTRAINT "session_teacher_roster_entry_id_activity_id_form_type_fkey" FOREIGN KEY ("roster_entry_id", "activity_id", "form_type") REFERENCES "roster_entry"("id", "activity_id", "form_type") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────────────────────────────────────────────────────────────────────────
-- SQL manual M3 (Prisma 7 tidak memodelkan CHECK, partial unique index, seed).
-- Non-destruktif: hanya objek baru + satu kolom nullable & satu nilai enum baru.
-- ───────────────────────────────────────────────────────────────────────────

-- Kategori resmi (OD-01, DEC-108): delapan pilihan tetap, tanpa kategori kustom.
INSERT INTO "activity_category" ("id", "code", "name", "kind", "is_system", "is_active", "sort_order", "updated_at") VALUES
  (gen_random_uuid(), 'PELATIHAN', 'Pelatihan', 'PELATIHAN', true, true, 1, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'RAPAT', 'Rapat', 'NONPELATIHAN', true, true, 2, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'FGD', 'Focus Group Discussion (FGD)', 'NONPELATIHAN', true, true, 3, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'PODCAST_VIDEO', 'Produksi Konten Podcast/Video', 'NONPELATIHAN', true, true, 4, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'BENCHMARKING', 'Benchmarking', 'NONPELATIHAN', true, true, 5, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'PENDAMPINGAN', 'Pendampingan', 'NONPELATIHAN', true, true, 6, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'SOSIALISASI_SEMINAR', 'Sosialisasi/Seminar', 'NONPELATIHAN', true, true, 7, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'LAINNYA', 'Kegiatan Lainnya', 'NONPELATIHAN', true, true, 8, CURRENT_TIMESTAMP)
ON CONFLICT ("code") DO NOTHING;

-- activity
ALTER TABLE "activity" ADD CONSTRAINT "activity_dates_order" CHECK ("start_date" IS NULL OR "end_date" IS NULL OR "start_date" <= "end_date");
ALTER TABLE "activity" ADD CONSTRAINT "activity_name_length" CHECK (char_length("name") <= 300);
ALTER TABLE "activity" ADD CONSTRAINT "activity_location_length" CHECK ("location" IS NULL OR char_length("location") <= 300);
ALTER TABLE "activity" ADD CONSTRAINT "activity_kind_options" CHECK (
  "kind" = 'NONPELATIHAN' OR ("attendance_mode" IS NULL AND "allow_other" = false)
);
ALTER TABLE "activity" ADD CONSTRAINT "activity_published_complete" CHECK (
  "status" = 'DRAF' OR (
    char_length(btrim("name")) > 0 AND "organizer_id" IS NOT NULL AND "organizer_name" IS NOT NULL
    AND "start_date" IS NOT NULL AND "end_date" IS NOT NULL AND "published_at" IS NOT NULL
    AND ("kind" = 'PELATIHAN' OR "attendance_mode" IS NOT NULL)
  )
);
ALTER TABLE "activity" ADD CONSTRAINT "activity_wizard_step" CHECK ("wizard_step" BETWEEN 1 AND 5);
ALTER TABLE "activity" ADD CONSTRAINT "activity_version_positive" CHECK ("version" >= 1);
CREATE INDEX "activity_list_order" ON "activity" ("start_date" DESC NULLS LAST, "created_at" DESC, "id");

-- attendance_form
ALTER TABLE "attendance_form" ADD CONSTRAINT "attendance_form_tolerance" CHECK ("open_before_min" BETWEEN 0 AND 120 AND "close_after_min" BETWEEN 0 AND 120);
ALTER TABLE "attendance_form" ADD CONSTRAINT "attendance_form_token_format" CHECK ("token" ~ '^[A-Za-z0-9_-]{43}$');
ALTER TABLE "attendance_form" ADD CONSTRAINT "attendance_form_version_positive" CHECK ("version" >= 1);

-- session
ALTER TABLE "session" ADD CONSTRAINT "session_time_format" CHECK (
  "start_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "end_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
);
ALTER TABLE "session" ADD CONSTRAINT "session_interval" CHECK ("starts_at" < "ends_at" AND "end_local_date" >= "local_date");
ALTER TABLE "session" ADD CONSTRAINT "session_title_length" CHECK ("title" IS NULL OR char_length("title") BETWEEN 1 AND 300);
ALTER TABLE "session" ADD CONSTRAINT "session_cancel_reason" CHECK ("status" = 'ACTIVE' OR "cancel_reason" IS NOT NULL);
ALTER TABLE "session" ADD CONSTRAINT "session_version_positive" CHECK ("version" >= 1);
-- Jadwal identik (tanggal + jam + mapel ternormalisasi) diblok; mapel sama slot beda TIDAK diblok (OD-03).
CREATE UNIQUE INDEX "session_identical_active" ON "session" ("activity_id", "local_date", "end_local_date", "start_time", "end_time", (coalesce("title_key", '')))
  WHERE "status" = 'ACTIVE';

-- session_form_policy
ALTER TABLE "session_form_policy" ADD CONSTRAINT "session_form_policy_tolerance" CHECK (
  ("open_before_min" IS NULL OR "open_before_min" BETWEEN 0 AND 120) AND ("close_after_min" IS NULL OR "close_after_min" BETWEEN 0 AND 120)
);

-- roster_entry
ALTER TABLE "roster_entry" ADD CONSTRAINT "roster_entry_nip_format" CHECK ("snap_nip" IS NULL OR "snap_nip" ~ '^[0-9]{6,32}$');
ALTER TABLE "roster_entry" ADD CONSTRAINT "roster_entry_origin_person" CHECK (("origin" = 'MASTER') = ("person_id" IS NOT NULL));
ALTER TABLE "roster_entry" ADD CONSTRAINT "roster_entry_kind_unit" CHECK (("person_kind" = 'INTERNAL') = ("work_unit_id" IS NOT NULL));
ALTER TABLE "roster_entry" ADD CONSTRAINT "roster_entry_rank_pair" CHECK (("snap_rank_scheme" IS NULL) = ("snap_rank_grade" IS NULL));
ALTER TABLE "roster_entry" ADD CONSTRAINT "roster_entry_removed" CHECK (("status" = 'REMOVED') = ("removed_at" IS NOT NULL));
ALTER TABLE "roster_entry" ADD CONSTRAINT "roster_entry_text_lengths" CHECK (
  char_length("snap_name") BETWEEN 1 AND 200 AND char_length("snap_position_title") BETWEEN 1 AND 300 AND char_length("snap_unit_name") BETWEEN 1 AND 300
);
ALTER TABLE "roster_entry" ADD CONSTRAINT "roster_entry_version_positive" CHECK ("version" >= 1);
-- Satu orang sekali per daftar hadir aktif; NIP non-NULL sama dalam satu daftar hadir ditolak (lintas master/manual).
CREATE UNIQUE INDEX "roster_entry_person_active" ON "roster_entry" ("form_id", "person_id") WHERE "person_id" IS NOT NULL AND "status" = 'ACTIVE';
CREATE UNIQUE INDEX "roster_entry_nip_active" ON "roster_entry" ("form_id", "snap_nip") WHERE "snap_nip" IS NOT NULL AND "status" = 'ACTIVE';
CREATE INDEX "roster_entry_form_name" ON "roster_entry" ("form_id", "status", "name_sort_key" COLLATE "C", "id");
CREATE INDEX "roster_entry_form_admin" ON "roster_entry" ("form_id", "status", "sort_key" COLLATE "C", "id");

-- session_teacher
ALTER TABLE "session_teacher" ADD CONSTRAINT "session_teacher_pengajar_only" CHECK ("form_type" = 'PENGAJAR');
ALTER TABLE "session_teacher" ADD CONSTRAINT "session_teacher_position" CHECK ("position" >= 1);
ALTER TABLE "session_teacher" ADD CONSTRAINT "session_teacher_removed" CHECK (("status" = 'REMOVED') = ("removed_at" IS NOT NULL));
CREATE UNIQUE INDEX "session_teacher_active" ON "session_teacher" ("session_id", "roster_entry_id") WHERE "status" = 'ACTIVE';

-- import_batch (jadwal)
CREATE INDEX "import_batch_activity" ON "import_batch" ("activity_id") WHERE "activity_id" IS NOT NULL;
