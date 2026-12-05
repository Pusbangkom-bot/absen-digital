-- Closeout M2 (DEC-106): NIP tidak dibatasi tepat 18 digit.
-- NON-DESTRUKTIF: hanya MELEBARKAN kolom (varchar(18) → varchar(32)) dan MELONGGARKAN CHECK.
-- Semua nilai lama (18 digit) tetap memenuhi aturan baru; tidak ada data yang dipotong, diubah, atau dihapus.
-- Keunikan lintas internal & eksternal (partial unique index "person_nip_unique") dipertahankan apa adanya.

ALTER TABLE "person" ALTER COLUMN "nip" SET DATA TYPE VARCHAR(32);

ALTER TABLE "person" DROP CONSTRAINT "person_nip_format";
-- Angka saja, 6–32 digit (konstanta NIP_MIN_LENGTH/NIP_MAX_LENGTH di src/shared/domain/nip.ts).
ALTER TABLE "person" ADD CONSTRAINT "person_nip_format" CHECK ("nip" IS NULL OR "nip" ~ '^[0-9]{6,32}$');
