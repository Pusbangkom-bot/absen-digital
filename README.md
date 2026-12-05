# Absen Digital

Aplikasi administrasi kehadiran Pusbangkom SDM Legislatif Setjen DPR RI: master data pegawai/eksternal, kegiatan & jadwal, QR daftar hadir dengan tanda tangan elektronik, monitoring, PDF Daftar Hadir resmi, serta finalisasi & arsip.

**Status:** diterima teknis untuk penggunaan **lokal** (M8). Staging cloud (Netlify + Neon + Google Cloud Run) dengan **data sintetis** sedang diuji; belum disetujui untuk produksi — lihat `docs/operasional/RELEASE_NOTES.md`.

## Mulai cepat (lokal)
```
npm ci
npx prisma generate
copy .env.example .env     # isi nilai lokal; jangan di-commit
npm run db:start
npm run db:migrate:status  # hanya baca
npm run build              # hanya saat server berhenti
npm run start              # http://localhost:3100 (127.0.0.1)
```
Prasyarat lengkap, operasi harian, backup & uji pulih, migrasi terkendali, UAT sintetis, rollback, pengujian, dan keamanan: **`docs/operasional/PANDUAN_OPERASIONAL.md`**.

## Struktur
| Folder | Isi |
|---|---|
| `src/` | Next.js App Router (UI admin & publik, API), modul domain (`src/modules`), infrastruktur bersama (`src/shared`) |
| `prisma/` | Skema & 14 migrasi SQL (dengan trigger/constraint manual), seed minimal |
| `workers/` | Worker penggabung PDF (`pdf-merge-worker.mjs`) |
| `assets/` | Kop surat PDF (`kop-surat.png`, runtime), token desain, fixture sintetis uji |
| `scripts/` | Operasional DB (start/stop, migrasi terkendali, pengaman, backup/pulih, integritas), admin, master data, UAT sintetis, regresi PDF & kapasitas |
| `tests/` | Unit, integrasi (DB sintetis), E2E Playwright |
| `docs/operasional/` | Panduan operasional & release notes |

## Aturan penting
- Database lokal berisi **data aktual**: tidak ada skrip reset generik; reset hanya untuk DB uji sintetis yang terdaftar eksak; migrasi operasional hanya lewat `npm run db:deploy` berpersetujuan.
- `.env`, `.local/`, `var/`, dump, data pegawai, dan tanda tangan **tidak pernah** masuk Git.
- Server operasional hanya loopback; tidak ada akses publik.

## Hak cipta & publikasi
Source code ini dipublikasikan atas persetujuan pemilik proyek untuk keperluan transparansi dan integrasi hosting. **Tidak ada lisensi open-source yang diberikan**: kecuali dinyatakan lain secara tertulis oleh pemegang hak, seluruh hak dilindungi. Kop surat Sekretariat Jenderal DPR RI (`assets/kop-surat.png`) disertakan atas izin pemilik proyek **semata-mata untuk dokumen resmi aplikasi ini** dan tidak boleh dipakai ulang. Font Arial **tidak** disertakan dan harus disediakan dengan lisensi yang sesuai. Dependensi pihak ketiga tunduk pada lisensinya masing-masing (lihat `package-lock.json`).

## Data
Repositori ini tidak memuat data pegawai, tanda tangan, token QR, kredensial, atau cadangan database. Semua fixture uji bersifat sintetis.

