# Release Notes — Clean Release Lokal (pasca-M8)

**Status:** baseline lokal bersih untuk ditinjau PO. **Bukan** rilis publik (versi 1.0.0 belum diterbitkan), bukan izin produksi/hosting.

## Provenance
- Sumber aplikasi identik secara runtime dengan baseline M8 yang diterima PO: commit pembangunan `374a30b` (tag `m8-implemented`, M8 Final Closure — DEC-228–235). `src/`, `prisma/` (schema + 14 migrasi), `workers/`, `next.config.ts`, `package.json` dan `package-lock.json` tidak berubah.
- Perubahan pengemasan (tooling/dokumen saja): rekam jejak pembangunan dipindahkan ke arsip; keluaran uji dialihkan ke `var/test-artifacts/`; instance UAT memakai build `.next-uat`; raster PDF referensi audit Formulirku menjadi opsional (`PDF_REFERENCE_PDF`); dokumentasi operasional ringkas (`docs/operasional/`).
- Gate kapasitas M8 (T5 Portrait/Landscape, Mixed-load HTTP) diwarisi dari baseline karena runtime setara; tidak diulang.

## Fungsi yang diterima (dipertahankan)
Login akun admin tunggal; Data Master pegawai/eksternal + impor Excel; enam jenis kegiatan; wizard & ruang kerja kegiatan; jadwal & penugasan pengajar; QR stabil per form; pengisian publik dengan tanda tangan; Seminar Kit & Check-in pelatihan; Monitoring (pusat, per sesi, matriks adaptif); PDF Daftar Hadir A4 Portrait/Landscape (Arial, kop resmi, worker merge); finalisasi & arsip immutable, buka kembali, isi ulang individual; hapus tanda tangan/kegiatan beralasan; Riwayat Aktivitas & audit append-only; startup preflight; pengaman DB tooling.

## Arsip pembangunan
Seluruh riwayat (Git lengkap: commit, tag, branch, reflog, worktree; master prompt; laporan M0–M8; decision log & risk register; screenshot; log & bukti uji; benchmark; build lama) disimpan **di luar** repositori ini pada arsip privat pemilik proyek. Aplikasi tidak bergantung pada arsip tersebut.

## Risiko residual utama
RSK-87 (firewall host, sebagian), RSK-88 (CLI DB mentah; role DB belum dipisah), RSK-89 (MAN-01–07 NOT RUN), RSK-05/OD-23 (Arial & lisensi hosting), RSK-33/OD-11 (provenans kop), RSK-81 (multi-instance), OD-10 (tata kelola cloud). Langkah berikut setelah PO menerima paket ini: **kajian kesiapan Netlify** (bukan deploy otomatis).
