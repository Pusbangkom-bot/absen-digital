import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { decodePng, encodePng } from "@/shared/image/png";

/**
 * Aset PDF dibaca server dari path tetap (bukan input pengguna).
 *
 * M6 (arahan PO): sumber kop = `assets/kop-surat.png` — aset baseline yang ditetapkan PO. Berkas sumber TIDAK diubah.
 * Enam sampel yang disetujui (DEC-078) memakai pita kop baris 218–535 berkas yang sama (crop lossless historis,
 * setara `clip-path: inset(30% 0 26% 0)` Formulirku; seluruh area tinta berada di y 228–527). Pita itu dipotong
 * di memori saat render — tanpa skala ulang, tanpa distorsi, rasio piksel asli dipertahankan — sehingga tampilan
 * kop identik dengan baseline. Lihat docs/milestones/M6/03 §2.
 *
 * Pengaman: hash, format, dan dimensi berkas diverifikasi; bila berkas diganti, render ditolak (fail-closed)
 * sampai aset baru ditinjau dan konstanta baseline diperbarui atas persetujuan PO.
 */
export const KOP_SOURCE_PATH = path.join(process.cwd(), "assets", "kop-surat.png");

export const KOP_BASELINE = {
  fileName: "kop-surat.png",
  sha256: "d7face62c62d867380d9b17ff79f3af013840f1d348e140357690bab7840815e",
  width: 2169,
  height: 725,
  /** Baris pertama & terakhir (inklusif) pita kop pada enam sampel DEC-078. */
  bandTop: 218,
  bandBottom: 535,
  /** SHA-256 pita hasil crop (byte-identik dengan crop historis `source-formulirku/kop-surat-cropped.png`). */
  bandSha256: "7457d2e532581c48366b7025677484094bf07797587a2992cb29607c5576621c",
} as const;

export type LoadedAsset = { bytes: Uint8Array; sha256: string; sourceSha256: string; width: number; height: number };

export class KopAssetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KopAssetError";
  }
}

/** Fungsi murni (diuji unit): verifikasi berkas kop lalu potong pita baseline tanpa skala ulang. */
export function prepareKop(source: Uint8Array): LoadedAsset {
  const sourceSha256 = createHash("sha256").update(source).digest("hex");
  if (sourceSha256 !== KOP_BASELINE.sha256) throw new KopAssetError("Berkas kop berbeda dari aset baseline yang ditetapkan; perlu peninjauan.");
  const img = decodePng(source, { maxBytes: 4 * 1024 * 1024, maxWidth: 4096, maxHeight: 4096 });
  if (img.width !== KOP_BASELINE.width || img.height !== KOP_BASELINE.height) throw new KopAssetError("Dimensi kop tidak sesuai baseline.");
  const rows = KOP_BASELINE.bandBottom - KOP_BASELINE.bandTop + 1;
  const rgb = new Uint8Array(img.width * rows * 3);
  for (let y = 0; y < rows; y++) {
    const src = (KOP_BASELINE.bandTop + y) * img.width * 4;
    const dst = y * img.width * 3;
    for (let x = 0; x < img.width; x++) {
      rgb[dst + x * 3] = img.rgba[src + x * 4]!;
      rgb[dst + x * 3 + 1] = img.rgba[src + x * 4 + 1]!;
      rgb[dst + x * 3 + 2] = img.rgba[src + x * 4 + 2]!;
    }
  }
  // Filter 0 + deflate level 9 = encoding crop historis → byte identik dengan pita yang dipakai enam sampel.
  const bytes = new Uint8Array(encodePng(img.width, rows, rgb, 2, 9));
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (sha256 !== KOP_BASELINE.bandSha256) throw new KopAssetError("Pita kop tidak identik dengan baseline.");
  return { bytes, sha256, sourceSha256, width: img.width, height: rows };
}

let kopCache: Promise<LoadedAsset> | null = null;

export function loadKop(): Promise<LoadedAsset> {
  kopCache ??= readFile(KOP_SOURCE_PATH)
    .then((buf) => prepareKop(new Uint8Array(buf)))
    .catch((err: unknown) => {
      kopCache = null;
      throw err;
    });
  return kopCache;
}

/**
 * M6.1 (RSK-71): siapkan kop saat server mulai (hook `register` Next) agar decode/encode PNG sinkron (±1,4 s,
 * sekali per proses) tidak menahan event loop saat permintaan unduh pertama. Gagal = diabaikan di sini
 * (permintaan unduh tetap fail-closed melalui `loadKop`).
 */
export async function warmDocumentAssets(): Promise<void> {
  await loadKop().catch(() => undefined);
}
