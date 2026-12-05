import { crc32, deflateSync, inflateSync } from "node:zlib";

/**
 * Codec PNG minimal & terbatas (M4, DEC-074/TD-M4): hanya memakai `node:zlib` bawaan — tanpa dependensi.
 * Dipakai untuk (a) validasi + encode ulang tanda tangan di server dan (b) mengekspor QR sebagai PNG.
 *
 * Pertahanan:
 * - batas ukuran berkas SEBELUM parsing; dimensi dibaca dari IHDR SEBELUM alokasi buffer piksel;
 * - CRC setiap chunk diverifikasi; chunk kritis tak dikenal, PLTE/palet, interlace, dan bit depth ≠ 8 ditolak;
 * - IDAT di-inflate dengan `maxOutputLength` = ukuran mentah yang diharapkan (anti decompression bomb);
 * - data setelah IEND, chunk berlebihan, atau panjang data tak cocok ditolak;
 * - chunk tambahan (metadata teks/EXIF/ICC) diabaikan dan TIDAK ikut di-encode ulang.
 */
export const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export type PngLimits = { maxBytes: number; maxWidth: number; maxHeight: number; minWidth?: number; minHeight?: number; maxChunks?: number };
export type DecodedPng = { width: number; height: number; colorType: number; rgba: Uint8Array };

export type PngErrorReason = "TOO_LARGE" | "NOT_PNG" | "CORRUPT" | "UNSUPPORTED" | "DIMENSIONS" | "BOMB";

export class PngError extends Error {
  readonly reason: PngErrorReason;
  constructor(reason: PngErrorReason, message: string) {
    super(message);
    this.name = "PngError";
    this.reason = reason;
  }
}

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 };

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

export function decodePng(buf: Uint8Array, limits: PngLimits): DecodedPng {
  if (buf.length > limits.maxBytes) throw new PngError("TOO_LARGE", "Ukuran gambar melebihi batas.");
  if (buf.length < PNG_SIGNATURE.length + 25 + 12) throw new PngError("NOT_PNG", "Bukan berkas PNG.");
  const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  if (!b.subarray(0, 8).equals(PNG_SIGNATURE)) throw new PngError("NOT_PNG", "Bukan berkas PNG.");

  let off = 8;
  let header: { width: number; height: number; bitDepth: number; colorType: number } | null = null;
  const idat: Buffer[] = [];
  let idatDone = false;
  let ended = false;
  let chunks = 0;
  const maxChunks = limits.maxChunks ?? 256;
  while (off < b.length) {
    if (ended) throw new PngError("CORRUPT", "Data tambahan setelah akhir PNG.");
    if (off + 12 > b.length) throw new PngError("CORRUPT", "Struktur chunk PNG terpotong.");
    const len = b.readUInt32BE(off);
    if (len > 0x7fffffff || off + 12 + len > b.length) throw new PngError("CORRUPT", "Panjang chunk PNG tidak valid.");
    const typeBuf = b.subarray(off + 4, off + 8);
    const type = typeBuf.toString("latin1");
    if (!/^[A-Za-z]{4}$/.test(type)) throw new PngError("CORRUPT", "Tipe chunk PNG tidak valid.");
    const data = b.subarray(off + 8, off + 8 + len);
    const stored = b.readUInt32BE(off + 8 + len);
    if ((crc32(data, crc32(typeBuf)) >>> 0) !== stored) throw new PngError("CORRUPT", "CRC chunk PNG tidak cocok.");
    off += 12 + len;
    if (++chunks > maxChunks) throw new PngError("CORRUPT", "Terlalu banyak chunk PNG.");

    if (chunks === 1 && type !== "IHDR") throw new PngError("CORRUPT", "Chunk pertama harus IHDR.");
    if (type === "IHDR") {
      if (header || len !== 13) throw new PngError("CORRUPT", "IHDR tidak valid.");
      const width = data.readUInt32BE(0);
      const height = data.readUInt32BE(4);
      const bitDepth = data[8]!;
      const colorType = data[9]!;
      if (data[10] !== 0 || data[11] !== 0) throw new PngError("UNSUPPORTED", "Metode kompresi/filter PNG tidak didukung.");
      if (data[12] !== 0) throw new PngError("UNSUPPORTED", "PNG interlaced tidak didukung.");
      if (bitDepth !== 8 || CHANNELS[colorType] === undefined) throw new PngError("UNSUPPORTED", "Format warna PNG tidak didukung.");
      if (width < (limits.minWidth ?? 1) || height < (limits.minHeight ?? 1) || width > limits.maxWidth || height > limits.maxHeight) {
        throw new PngError("DIMENSIONS", "Dimensi gambar di luar batas.");
      }
      header = { width, height, bitDepth, colorType };
    } else if (type === "IDAT") {
      if (!header || idatDone) throw new PngError("CORRUPT", "Urutan IDAT tidak valid.");
      idat.push(data);
    } else if (type === "IEND") {
      if (len !== 0) throw new PngError("CORRUPT", "IEND tidak valid.");
      ended = true;
    } else {
      if (idat.length) idatDone = true;
      // Chunk kritis lain (huruf pertama kapital), termasuk PLTE, tidak didukung.
      if (type.charCodeAt(0) >= 65 && type.charCodeAt(0) <= 90) throw new PngError("UNSUPPORTED", "Chunk PNG tidak didukung.");
    }
  }
  if (!header || !ended || idat.length === 0) throw new PngError("CORRUPT", "Struktur PNG tidak lengkap.");

  const ch = CHANNELS[header.colorType]!;
  const stride = header.width * ch;
  const expected = header.height * (stride + 1);
  let raw: Buffer;
  try {
    raw = inflateSync(Buffer.concat(idat), { maxOutputLength: expected });
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === "ERR_BUFFER_TOO_LARGE" || /larger than|maxOutputLength/i.test(String((err as Error).message))) throw new PngError("BOMB", "Data gambar melebihi ukuran yang diharapkan.");
    throw new PngError("CORRUPT", "Data gambar PNG rusak.");
  }
  if (raw.length !== expected) throw new PngError("CORRUPT", "Ukuran data piksel PNG tidak sesuai.");

  // Unfilter (switch per baris, bukan per byte).
  const pix = new Uint8Array(header.height * stride);
  for (let y = 0; y < header.height; y++) {
    const ft = raw[y * (stride + 1)]!;
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    const prev = dst - stride;
    switch (ft) {
      case 0:
        pix.set(raw.subarray(src, src + stride), dst);
        break;
      case 1:
        for (let x = 0; x < stride; x++) pix[dst + x] = (raw[src + x]! + (x >= ch ? pix[dst + x - ch]! : 0)) & 0xff;
        break;
      case 2:
        if (y === 0) pix.set(raw.subarray(src, src + stride), dst);
        else for (let x = 0; x < stride; x++) pix[dst + x] = (raw[src + x]! + pix[prev + x]!) & 0xff;
        break;
      case 3:
        for (let x = 0; x < stride; x++) {
          const a = x >= ch ? pix[dst + x - ch]! : 0;
          const up = y > 0 ? pix[prev + x]! : 0;
          pix[dst + x] = (raw[src + x]! + ((a + up) >> 1)) & 0xff;
        }
        break;
      case 4:
        for (let x = 0; x < stride; x++) {
          const a = x >= ch ? pix[dst + x - ch]! : 0;
          const up = y > 0 ? pix[prev + x]! : 0;
          const c = x >= ch && y > 0 ? pix[prev + x - ch]! : 0;
          pix[dst + x] = (raw[src + x]! + paeth(a, up, c)) & 0xff;
        }
        break;
      default:
        throw new PngError("CORRUPT", "Filter baris PNG tidak valid.");
    }
  }

  // Konversi ke RGBA (RGBA 8-bit = salinan langsung).
  const n = header.width * header.height;
  let rgba: Uint8Array;
  if (header.colorType === 6) rgba = pix;
  else {
    rgba = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) {
      const s = i * ch;
      const d = i * 4;
      switch (header.colorType) {
        case 0: rgba[d] = rgba[d + 1] = rgba[d + 2] = pix[s]!; rgba[d + 3] = 255; break;
        case 4: rgba[d] = rgba[d + 1] = rgba[d + 2] = pix[s]!; rgba[d + 3] = pix[s + 1]!; break;
        default: rgba[d] = pix[s]!; rgba[d + 1] = pix[s + 1]!; rgba[d + 2] = pix[s + 2]!; rgba[d + 3] = 255;
      }
    }
  }
  return { width: header.width, height: header.height, colorType: header.colorType, rgba };
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const t = Buffer.from(type, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(data, crc32(t)) >>> 0);
  return Buffer.concat([len, t, data, crc]);
}

/**
 * Encode PNG 8-bit tanpa metadata. `colorType` 6 = RGBA (tanda tangan, transparansi dipertahankan),
 * 2 = RGB (kop surat, M6), 0 = grayscale (QR hitam-putih). Filter baris 0 (None), deflate level 6 — deterministik.
 */
export function encodePng(width: number, height: number, pixels: Uint8Array, colorType: 0 | 2 | 6, level = 6): Buffer {
  const ch = colorType === 6 ? 4 : colorType === 2 ? 3 : 1;
  if (pixels.length !== width * height * ch) throw new Error("Ukuran data piksel tidak sesuai.");
  const stride = width * ch;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    raw.set(pixels.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  return Buffer.concat([PNG_SIGNATURE, chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level })), chunk("IEND", Buffer.alloc(0))]);
}
