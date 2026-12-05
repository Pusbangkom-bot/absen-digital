/**
 * Aturan tanda tangan (M4 §7). Fungsi murni — tanpa I/O.
 * Batas teknis = TD-M4-01..03 (usulan awal, dapat disesuaikan PO). Tanda tangan sederhana berbasis goresan
 * pengguna, BUKAN TTE tersertifikasi; pemeriksaan ini tidak membuktikan identitas atau keaslian goresan.
 */
export const SIGNATURE_LIMITS = {
  /** Data PNG ter-decode (byte berkas) maksimum: 1 MiB. */
  maxBytes: 1_048_576,
  maxWidth: 2048,
  maxHeight: 1024,
  minWidth: 120,
  minHeight: 60,
  /** Panjang base64 maksimum untuk 1 MiB (tanpa prefiks data URL). */
  maxBase64Chars: Math.ceil(1_048_576 / 3) * 4,
  /** Batas badan permintaan submit SEBELUM parsing JSON (base64 + identitas + overhead). */
  maxRequestBytes: 1_500_000,
  /** Minimum piksel "tinta" (gelap & tidak transparan). */
  minInkPixels: 60,
  /** Minimum rasio tinta terhadap luas kanvas. */
  minInkRatio: 0.0004,
  /** Minimum bentang goresan (piksel) pada sumbu terpanjang. */
  minExtent: 16,
} as const;

export type InkStats = { ink: number; extent: number; ratio: number };

/** Hitung piksel tinta: alpha ≥ 64 dan luminans ≤ 160 (goresan gelap). Latar putih/transparan bukan tinta. */
export function analyzeInk(rgba: Uint8Array, width: number, height: number): InkStats {
  let ink = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const a = rgba[i + 3]!;
      if (a < 64) continue;
      const lum = 0.2126 * rgba[i]! + 0.7152 * rgba[i + 1]! + 0.0722 * rgba[i + 2]!;
      if (lum > 160) continue;
      ink++;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  const extent = ink ? Math.max(maxX - minX + 1, maxY - minY + 1) : 0;
  return { ink, extent, ratio: ink / (width * height) };
}

export function inkSufficient(s: InkStats): boolean {
  return s.ink >= SIGNATURE_LIMITS.minInkPixels && s.ratio >= SIGNATURE_LIMITS.minInkRatio && s.extent >= SIGNATURE_LIMITS.minExtent;
}

/** Ambil base64 PNG dari data URL `data:image/png;base64,` (satu-satunya prefiks yang diterima) atau base64 polos. */
export function parsePngBase64(input: string): string | null {
  const s = input.startsWith("data:") ? (input.startsWith("data:image/png;base64,") ? input.slice(22) : null) : input;
  if (s === null || s.length === 0 || s.length % 4 !== 0) return null;
  if (s.length > SIGNATURE_LIMITS.maxBase64Chars) return null;
  return /^[A-Za-z0-9+/]+={0,2}$/.test(s) ? s : null;
}
