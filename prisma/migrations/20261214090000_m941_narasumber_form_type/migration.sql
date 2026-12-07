-- M9.4.1 (WP-1): jenis daftar hadir Narasumber khusus kategori FGD (nonpelatihan).
-- Terpisah dari migrasi #16: nilai enum baru wajib ter-commit sebelum dipakai pada CHECK/trigger (batasan PostgreSQL).
ALTER TYPE "form_type" ADD VALUE IF NOT EXISTS 'NARASUMBER';
