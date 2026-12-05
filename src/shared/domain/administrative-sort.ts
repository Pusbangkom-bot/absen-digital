/**
 * ADMINISTRATIVE SORTING ENGINE — satu-satunya sumber kebenaran urutan orang (DEC-047, DEC-091–093).
 * Dipakai Database Pegawai, Database Eksternal, PDF (M1/M6), dan pemilihan peserta (M3+).
 * Spesifikasi: docs/milestones/M2/05_ADMINISTRATIVE_SORTING_SPEC.md.
 *
 * Paritas Opsi A dengan `sortPegawai` Formulirku (dibaca read-only, DEC-076):
 *   1) Kelompok: internal & eksternal lengkap (NIP valid + golongan + jabatan) → eksternal tidak lengkap (DEC-093, DEC-106).
 *   2) Tingkat jabatan Eselon I → II → III → IV → Non-Eselon (tingkat terstruktur; dideteksi dari teks jabatan
 *      dengan pola Formulirku + "Kepala Badan Keahlian" = Eselon I (DEC-102); dapat dikoreksi admin).
 *   3) Golongan: seluruh PNS (IV/e→I/a) lalu seluruh PPPK (XVII→I), lalu tanpa golongan — DEC-101 (OD-26),
 *      tanpa penyetaraan PNS↔PPPK (DEC-092).
 *   4) Usia: tanggal lahir dari NIP berstruktur 18 digit dengan tanggal sah, tertua dulu; tidak dapat
 *      diturunkan → setelahnya (usia tidak dikarang, DEC-106).
 *   5) Nama A–Z (kolasi setara `localeCompare('id', {sensitivity:'base'})`).
 *   6) Penentu stabil: id.
 * Kelompok eksternal tidak lengkap diurutkan nama A–Z lalu id (usulan default terdokumentasi).
 *
 * Urutan dinyatakan sebagai `sortKey` (string) yang dibandingkan per code point; basis data menyimpan
 * kunci yang SAMA (kolom `sort_key`, COLLATE "C") sehingga urutan daftar = urutan komparator.
 */
import { birthDateFromNip, isValidNip } from "./nip";
import { pnsScore, pppkNumber, rankFromText, type Rank } from "./rank";

export type PositionLevel = "ESELON_I" | "ESELON_II" | "ESELON_III" | "ESELON_IV" | "NON_ESELON";
export type PersonKind = "INTERNAL" | "EXTERNAL";

/**
 * Versi format/aturan `sort_key`. Naikkan setiap kali aturan berubah, lalu jalankan
 * `npm run master:recompute` agar kolom turunan di DB dihitung ulang dengan fungsi yang sama.
 *  - v1: M2.
 *  - v2: closeout M2 — OD-26 dikunci (DEC-101), "Kepala Badan Keahlian" = Eselon I (DEC-102),
 *        kelengkapan eksternal memakai NIP valid 6–32 digit (DEC-106).
 */
export const SORT_KEY_VERSION = 2;

export type SortablePerson = {
  id: string;
  name: string;
  nip: string | null;
  /** Bawaan: INTERNAL (snapshot PDF M1 tanpa jenis diperlakukan internal). */
  kind?: PersonKind | null;
  positionTitle?: string | null;
  /** null/undefined = Non-Eselon. */
  positionLevel?: PositionLevel | null;
  /** Kanonik "III/b" (PNS) atau "IX" (PPPK). */
  rankGrade?: string | null;
  /** "YYYY-MM-DD" dari sumber sah. Bila null, diturunkan dari NIP valid. */
  birthDate?: string | null;
};

const TIER: Record<PositionLevel, number> = { ESELON_I: 1, ESELON_II: 2, ESELON_III: 3, ESELON_IV: 4, NON_ESELON: 5 };

export function tierOf(level: PositionLevel | null | undefined): number {
  return level ? TIER[level] : 5;
}

/** Urutan golongan (lebih kecil = lebih dulu), 3 digit. PNS 55..89 selalu sebelum PPPK 183..199 (DEC-101). */
export function rankOrder(rank: Rank | null): number {
  if (!rank) return 999;
  if (rank.scheme === "PNS") {
    const s = pnsScore(rank.grade);
    return s < 0 ? 999 : 100 - s; // 55..89
  }
  const n = pppkNumber(rank.grade);
  return n < 1 ? 999 : 200 - n; // 183..199
}

/** Skor kompatibel M1: IV/e = 45 … I/a = 11; PPPK/tidak ada = -1. */
export function rankScore(grade: string | null | undefined): number {
  const r = rankFromText(grade);
  return r && r.scheme === "PNS" ? pnsScore(r.grade) : -1;
}

/** Eksternal "lengkap" (DEC-093, DEC-106): NIP valid (6–32 digit), golongan valid, dan jabatan terisi. */
export function isExternalComplete(p: SortablePerson): boolean {
  return isValidNip(p.nip) && rankFromText(p.rankGrade) !== null && !!p.positionTitle?.trim();
}

export function sortGroup(p: SortablePerson): 0 | 1 {
  return p.kind === "EXTERNAL" && !isExternalComplete(p) ? 1 : 0;
}

// Urutan kolasi ICU (root/'id', tingkat primer) untuk ASCII, diverifikasi terhadap Intl.Collator di uji unit.
const COLLATION_ORDER = " _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$0123456789abcdefghijklmnopqrstuvwxyz";
const RANK = new Map([...COLLATION_ORDER].map((ch, i) => [ch, i]));

/**
 * Kunci nama untuk pengurutan: tanpa diakritik, huruf kecil, spasi dirapikan, lalu setiap karakter
 * dipetakan ke peringkat kolasinya. Hanya untuk mengurutkan — tampilan nama resmi tidak berubah.
 */
export function nameSortKey(name: string): string {
  const base = name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
  let out = "";
  for (const ch of base) {
    const r = RANK.get(ch);
    out += r !== undefined ? String.fromCharCode(0x21 + r) : String.fromCodePoint(0x100 + ch.codePointAt(0)!);
  }
  return out;
}

function birthKey(p: SortablePerson): string {
  if (p.birthDate && /^\d{4}-\d{2}-\d{2}$/.test(p.birthDate)) return p.birthDate.replace(/-/g, "");
  const t = birthDateFromNip(p.nip);
  return t === null ? "99999999" : new Date(t).toISOString().slice(0, 10).replace(/-/g, "");
}

/** Kunci urut administratif. Dibandingkan per code point (setara COLLATE "C" di PostgreSQL). */
export function administrativeSortKey(p: SortablePerson): string {
  const group = sortGroup(p);
  if (group === 1) return `1|${nameSortKey(p.name)}`;
  const tier = tierOf(p.positionLevel);
  const rank = String(rankOrder(rankFromText(p.rankGrade))).padStart(3, "0");
  return `0|${tier}|${rank}|${birthKey(p)}|${nameSortKey(p.name)}`;
}

function codePointCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareAdministrative(a: SortablePerson, b: SortablePerson): number {
  return codePointCompare(administrativeSortKey(a), administrativeSortKey(b)) || codePointCompare(a.id, b.id);
}

export function sortAdministrative<T extends SortablePerson>(list: readonly T[]): T[] {
  const keyed = list.map((item) => ({ item, key: administrativeSortKey(item) }));
  keyed.sort((x, y) => codePointCompare(x.key, y.key) || codePointCompare(x.item.id, y.item.id));
  return keyed.map((k) => k.item);
}

/** Urut nama A–Z (opsi tampilan daftar), penentu stabil id. */
export function compareByName(a: SortablePerson, b: SortablePerson): number {
  return codePointCompare(nameSortKey(a.name), nameSortKey(b.name)) || codePointCompare(a.id, b.id);
}
