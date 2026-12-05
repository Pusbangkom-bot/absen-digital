# Panduan Operasional — Absen Digital

Panduan mandiri untuk memasang, menjalankan, memelihara, dan memulihkan aplikasi pada komputer lokal (Windows). Riwayat pembangunan lengkap (M0–M8) **tidak** berada di repositori ini; lihat `RELEASE_NOTES.md` untuk provenance dan lokasi arsip.

> Status: diterima teknis untuk **penggunaan lokal** (M8, DEC-235). **Belum siap produksi/hosting** — lihat §11.

## 1. Prasyarat & instalasi
- Node.js `26.13.1` (`.nvmrc`; `engine-strict`), npm 11.
- PostgreSQL 18 portabel di `.local/pgsql` dengan data di `.local/pgdata` (127.0.0.1:5442). Folder `.local/` **tidak** ada di Git; pada komputer baru siapkan cluster PostgreSQL 18 lokal ke folder tersebut (role `absen_app`, database operasional & uji) sebelum langkah berikut.
- Chromium Playwright `1.65.1` (dipakai renderer PDF server-side): `npx playwright install chromium`.
- Font **Arial** harus tersedia di sistem (wajib untuk PDF; tidak didistribusikan di repo).

```
npm ci                      # dependensi persis sesuai package-lock.json
npx prisma generate         # npm 11 dapat menahan install script → jalankan manual
copy .env.example .env      # isi nilai secara lokal; JANGAN di-commit
```
Variabel `.env`: `DATABASE_URL` (DB operasional), `TEST_DATABASE_URL` (DB uji sintetis), `APP_BASE_URL` (asal QR; lokal `http://localhost:3100`), `NEXT_TELEMETRY_DISABLED=1`. Password admin **tidak** disimpan di `.env`.

## 2. Menjalankan & menghentikan
| Tindakan | Perintah |
|---|---|
| PostgreSQL lokal | `npm run db:start` · `npm run db:status` · `npm run db:stop` |
| Status skema (hanya baca) | `npm run db:migrate:status` |
| Build | `npm run build` (menulis `.next`) — **hanya saat server :3100 berhenti** |
| Server | `npm run start` → `http://localhost:3100` (mengikat **127.0.0.1** saja) |

Urutan aman: (1) cek port `netstat -ano | findstr :3100` — bila sudah ada pendengar, server sudah berjalan, jangan jalankan lagi (penyebab `EADDRINUSE`); (2) log awal harus memuat `startup.preflight.ok` (preflight menolak build × skema yang tidak cocok dan **tidak** pernah memigrasi otomatis).
**EADDRINUSE:** identifikasi pemilik port (`Get-NetTCPConnection -LocalPort 3100 -State Listen` → `Get-CimInstance Win32_Process -Filter "ProcessId=<pid>" | Select CommandLine`). Hentikan hanya bila jelas proses `next start` proyek ini (`taskkill /PID <pid> /T`); proses lain → jangan dibunuh.
Build uji/kandidat **wajib** ke folder terpisah: `NEXT_DIST_DIR=.next-<label> npm run build` — jangan pernah membangun ke `.next` yang sedang dilayani.

## 3. Akun administrator
`npm run admin:password` (input tersembunyi, minimal 12 karakter, Argon2id). Satu akun bersama; sesi idle 30 menit, maksimum 12 jam. Jangan pernah mengirim password lewat chat/dokumen.

## 4. Backup & uji pulih (kebijakan DEC-225 — wajib sebelum SETIAP perubahan versi: build atau migrasi)
1. Hentikan server :3100; pastikan tidak ada job finalisasi/pengisian berjalan.
2. `BACKUP_LABEL=pre_<label> node scripts/m7-backup-verify.mjs absen_dev absen_restore_<label_unik>` → dump `var/backup/absen_dev_pre_<label>_<waktu>.dump` + SHA-256, dipulihkan ke DB salinan **baru** (tidak pernah DROP), agregat & checksum harus identik (`restoreDiff: []`).
3. `node scripts/m8-extra-checksums.mjs absen_dev absen_restore_<label_unik>` → `beda: []`.
4. Integritas: `node scripts/m7-db-integrity.mjs absen_dev` → `ok: true` (read-only).
Berkas dump & salinan **dipertahankan**; penghapusan hanya atas keputusan PO dengan nama eksak.

## 5. Migrasi terkendali (TD-M8-30)
Tidak ada skrip reset/migrate generik. `npm run db:deploy`: tanpa migrasi tertunda → tidak ada perubahan; DB sintetis sekali pakai → deploy langsung; `absen_dev`/UAT → wajib `npm run db:deploy -- --persetujuan var/ops/<label>.json`:
```json
{
  "database": "absen_dev",
  "migrations": ["<nama migrasi tertunda persis, urut>"],
  "otorisasiPO": "DEC-xxx — <ringkas>",
  "jendelaPemeliharaan": { "mulai": "2027-01-10T19:00:00+07:00", "selesai": "2027-01-10T21:00:00+07:00" },
  "cadangan": { "berkas": "var/backup/<dump>.dump", "sha256": "<64 hex>" },
  "ujiPulih": { "database": "absen_restore_<label_unik>", "diverifikasiPada": "2027-01-10T19:20:00+07:00" },
  "rencanaPemulihan": "docs/operasional/PANDUAN_OPERASIONAL.md"
}
```
Skrip memverifikasi: target & daftar migrasi sama persis; nomor DEC; sekarang di dalam jendela (≤ 6 jam); dump di `var/backup/` ber-SHA cocok, ≤ 24 jam & lebih baru dari migrasi terakhir; DB uji pulih ada dan riwayat migrasinya sama; dokumen pemulihan ada; server :3100 berhenti. Pasca-deploy diverifikasi otomatis. Setelah migrasi: perbarui `EXPECTED_MIGRATIONS` (`src/shared/startup/expected-schema.ts`) pada build yang sama.
**Pengaman** (`scripts/lib/db-guard.ts`): URL kanonis (loopback, port 5442, hanya `schema=public`), allowlist nama **eksak** untuk reset (`absen_test`, `absen_m6pdf_test`, `absen_m61load_test`, `absen_m8fc_test`; UAT `absen_m8uat_test` hanya dengan `--konfirmasi-reset=absen_m8uat_test`), `absen_dev` & salinan data aktual selalu ditolak, identitas koneksi aktual (database/schema/port/alamat/`system_identifier` cluster `.local/pgdata`) diverifikasi pada koneksi yang menjalankan operasi. **Dilarang** memanggil langsung `prisma migrate reset/dev`, `db push`, DROP/TRUNCATE atau `pg_restore --clean` pada DB aktual — pengaman tidak dapat mencegah CLI mentah (RSK-88).

## 6. Instance UAT (data sintetis, terpisah dari operasional)
1. `NEXT_DIST_DIR=.next-uat npm run build` (sekali per versi kode).
2. Isi/isi ulang DB UAT: `npx tsx scripts/m8c-uat.ts setup --konfirmasi-reset=absen_m8uat_test` (kredensial acak → `var/uat/AKUN-UAT.txt`, tidak dicetak).
3. `scripts\uat\Mulai-UAT-M8.cmd` → `http://127.0.0.1:3101` (loopback); berhenti: `scripts\uat\Hentikan-UAT-M8.cmd`.
Host `127.0.0.1` ≠ `localhost` sehingga cookie tidak tercampur dengan :3100.

## 7. Rollback kode (tanpa menyentuh database)
Hentikan :3100 → backup (§4) → checkout commit sebelumnya → `npm ci` → `npx prisma generate` → `npm run build` → `npm run start`. Preflight menolak build yang tidak cocok dengan skema (`SCHEMA_AHEAD/BEHIND`). Rollback **database** hanya dari dump atas keputusan PO; tidak pernah otomatis. Riwayat Git pembangunan & build rollback lama tersedia di arsip (lihat `RELEASE_NOTES.md`).

## 8. Pengujian & regresi (hanya DB sintetis)
`npm run typecheck` · `npm run lint` · `npm run test:unit` · `npm run test:int` (mereset `TEST_DATABASE_URL`, allowlist eksak) · `npm run test:pdf` · `npm audit` / `npm audit --omit=dev`.
E2E: `NEXT_DIST_DIR=.next-e2e npm run build` lalu `NEXT_DIST_DIR=.next-e2e E2E_PORT=3102 npx playwright test` (jangan port 3100). Keluaran uji (screenshot, PDF, perf) → `var/test-artifacts/` (tidak di Git).
Regresi PDF: `npx tsx scripts/m6-pdf-samples.ts`, `scripts/m61-pdf-samples.ts`, `scripts/m7-archive-samples.ts` (DB `absen_m6pdf_test`); perbandingan raster `node scripts/pdf-compare.mjs`, struktural `node scripts/m8-pdf-structural-compare.mjs`.
Kapasitas (ulang bila runtime/dependensi/konfigurasi performa/skema berubah): `scripts/m61-t5.ts` (T5 3.174 × 30), `scripts/m61-mixed-load.ts`, `scripts/m7-capacity.ts`. Ambang lokal (DEC-228, ditetapkan pasca-ukur): submit normal p95 ≤ 1 s; saat PDF besar p95 ≤ 3 s, maks ≤ 5 s; monitoring saat PDF besar p95 ≤ 1 s, maks ≤ 2 s; event loop selama merge p95 ≤ 100 ms, maks ≤ 1 s; kegagalan beban valid 0; integritas 0. Uji besar butuh commit memori bebas idle ≥ 5 GB.

## 9. Data lokal — tidak pernah masuk Git
`.env` (kredensial), `.local/` (PostgreSQL & data), `var/backup/` (dump), `var/uat/` (akun UAT sintetis), `var/ops/` (berkas persetujuan), `database pegawai/` (sumber data pegawai aktual, read-only), `node_modules/`, `.next*/`. Tanda tangan & arsip PDF final hanya di database. Jangan menyalin nama/NIP/TTD aktual ke dokumen, log, screenshot, atau fixture.

## 10. Keamanan & jaringan
- Server operasional hanya loopback (`npm run start` → 127.0.0.1). QR operasional = `APP_BASE_URL`.
- Uji lintas perangkat hanya dengan instance UAT sintetis di jaringan tepercaya, aturan firewall sementara yang dibatasi IP/subnet, lalu dicabut. Tanpa akses internet publik, port forwarding, tunnel, atau Wi-Fi publik.
- Pastikan aturan firewall host tidak mengizinkan koneksi masuk ke Node.js dari jaringan publik; perubahan firewall hanya oleh administrator.
- CSP ketat, CSRF untuk mutasi admin, rate limit publik, NIP tidak pernah di URL/log, TTD append-only, audit append-only.

## 11. Batas & prasyarat sebelum produksi/hosting
Paket ini **bukan** paket siap hosting. Sebelum produksi (target berikutnya: kajian Netlify, belum disetujui): runtime Linux/serverless & Chromium, Arial & lisensi, worker PDF & job finalisasi yang tahan restart, batas durasi/memori/ukuran untuk PDF besar (T5 lokal: 4.770/6.840 halaman, 66,7/84,6 MB, 266,9/282,3 s), PostgreSQL terkelola & pooling, private storage, role DB least-privilege & pengaman DB non-lokal (pengaman saat ini mengikat cluster `.local`), HTTPS & domain QR, multi-instance, backup cloud, tata kelola data instansi, kop resmi (OD-11), dan pemeriksaan manual MAN-01–07 (zoom 200 % nyata, keyboard, pembaca layar, perangkat fisik & TTD jari, cetak A4 P/L, Firefox/Safari, LAN) — semuanya **NOT RUN**.
