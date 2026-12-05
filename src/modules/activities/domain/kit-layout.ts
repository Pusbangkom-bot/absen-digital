/**
 * M6.1 Closeout — tata letak PDF Seminar Kit & validasi TINGGI baris (murni, tanpa I/O; dipakai server, UI, dan
 * template PDF agar satu sumber kebenaran).
 *
 * Aturan PO (Closeout §5.2): satu baris peserta tidak boleh terbelah antarhalaman, dan halaman pertama tidak boleh
 * nyaris kosong. Karena itu checklist terpanjang yang diizinkan harus muat di ruang baris pertama halaman 1
 * (setelah kop + identitas terpanjang + header tabel) pada KEDUA orientasi. Batas produk tetap 15 barang × 80
 * karakter; pemeriksaan tinggi hanya menolak kombinasi ekstrem (mis. label huruf kapital lebar) yang secara fisik
 * tidak muat, dengan pesan yang jelas — bukan pemotongan diam-diam.
 *
 * Lebar glyph = metrik Helvetica (metrik-kompatibel dengan Arial, font wajib PDF, DEC-077), satuan 1/1000 em.
 */

export type KitOrientation = "portrait" | "landscape";

/** Lebar kolom (%) dokumen Seminar Kit per orientasi. Jumlah = 100. */
export const KIT_PDF_COLUMNS: Record<KitOrientation, Record<"no" | "nama" | "nip" | "jabatan" | "unit" | "kit" | "ttd", number>> = {
  portrait: { no: 5, nama: 13, nip: 18, jabatan: 11, unit: 11, kit: 30, ttd: 12 },
  landscape: { no: 4, nama: 12, nip: 12, jabatan: 10, unit: 10, kit: 42, ttd: 10 },
};

/** Parameter tipografi sel checklist (px CSS @96 dpi) — dipakai template HTML apa adanya. */
export const KIT_PDF_TYPE = {
  fontPx: 10,
  lineHeight: 1.25,
  /** Jarak antarbarang (margin vertikal .ki). */
  itemGapPx: 2,
  /** Padding vertikal sel + garis. */
  cellPadPx: 10,
  /** Padding horizontal sel (kiri+kanan) + kotak centang + jarak. */
  hInsetPx: 8 + 9 + 4,
} as const;

const CONTENT_WIDTH_MM: Record<KitOrientation, number> = { portrait: 180, landscape: 267 };
const PX_PER_MM = 96 / 25.4;

/**
 * Ruang tinggi baris pertama di halaman 1 (px) — DIUKUR pada render Chromium dengan identitas TERPANJANG yang
 * diizinkan (nama kegiatan 300 karakter, penyelenggara 200, rentang tanggal lintas tahun), lalu dikurangi margin
 * keamanan (kalibrasi 4 Des 2026: Portrait muat ≤ 630 / gagal 670; Landscape muat ≤ 341 / gagal 349 px perkiraan).
 * Lihat `docs/milestones/M6.1/16_SEMINAR_KIT_LIMITS.md`.
 */
export const KIT_FIRST_PAGE_BUDGET_PX: Record<KitOrientation, number> = { portrait: 610, landscape: 325 };

/** Lebar teks label yang tersedia per orientasi (px), dengan cadangan 3 % untuk pembulatan renderer. */
export function kitTextWidthPx(o: KitOrientation): number {
  return (CONTENT_WIDTH_MM[o] * PX_PER_MM * KIT_PDF_COLUMNS[o].kit) / 100 - KIT_PDF_TYPE.hInsetPx;
}

// Helvetica WinAnsi: U+0020–U+007E dan U+00A0–U+00FF (1/1000 em). Karakter lain dianggap 1.000 (konservatif).
const W_ASCII = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
const W_LATIN1 = [278,333,556,556,556,556,260,556,333,737,370,556,584,333,737,333,400,584,333,333,333,556,537,278,333,333,365,556,834,834,834,611,667,667,667,667,667,667,1000,722,667,667,667,667,278,278,278,278,722,722,778,778,778,778,778,584,778,722,722,722,722,667,667,611,556,556,556,556,556,556,889,500,556,556,556,556,278,278,278,278,556,556,556,556,556,556,556,584,611,556,556,556,556,500,556,500];

function charEm(ch: string): number {
  const c = ch.codePointAt(0)!;
  if (c >= 32 && c <= 126) return W_ASCII[c - 32]! / 1000;
  if (c >= 160 && c <= 255) return W_LATIN1[c - 160]! / 1000;
  return 1;
}

export function textWidthPx(s: string, fontPx = KIT_PDF_TYPE.fontPx): number {
  let w = 0;
  for (const ch of s) w += charEm(ch);
  return w * fontPx * 1.015; // cadangan kecil untuk hinting/pembulatan
}

/** Jumlah baris label setelah pembungkusan kata (spasi), kata terlalu panjang dipecah per karakter (overflow-wrap:anywhere). */
export function labelLines(label: string, widthPx: number): number {
  const words = label.split(" ").filter(Boolean);
  if (!words.length) return 1;
  const space = textWidthPx(" ");
  let lines = 1;
  let cur = 0;
  for (const word of words) {
    let w = textWidthPx(word);
    const need = cur === 0 ? w : cur + space + w;
    if (need <= widthPx) {
      cur = need;
      continue;
    }
    if (cur > 0) {
      lines++;
      cur = 0;
    }
    if (w <= widthPx) {
      cur = w;
      continue;
    }
    // Kata lebih lebar dari kolom: dipecah per karakter.
    let acc = 0;
    for (const ch of word) {
      const cw = textWidthPx(ch);
      if (acc + cw > widthPx) {
        lines++;
        acc = cw;
      } else acc += cw;
    }
    cur = acc;
    w = acc;
  }
  return lines;
}

/** Perkiraan tinggi sel checklist (px) untuk orientasi tertentu. */
export function kitCellHeightPx(labels: ReadonlyArray<string>, o: KitOrientation): number {
  const width = kitTextWidthPx(o);
  const lh = KIT_PDF_TYPE.fontPx * KIT_PDF_TYPE.lineHeight;
  const lines = labels.reduce((n, l) => n + labelLines(l, width), 0);
  return lines * lh + labels.length * KIT_PDF_TYPE.itemGapPx + KIT_PDF_TYPE.cellPadPx;
}

export type KitFit = { orientation: KitOrientation; heightPx: number; budgetPx: number; fits: boolean };

/** Apakah checklist muat utuh pada baris pertama halaman 1 di KEDUA orientasi. */
export function kitPrintFit(labels: ReadonlyArray<string>): { ok: boolean; results: KitFit[] } {
  const results = (["portrait", "landscape"] as const).map((o) => {
    const heightPx = Math.ceil(kitCellHeightPx(labels, o));
    return { orientation: o, heightPx, budgetPx: KIT_FIRST_PAGE_BUDGET_PX[o], fits: heightPx <= KIT_FIRST_PAGE_BUDGET_PX[o] };
  });
  return { ok: results.every((r) => r.fits), results };
}
