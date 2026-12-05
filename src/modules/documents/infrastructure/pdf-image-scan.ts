import { createHash } from "node:crypto";

/**
 * M8 Closeout (KI-M8-01): deteksi murah aliran GAMBAR besar yang tertanam ganda dengan byte identik dalam satu PDF
 * hasil Chromium (Skia) — mis. kop yang sesekali tertanam dua kali dalam satu render. Hanya memindai kamus
 * `/Subtype /Image` (pencarian byte native) dan meng-hash isi aliran ≥ `minBytes`; tidak mem-parse PDF penuh.
 * Bila `true`, dokumen diteruskan ke worker B2 yang sama untuk penggabungan lossless; bila `false`, byte tidak disentuh.
 */
export const DUPLICATE_IMAGE_MIN_BYTES = 64 * 1024;

const NEEDLE = Buffer.from("/Subtype /Image", "latin1");
const LENGTH = /\/Length (\d{1,10})(?![\d ]*R)/;
const WIDTH = /\/Width (\d{1,6})/;
const HEIGHT = /\/Height (\d{1,6})/;

export function hasDuplicateLargeImages(pdf: Buffer, minBytes = DUPLICATE_IMAGE_MIN_BYTES): boolean {
  const seen = new Set<string>();
  let i = 0;
  while ((i = pdf.indexOf(NEEDLE, i)) !== -1) {
    const kw = pdf.indexOf("stream", i, "latin1");
    if (kw < 0) break;
    const dict = pdf.subarray(i, kw).toString("latin1");
    i = kw;
    const len = Number(LENGTH.exec(dict)?.[1] ?? NaN);
    if (!Number.isFinite(len) || len < minBytes) continue;
    let start = kw + 6;
    if (pdf[start] === 0x0d) start++;
    if (pdf[start] === 0x0a) start++;
    if (start + len > pdf.length) continue;
    const key = `${WIDTH.exec(dict)?.[1] ?? "?"}x${HEIGHT.exec(dict)?.[1] ?? "?"}:${createHash("sha256").update(pdf.subarray(start, start + len)).digest("hex")}`;
    if (seen.has(key)) return true;
    seen.add(key);
    i = start + len;
  }
  return false;
}
