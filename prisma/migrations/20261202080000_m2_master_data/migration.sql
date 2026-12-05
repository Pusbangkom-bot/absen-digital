-- M2 Master Database (docs/06 §3.6/§3.16, docs/milestones/M2/03_DATABASE_DESIGN_AND_MIGRATION.md)
-- CreateEnum
CREATE TYPE "person_kind" AS ENUM ('INTERNAL', 'EXTERNAL');

-- CreateEnum
CREATE TYPE "position_level" AS ENUM ('ESELON_I', 'ESELON_II', 'ESELON_III', 'ESELON_IV', 'NON_ESELON');

-- CreateEnum
CREATE TYPE "level_source" AS ENUM ('AUTO', 'MANUAL');

-- CreateEnum
CREATE TYPE "rank_scheme" AS ENUM ('PNS', 'PPPK');

-- CreateEnum
CREATE TYPE "record_status" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "data_source" AS ENUM ('IMPORT', 'MANUAL');

-- CreateEnum
CREATE TYPE "import_kind" AS ENUM ('MASTER_INTERNAL', 'MASTER_EXTERNAL');

-- CreateEnum
CREATE TYPE "import_status" AS ENUM ('PREVIEW', 'COMMITTED', 'ABANDONED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "import_outcome" AS ENUM ('NEW', 'CHANGED', 'SAME', 'DUPLICATE_IN_FILE', 'CONFLICT', 'POSSIBLE_DUPLICATE', 'ERROR');

-- CreateEnum
CREATE TYPE "import_resolution" AS ENUM ('MATCH_EXISTING', 'CREATE_NEW');

-- DropIndex
DROP INDEX "organizer_unit_name_key";

-- AlterTable
ALTER TABLE "organizer_unit" ADD COLUMN     "name_key" TEXT,
ADD COLUMN     "sort_order" INTEGER NOT NULL DEFAULT 0;
-- Backfill aman bila sudah ada baris (M1 tanpa seed): kunci = lower(trim(spasi tunggal)).
UPDATE "organizer_unit" SET "name_key" = lower(btrim(regexp_replace("name", '\s+', ' ', 'g')));
ALTER TABLE "organizer_unit" ALTER COLUMN "name_key" SET NOT NULL;

-- CreateTable
CREATE TABLE "work_unit" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "name_search" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "source" "data_source" NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "work_unit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "person" (
    "id" UUID NOT NULL,
    "kind" "person_kind" NOT NULL,
    "full_name" TEXT NOT NULL,
    "nip" VARCHAR(18),
    "position_title" TEXT NOT NULL,
    "work_unit_id" UUID,
    "institution" TEXT,
    "rank_scheme" "rank_scheme",
    "rank_grade" VARCHAR(5),
    "position_level" "position_level" NOT NULL,
    "position_level_source" "level_source" NOT NULL DEFAULT 'AUTO',
    "birth_date" DATE,
    "status" "record_status" NOT NULL DEFAULT 'ACTIVE',
    "source" "data_source" NOT NULL,
    "search_text" TEXT NOT NULL,
    "sort_key" TEXT NOT NULL,
    "name_sort_key" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "person_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "import_batch" (
    "id" UUID NOT NULL,
    "kind" "import_kind" NOT NULL,
    "status" "import_status" NOT NULL DEFAULT 'PREVIEW',
    "file_name" TEXT NOT NULL,
    "file_sha256" CHAR(64) NOT NULL,
    "sheet_name" TEXT NOT NULL,
    "total_rows" INTEGER NOT NULL,
    "counts" JSONB NOT NULL,
    "column_mapping" JSONB NOT NULL,
    "new_units" JSONB NOT NULL DEFAULT '[]',
    "new_units_confirmed" BOOLEAN NOT NULL DEFAULT false,
    "created_by_session" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "decided_at" TIMESTAMPTZ(6),

    CONSTRAINT "import_batch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "import_row" (
    "id" BIGSERIAL NOT NULL,
    "batch_id" UUID NOT NULL,
    "row_number" INTEGER NOT NULL,
    "outcome" "import_outcome" NOT NULL,
    "data" JSONB NOT NULL,
    "messages" JSONB NOT NULL,
    "target_person_id" UUID,
    "target_version" INTEGER,
    "candidates" JSONB,
    "resolution" "import_resolution",
    "resolution_person_id" UUID,

    CONSTRAINT "import_row_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "work_unit_name_key_key" ON "work_unit"("name_key");

-- CreateIndex
CREATE INDEX "person_work_unit_id_idx" ON "person"("work_unit_id");

-- CreateIndex
CREATE INDEX "import_batch_status_expires_at_idx" ON "import_batch"("status", "expires_at");

-- CreateIndex
CREATE INDEX "import_row_batch_id_outcome_idx" ON "import_row"("batch_id", "outcome");

-- CreateIndex
CREATE UNIQUE INDEX "import_row_batch_id_row_number_key" ON "import_row"("batch_id", "row_number");

-- CreateIndex
CREATE UNIQUE INDEX "organizer_unit_name_key_key" ON "organizer_unit"("name_key");

-- CreateIndex
CREATE INDEX "organizer_unit_is_active_sort_order_idx" ON "organizer_unit"("is_active", "sort_order");

-- AddForeignKey
ALTER TABLE "person" ADD CONSTRAINT "person_work_unit_id_fkey" FOREIGN KEY ("work_unit_id") REFERENCES "work_unit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_row" ADD CONSTRAINT "import_row_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "import_batch"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ─────────────────────────────────────────────────────────────────────────────
-- SQL manual M2 (Prisma 7 tidak memodelkan partial index, CHECK, trigram, COLLATE).
-- Diuji: tests/integration/master-schema.int.test.ts
-- ─────────────────────────────────────────────────────────────────────────────

-- pg_trgm: ekstensi trusted (dapat dibuat pemilik DB). Ketersediaan di cloud diverifikasi saat OD-10.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- NIP: string 18 digit; unik LINTAS internal & eksternal bila tidak null (FR-MD-07, DEC-093).
ALTER TABLE "person" ADD CONSTRAINT "person_nip_format" CHECK ("nip" IS NULL OR "nip" ~ '^[0-9]{18}$');
CREATE UNIQUE INDEX "person_nip_unique" ON "person" ("nip") WHERE "nip" IS NOT NULL;

-- Internal wajib referensi unit kerja; eksternal wajib instansi teks bebas (DEC-099, §10 prompt M2).
ALTER TABLE "person" ADD CONSTRAINT "person_kind_unit" CHECK (
  ("kind" = 'INTERNAL' AND "work_unit_id" IS NOT NULL AND "institution" IS NULL)
  OR ("kind" = 'EXTERNAL' AND "work_unit_id" IS NULL AND "institution" IS NOT NULL)
);

-- Golongan: skema & nilai berpasangan; PNS dan PPPK tidak disetarakan (DEC-092).
ALTER TABLE "person" ADD CONSTRAINT "person_rank_pair" CHECK (("rank_scheme" IS NULL) = ("rank_grade" IS NULL));
ALTER TABLE "person" ADD CONSTRAINT "person_rank_format" CHECK (
  "rank_scheme" IS NULL
  OR ("rank_scheme" = 'PNS' AND "rank_grade" ~ '^((I|II|III)/[a-d]|IV/[a-e])$')
  OR ("rank_scheme" = 'PPPK' AND "rank_grade" IN ('I','II','III','IV','V','VI','VII','VIII','IX','X','XI','XII','XIII','XIV','XV','XVI','XVII'))
);

ALTER TABLE "person" ADD CONSTRAINT "person_text_lengths" CHECK (
  char_length("full_name") BETWEEN 1 AND 200
  AND char_length("position_title") BETWEEN 1 AND 300
  AND ("institution" IS NULL OR char_length("institution") BETWEEN 1 AND 300)
);
ALTER TABLE "person" ADD CONSTRAINT "person_version_positive" CHECK ("version" >= 1);
ALTER TABLE "work_unit" ADD CONSTRAINT "work_unit_name_length" CHECK (char_length("name") BETWEEN 1 AND 300);
ALTER TABLE "work_unit" ADD CONSTRAINT "work_unit_version_positive" CHECK ("version" >= 1);
ALTER TABLE "organizer_unit" ADD CONSTRAINT "organizer_unit_name_length" CHECK (char_length("name") BETWEEN 1 AND 200);
ALTER TABLE "organizer_unit" ADD CONSTRAINT "organizer_unit_short_name_length" CHECK ("short_name" IS NULL OR char_length("short_name") BETWEEN 1 AND 30);
ALTER TABLE "organizer_unit" ADD CONSTRAINT "organizer_unit_version_positive" CHECK ("version" >= 1);
ALTER TABLE "import_batch" ADD CONSTRAINT "import_batch_sha256_hex" CHECK ("file_sha256" ~ '^[0-9a-f]{64}$');

-- Daftar berpaginasi: urutan administratif (COLLATE "C" eksplisit agar identik dengan komparator domain).
CREATE INDEX "person_kind_status_sort" ON "person" ("kind", "status", ("sort_key" COLLATE "C"), "id");
CREATE INDEX "person_kind_sort" ON "person" ("kind", ("sort_key" COLLATE "C"), "id");
CREATE INDEX "person_kind_name_sort" ON "person" ("kind", ("name_sort_key" COLLATE "C"), "id");
-- Pencarian sebagian (nama, NIP, jabatan, instansi) & unit kerja.
CREATE INDEX "person_search_trgm" ON "person" USING gin ("search_text" gin_trgm_ops);
CREATE INDEX "work_unit_search_trgm" ON "work_unit" USING gin ("name_search" gin_trgm_ops);
