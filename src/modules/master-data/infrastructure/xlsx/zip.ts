import { inflateRawSync } from "node:zlib";

/**
 * Pembaca ZIP minimal untuk XLSX (hanya baca, hanya entri yang diminta).
 * Pengaman: batas jumlah entri, batas ukuran tak terkompresi per entri & total (anti zip bomb —
 * ditegakkan oleh `maxOutputLength` zlib, bukan hanya angka yang diklaim header), tanpa ZIP64,
 * tanpa enkripsi, tanpa arsip multi-disk, hanya metode stored/deflate.
 * Closeout M2 (DEC-104): nama entri ganda (setelah normalisasi), nama dengan segmen "..", karakter
 * NUL/kontrol, atau nama header lokal yang berbeda dari central directory ditolak — mencegah
 * kerancuan "entri mana yang dibaca" (parser differential). Berkas TIDAK pernah ditulis ke disk.
 */
export class ZipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZipError";
  }
}

export type ZipLimits = { maxEntries: number; maxEntryBytes: number; maxTotalBytes: number };

type Entry = { name: string; method: number; flags: number; compressedSize: number; uncompressedSize: number; localOffset: number };

const EOCD_SIG = 0x06054b50;
const CEN_SIG = 0x02014b50;
const LOC_SIG = 0x04034b50;

export class ZipReader {
  private readonly entries = new Map<string, Entry>();
  private inflatedTotal = 0;

  constructor(
    private readonly buf: Buffer,
    private readonly limits: ZipLimits,
  ) {
    if (buf.length < 22) throw new ZipError("Berkas bukan arsip XLSX yang valid.");
    const minPos = Math.max(0, buf.length - 22 - 0xffff);
    let eocd = -1;
    for (let i = buf.length - 22; i >= minPos; i--) {
      if (buf.readUInt32LE(i) === EOCD_SIG) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new ZipError("Berkas bukan arsip XLSX yang valid.");
    const disk = buf.readUInt16LE(eocd + 4);
    const cdDisk = buf.readUInt16LE(eocd + 6);
    const total = buf.readUInt16LE(eocd + 10);
    const cdSize = buf.readUInt32LE(eocd + 12);
    const cdOffset = buf.readUInt32LE(eocd + 16);
    if (disk !== 0 || cdDisk !== 0) throw new ZipError("Arsip multi-bagian tidak didukung.");
    if (total === 0xffff || cdOffset === 0xffffffff) throw new ZipError("Arsip ZIP64 tidak didukung.");
    if (total > limits.maxEntries) throw new ZipError("Struktur berkas tidak wajar (terlalu banyak entri).");
    if (cdOffset + cdSize > buf.length) throw new ZipError("Struktur berkas rusak.");
    let p = cdOffset;
    for (let i = 0; i < total; i++) {
      if (p + 46 > buf.length || buf.readUInt32LE(p) !== CEN_SIG) throw new ZipError("Struktur berkas rusak.");
      const flags = buf.readUInt16LE(p + 8);
      const method = buf.readUInt16LE(p + 10);
      const compressedSize = buf.readUInt32LE(p + 20);
      const uncompressedSize = buf.readUInt32LE(p + 24);
      const nameLen = buf.readUInt16LE(p + 28);
      const extraLen = buf.readUInt16LE(p + 30);
      const commentLen = buf.readUInt16LE(p + 32);
      const localOffset = buf.readUInt32LE(p + 42);
      const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
      if (flags & 0x1) throw new ZipError("Berkas terenkripsi tidak didukung.");
      if (!isSafeEntryName(name)) throw new ZipError("Struktur berkas tidak wajar (nama bagian tidak valid).");
      const key = normalizeName(name);
      if (this.entries.has(key)) throw new ZipError("Struktur berkas tidak wajar (bagian ganda).");
      this.entries.set(key, { name, method, flags, compressedSize, uncompressedSize, localOffset });
      p += 46 + nameLen + extraLen + commentLen;
    }
  }

  has(name: string): boolean {
    return this.entries.has(normalizeName(name));
  }

  names(): string[] {
    return [...this.entries.keys()];
  }

  read(name: string): Buffer {
    const e = this.entries.get(normalizeName(name));
    if (!e) throw new ZipError(`Bagian berkas tidak ditemukan: ${name}`);
    if (e.uncompressedSize > this.limits.maxEntryBytes) throw new ZipError("Isi berkas terlalu besar setelah dekompresi.");
    const p = e.localOffset;
    if (p + 30 > this.buf.length || this.buf.readUInt32LE(p) !== LOC_SIG) throw new ZipError("Struktur berkas rusak.");
    const nameLen = this.buf.readUInt16LE(p + 26);
    const extraLen = this.buf.readUInt16LE(p + 28);
    if (p + 30 + nameLen > this.buf.length || this.buf.subarray(p + 30, p + 30 + nameLen).toString("utf8") !== e.name) {
      throw new ZipError("Struktur berkas rusak.");
    }
    const start = p + 30 + nameLen + extraLen;
    const end = start + e.compressedSize;
    if (end > this.buf.length) throw new ZipError("Struktur berkas rusak.");
    const data = this.buf.subarray(start, end);
    const remaining = this.limits.maxTotalBytes - this.inflatedTotal;
    const cap = Math.min(this.limits.maxEntryBytes, remaining);
    let out: Buffer;
    if (e.method === 0) {
      if (data.length > cap) throw new ZipError("Isi berkas terlalu besar setelah dekompresi.");
      out = Buffer.from(data);
    } else if (e.method === 8) {
      try {
        out = inflateRawSync(data, { maxOutputLength: cap });
      } catch (err) {
        if (err instanceof RangeError || (err as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") {
          throw new ZipError("Isi berkas terlalu besar setelah dekompresi.");
        }
        throw new ZipError("Isi berkas rusak dan tidak dapat dibaca.");
      }
    } else {
      throw new ZipError("Metode kompresi berkas tidak didukung.");
    }
    this.inflatedTotal += out.length;
    return out;
  }
}

/** Nama entri XLSX yang wajar: tidak kosong, tanpa NUL/kontrol, tanpa segmen "..", bukan path absolut/drive. */
function isSafeEntryName(name: string): boolean {
  if (!name || name.length > 512) return false;
  if (/[\u0000-\u001f]/.test(name)) return false;
  const n = name.replace(/\\/g, "/");
  if (/^[a-zA-Z]:/.test(n)) return false;
  return !n.split("/").some((seg) => seg === "..");
}

function normalizeName(name: string): string {
  return name.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
}
