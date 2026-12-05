/**
 * M9.3 — batas unggah Excel yang aman dipakai klien & server (tanpa akses env server).
 * Kontrak lokal/produksi: 5 MB. Staging cloud (DEC-M92-11): build mengisi NEXT_PUBLIC_ABSEN_UPLOAD_MAX_BYTES dengan
 * nilai yang sama dengan batas server (`uploadMaxBytes()`), sehingga klien menolak lebih dulu dengan pesan yang sama.
 */
export const LOCAL_UPLOAD_MAX_BYTES = 5 * 1024 * 1024;

export function uploadLimitLabel(bytes: number): string {
  if (bytes === LOCAL_UPLOAD_MAX_BYTES) return "5 MB";
  return `${(bytes / 1_000_000).toFixed(1).replace(".", ",")} MB`;
}

export function clientUploadMaxBytes(): number {
  const v = Number(process.env.NEXT_PUBLIC_ABSEN_UPLOAD_MAX_BYTES);
  return Number.isFinite(v) && v > 0 && v <= LOCAL_UPLOAD_MAX_BYTES ? Math.floor(v) : LOCAL_UPLOAD_MAX_BYTES;
}
