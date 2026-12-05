/**
 * NIP (FR-MD-07, docs/06 §5; closeout M2, DEC-106 — NIP tidak dibatasi tepat 18 digit):
 * selalu string, tidak pernah angka, bukan kunci utama. Fungsi murni.
 *
 * Panjang yang diterima: NIP_MIN_LENGTH–NIP_MAX_LENGTH digit (angka saja, nol di depan dipertahankan).
 *  - Batas bawah 6 = panjang terpendek pada Master Database Pegawai aktual (pemeriksaan closeout M2:
 *    6, 8, 14, 16, 18 digit). Mencegah isian sisa seperti "12" lolos sebagai identitas.
 *  - Batas atas 32 = kapasitas kolom `person.nip varchar(32)`: ±1,8× panjang terpanjang di sumber (18),
 *    memberi ruang identitas lain tanpa membuka input tak terbatas. Tata letak PDF diuji sampai batas ini.
 * Tidak ada pemotongan, tidak ada penambahan nol, tidak ada rekonstruksi digit.
 */
export const NIP_MIN_LENGTH = 6;
export const NIP_MAX_LENGTH = 32;
export const NIP_PATTERN = new RegExp(`^\\d{${NIP_MIN_LENGTH},${NIP_MAX_LENGTH}}$`);
/** Struktur NIP ASN 18 digit (YYYYMMDD lahir + YYYYMM TMT + jenis kelamin + urut) — satu-satunya yang memuat tanggal lahir. */
export const NIP_STRUCTURED_LENGTH = 18;

/** NIP yang memenuhi aturan penyimpanan (angka saja, 6–32 digit). */
export function isValidNip(nip: string | null | undefined): nip is string {
  return typeof nip === "string" && NIP_PATTERN.test(nip);
}

/** NIP berstruktur 18 digit (hanya untuk penurunan tanggal lahir — bukan syarat validitas). */
export function isNip18(nip: string | null | undefined): nip is string {
  return typeof nip === "string" && nip.length === NIP_STRUCTURED_LENGTH && /^\d+$/.test(nip);
}

/**
 * Tanggal lahir (epoch ms UTC) dari 8 digit pertama NIP berstruktur 18 digit (YYYYMMDD).
 * Null bila NIP bukan 18 digit (strukturnya tidak memuat tanggal lahir) atau tanggal kalender
 * tidak valid — usia tidak pernah dikarang; pengurutan memakai fallback stabil (nama → id).
 */
export function birthDateFromNip(nip: string | null | undefined): number | null {
  if (!isNip18(nip)) return null;
  const y = Number(nip.slice(0, 4));
  const m = Number(nip.slice(4, 6));
  const d = Number(nip.slice(6, 8));
  if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const t = Date.UTC(y, m - 1, d);
  const probe = new Date(t);
  if (probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) return null;
  return t;
}

/** "YYYY-MM-DD" dari NIP valid, atau null. */
export function birthDateIsoFromNip(nip: string | null | undefined): string | null {
  const t = birthDateFromNip(nip);
  return t === null ? null : new Date(t).toISOString().slice(0, 10);
}

/**
 * Masking untuk log, audit, dan tampilan yang tidak memerlukan NIP lengkap:
 * hanya 4 digit terakhir yang terlihat. NIP kosong → "-".
 */
export function maskNip(nip: string | null | undefined): string {
  if (!nip) return "-";
  const tail = nip.slice(-4);
  return `${"*".repeat(Math.max(0, nip.length - 4))}${tail}`;
}
