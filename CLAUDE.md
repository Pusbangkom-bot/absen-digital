# CLAUDE.md — Panduan Pemeliharaan (Clean Release)

Aplikasi Absen Digital, baseline M8 diterima teknis lokal (DEC-235). Riwayat pembangunan, keputusan (DEC), risiko, dan instruksi per milestone disimpan di arsip privat pemilik proyek (di luar repositori). Jangan membuat aplikasi bergantung pada arsip tersebut.

## Peran & batas
- PO memutuskan; Claude Code bertindak sebagai developer/auditor/QA. Jangan membuat keputusan produk atau mengubah status keputusan.
- **FEATURE FREEZE.** Tidak ada fitur, perubahan UI/UX, aturan bisnis, PDF, skema, dependensi, atau arsitektur tanpa instruksi PO eksplisit.
- Tidak ada push, deploy, perubahan akun cloud, atau akses Formulirku tanpa izin PO per langkah. Staging cloud (Netlify + Neon + Cloud Run) hanya memakai DATA SINTETIS; produksi menunggu keputusan PO & tata kelola data (OD-10).
- Mode cloud: `ABSEN_DEPLOY_TARGET=cloud` fail-closed (`src/shared/config/deploy-target.ts`): HTTPS, DB TLS non-lokal, `PDF_ENGINE` eksplisit (tanpa render di fungsi Netlify), header IP platform eksplisit, runner finalisasi tidak berjalan di fungsi. Tooling DB cloud: `scripts/cloud/cloud-db.ts` (status bawaan; migrate/roles/seed dengan konfirmasi target eksak).
- Laporan & UI dalam Bahasa Indonesia. Status uji: PASS hanya untuk yang benar-benar dijalankan; selain itu NOT RUN / BLOCKED / FAIL.

## Data & keamanan
- `absen_dev` dan seluruh `absen_restore_*` berisi **data aktual**. Dilarang: `prisma migrate reset/dev`, `db push`, DROP/TRUNCATE, `pg_restore --clean`, reset apa pun. Gunakan hanya `npm run db:migrate:status`, `npm run db:deploy` (berpersetujuan), `npm run db:test:reset` (allowlist eksak sintetis) — `scripts/lib/db-guard.ts`. Jangan melonggarkan pengaman; DB sekali pakai baru harus ditambahkan eksplisit ke allowlist.
- Backup + uji pulih (`scripts/m7-backup-verify.mjs`) sebelum SETIAP perubahan versi operasional (DEC-225). Jangan menghapus DB salinan atau dump.
- Jangan pernah membangun ke `.next` saat server :3100 berjalan; build uji ke `NEXT_DIST_DIR=.next-<label>`, E2E di port 3102.
- Jangan menampilkan nama/NIP/TTD/kredensial aktual di kode, log, screenshot, fixture, atau dokumen. Uji hanya dengan data sintetis. Jangan meminta password lewat chat (`npm run admin:password`).
- Jangan menonaktifkan strict TypeScript, lint, tes, atau validasi server; tanpa `ignoreBuildErrors`, `@ts-ignore`/`eslint-disable` massal.
- Server operasional hanya 127.0.0.1; jangan membuka LAN/publik atau mengubah firewall.

## Fakta teknis yang mudah salah
- Stack terkunci (lihat `package.json`, versi eksplisit, `save-exact`). Override `effect`, `exceljs.{uuid,unzipper,glob}` jangan dihapus tanpa audit; jangan `npm audit fix --force`. Setelah `npm ci` jalankan `npx prisma generate`.
- PDF: judul `DAFTAR HADIR`, font Arial wajib, kop `assets/kop-surat.png` byte-identik (fail-closed) — jangan diganti; render server-side Chromium; merge di `workers/pdf-merge-worker.mjs` (jangan pindah ke thread utama).
- Setiap migrasi baru wajib memperbarui `EXPECTED_MIGRATIONS` (startup preflight; 14 saat ini). Migrasi hanya `prisma migrate deploy` lewat jalur terkendali.
- Ganda = orang + jenis daftar hadir + sesi (indeks unik parsial pada catatan aktif). `attendance_record`, `attendance_signature`, `audit_log`, arsip = append-only/immutable.
- Kode baru yang membaca `activity` wajib menyaring `deletedAt: null`; kueri sesi pembelajaran wajib `LEARNING = { auxFormId: null }`; mutasi kegiatan lewat `lockActivity()`.
- NIP selalu string, tidak pernah di URL/log/audit (pakai `maskNip`).
- Panduan operasional: `docs/operasional/PANDUAN_OPERASIONAL.md`.
