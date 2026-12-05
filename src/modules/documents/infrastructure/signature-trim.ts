import { createHash } from "node:crypto";
import { decodePng } from "@/shared/image/png";

/**
 * M6 Closeout — proporsi tanda tangan: kanvas pengisian sering jauh lebih besar dari goresan sehingga TTD tampak
 * kecil di sel PDF. Di sini hanya dihitung KOTAK TINTA (bounding box) untuk dipakai CSS `object-view-box` saat render.
 * - Byte PNG tersimpan TIDAK diubah dan tidak di-encode ulang; tidak ada skala/distorsi (rasio goresan dipertahankan).
 * - Piksel dihitung tinta bila alfa ≥ 16 dan luminans ≤ 230 (latar putih/transparan bukan tinta; goresan anti-alias
 *   tipis ikut) — tidak ada goresan yang dibuang. Margin 6 % sisi terpanjang kotak (min. 4 px), dibatasi tepi kanvas.
 * - Hanya dipotong bila kotak tinta < 85 % luas kanvas; tanpa tinta → tidak dipotong.
 * - Cache per SHA-256 byte (PNG append-only → hasil deterministik).
 */
export type ViewBox = { top: number; right: number; bottom: number; left: number };

const LIMITS = { maxBytes: 2 * 1024 * 1024, maxWidth: 4096, maxHeight: 4096 };
const CACHE_MAX = 100_000;
const cache = new Map<string, ViewBox | null>();

export function inkViewBox(png: Uint8Array): ViewBox | null {
  const key = createHash("sha256").update(png).digest("hex");
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  let result: ViewBox | null = null;
  try {
    const { width: w, height: h, rgba } = decodePng(png, LIMITS);
    let minX = w;
    let minY = h;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < h; y++) {
      const row = y * w * 4;
      for (let x = 0; x < w; x++) {
        const i = row + x * 4;
        if (rgba[i + 3]! < 16) continue;
        if (0.2126 * rgba[i]! + 0.7152 * rgba[i + 1]! + 0.0722 * rgba[i + 2]! > 230) continue;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    if (maxX >= 0) {
      const pad = Math.max(4, Math.round(0.06 * Math.max(maxX - minX + 1, maxY - minY + 1)));
      const l = Math.max(0, minX - pad);
      const t = Math.max(0, minY - pad);
      const r = Math.min(w - 1, maxX + pad);
      const b = Math.min(h - 1, maxY + pad);
      if ((r - l + 1) * (b - t + 1) < 0.85 * w * h) result = { top: t, right: w - 1 - r, bottom: h - 1 - b, left: l };
    }
  } catch {
    result = null; // PNG telah diverifikasi integritasnya; galat decode tidak menghapus TTD — cukup tanpa pemotongan.
  }
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
  cache.set(key, result);
  return result;
}
