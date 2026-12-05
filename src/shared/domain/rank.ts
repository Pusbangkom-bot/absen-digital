/**
 * Golongan/ruang (DEC-092): PNS dan PPPK adalah dua skema TERPISAH. Tidak ada penyetaraan
 * otomatis antar-skema. Fungsi murni — dipakai master data, impor, dan mesin pengurutan.
 *
 *  - PNS : I/a–I/d, II/a–II/d, III/a–III/d, IV/a–IV/e (bentuk kanonik "III/a").
 *  - PPPK: I–XVII (angka Romawi tanpa huruf, bentuk kanonik "IX").
 *
 * Klasifikasi (DEC-105 / OD-30, konfirmasi PO atas data sumber):
 *  - PNS selalu berakhiran huruf ruang a/b/c/d/e ("III/a"; kapitalisasi & spasi dinormalkan).
 *  - Romawi atau angka Arab TANPA akhiran huruf = PPPK ("IX", "9" → PPPK IX). Termasuk "I" dan "III"
 *    tanpa huruf (ditandai `ambiguousRoman` agar pratinjau menampilkan catatan).
 *  - Kosong, "-", "0" → tanpa golongan. Nilai lain (mis. "IV/f", "III/", "Gol. 3") → galat, TIDAK
 *    pernah otomatis dianggap PPPK.
 */
export type RankScheme = "PNS" | "PPPK";
export type Rank = { scheme: RankScheme; grade: string };

const PNS_MAX_LETTER: Record<string, string> = { I: "d", II: "d", III: "d", IV: "e" };
export const PPPK_GRADES = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII", "XIII", "XIV", "XV", "XVI", "XVII"] as const;
export const PNS_GRADES: readonly string[] = (["I", "II", "III", "IV"] as const).flatMap((r) =>
  ["a", "b", "c", "d", "e"].filter((l) => l <= PNS_MAX_LETTER[r]!).map((l) => `${r}/${l}`),
);

export type RankParse =
  | { ok: true; rank: Rank | null; changed: boolean; ambiguousRoman: boolean }
  | { ok: false; reason: string };

const EMPTY = new Set(["", "-", "0"]);

/** Membaca teks golongan. Hanya menormalkan kapitalisasi & spasi; tidak pernah menebak nilai. */
export function parseRank(raw: string | null | undefined): RankParse {
  const original = (raw ?? "").trim();
  if (EMPTY.has(original)) return { ok: true, rank: null, changed: false, ambiguousRoman: false };
  const compact = original.replace(/\s+/g, "");
  const pns = /^(IV|III|II|I)\/([a-e])$/i.exec(compact);
  if (pns) {
    const roman = pns[1]!.toUpperCase();
    const letter = pns[2]!.toLowerCase();
    if (letter > PNS_MAX_LETTER[roman]!) return { ok: false, reason: `Golongan PNS ${roman}/${letter} tidak ada (maksimal ${roman}/${PNS_MAX_LETTER[roman]}).` };
    const grade = `${roman}/${letter}`;
    return { ok: true, rank: { scheme: "PNS", grade }, changed: grade !== original, ambiguousRoman: false };
  }
  const upper = compact.toUpperCase();
  if ((PPPK_GRADES as readonly string[]).includes(upper)) {
    return { ok: true, rank: { scheme: "PPPK", grade: upper }, changed: upper !== original, ambiguousRoman: ["I", "II", "III", "IV"].includes(upper) };
  }
  // Angka Arab tanpa huruf (OD-30): 1–17 → PPPK Romawi kanonik. Nol di depan ("09") tidak diterima (tidak ditebak).
  if (/^[1-9]\d?$/.test(compact)) {
    const n = Number(compact);
    if (n >= 1 && n <= PPPK_GRADES.length) return { ok: true, rank: { scheme: "PPPK", grade: PPPK_GRADES[n - 1]! }, changed: true, ambiguousRoman: false };
    return { ok: false, reason: `Golongan PPPK ${n} tidak ada (PPPK I–XVII).` };
  }
  return { ok: false, reason: "Golongan tidak dikenali. Gunakan format PNS (mis. III/a) atau PPPK (I–XVII / 1–17)." };
}

/** Skor PNS: IV/e = 45 … I/a = 11 (lebih besar = lebih tinggi). */
export function pnsScore(grade: string): number {
  const m = /^(IV|III|II|I)\/([a-e])$/.exec(grade);
  if (!m) return -1;
  return ({ IV: 4, III: 3, II: 2, I: 1 } as Record<string, number>)[m[1]!]! * 10 + (m[2]!.charCodeAt(0) - 96);
}

/** Nomor PPPK 1–17 (lebih besar = lebih tinggi). */
export function pppkNumber(grade: string): number {
  return (PPPK_GRADES as readonly string[]).indexOf(grade) + 1;
}

/** Mengenali skema dari bentuk kanonik/teks lama (mis. snapshot PDF M1 "III/b"). */
export function rankFromText(text: string | null | undefined): Rank | null {
  const p = parseRank(text);
  return p.ok ? p.rank : null;
}

export function formatRank(rank: Rank | null): string {
  if (!rank) return "-";
  return rank.scheme === "PPPK" ? `PPPK ${rank.grade}` : rank.grade;
}
