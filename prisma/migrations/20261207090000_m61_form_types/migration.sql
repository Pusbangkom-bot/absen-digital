-- M6.1 (DEC-153): dua jenis daftar hadir administrasi pendukung pelatihan.
-- Terpisah dari migrasi berikutnya: nilai enum baru harus ter-commit sebelum dipakai (batasan PostgreSQL).
ALTER TYPE "form_type" ADD VALUE IF NOT EXISTS 'SEMINAR_KIT';
ALTER TYPE "form_type" ADD VALUE IF NOT EXISTS 'CHECKIN';
