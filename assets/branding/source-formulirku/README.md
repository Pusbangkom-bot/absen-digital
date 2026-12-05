# Kop resmi — salinan dari source Formulirku (M1)

Ditambahkan pada M1 atas arahan PO (M1 §4, DEC-076). Berkas di folder induk (`../kop-surat-formulirku*.png`, hasil ekstraksi M0) **dipertahankan sebagai pembanding**.

| Berkas | Asal | Dimensi | Byte | SHA-256 |
|---|---|---|---|---|
| `kop-surat.png` | Salinan byte-identik `public/kop-surat.png` source Formulirku (dibaca read-only) | 2169×725 | 899.559 | `d7face62c62d867380d9b17ff79f3af013840f1d348e140357690bab7840815e` |
| `kop-surat-cropped.png` | Crop lossless baris 218–535 dari `kop-surat.png` (`scripts/lib/png.mjs`) | 2169×318 | 529.146 | `7457d2e532581c48366b7025677484094bf07797587a2992cb29607c5576621c` |

- Pembandingan piksel: `kop-surat.png` ≡ `../kop-surat-formulirku.png` (0 byte piksel berbeda); `kop-surat-cropped.png` ≡ `../kop-surat-formulirku-cropped.png`.
- Cropping: 30% atas dan 26% bawah (setara `clip-path: inset(30% 0 26% 0)` Formulirku). Lambang, dua baris nama instansi, alamat, kontak, dan garis bawah utuh (diperiksa visual pada render PDF PoC).
- PDF PoC memakai `kop-surat-cropped.png`. Jangan menggambar ulang lambang. Penggunaan produksi menunggu OD-11.
