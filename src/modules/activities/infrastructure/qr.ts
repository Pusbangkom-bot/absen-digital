import qrcode from "qrcode-generator";
import { encodePng } from "@/shared/image/png";

/**
 * QR lokal (pustaka `qrcode-generator@2.0.4`, MIT, tanpa dependensi, tanpa layanan eksternal — DEC-118).
 * Mengembalikan matriks modul; UI menggambar SVG, server mengekspor PNG hitam-putih (codec internal).
 * Koreksi galat M; mode Byte (URL ASCII).
 */
export type QrMatrix = { size: number; dark: string };

export const QR_QUIET_ZONE = 4;
export const QR_PNG_SCALE = 12;

export function qrMatrix(payload: string): QrMatrix {
  const qr = qrcode(0, "M");
  qr.addData(payload, "Byte");
  qr.make();
  const n = qr.getModuleCount();
  let dark = "";
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) dark += qr.isDark(r, c) ? "1" : "0";
  return { size: n, dark };
}

/** PNG grayscale hitam (#000) di atas putih (#FFF), quiet zone 4 modul, 12 px/modul (≈ 3,5 cm pada 300 dpi untuk versi 4). */
export function qrPng(m: QrMatrix, scale = QR_PNG_SCALE): Buffer {
  const n = (m.size + QR_QUIET_ZONE * 2) * scale;
  const px = new Uint8Array(n * n).fill(255);
  for (let r = 0; r < m.size; r++) {
    for (let c = 0; c < m.size; c++) {
      if (m.dark[r * m.size + c] !== "1") continue;
      const y0 = (r + QR_QUIET_ZONE) * scale;
      const x0 = (c + QR_QUIET_ZONE) * scale;
      for (let y = y0; y < y0 + scale; y++) px.fill(0, y * n + x0, y * n + x0 + scale);
    }
  }
  return encodePng(n, n, px, 0);
}

/** URL pengisian publik: `{APP_BASE_URL}/h/{token}` — dibangun dari konfigurasi tepercaya, bukan header Host. */
export function publicFormUrl(baseUrl: string, token: string): string {
  const base = new URL(baseUrl);
  if (base.protocol !== "http:" && base.protocol !== "https:") throw new Error("APP_BASE_URL tidak valid.");
  return new URL(`/h/${encodeURIComponent(token)}`, base.origin).toString();
}

export type OriginKind = "LOCALHOST" | "LAN" | "PUBLIC_HTTP" | "PUBLIC_HTTPS";

/** Klasifikasi origin QR (M4 §4). Semua QR pada M4 berlabel UJI COBA / LOKAL; domain produksi ditetapkan menjelang M9. */
export function originKind(baseUrl: string): OriginKind {
  const u = new URL(baseUrl);
  const h = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (h === "localhost" || h === "::1" || /^127\./.test(h)) return "LOCALHOST";
  if (/^10\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || h.endsWith(".local") || /^f[cd][0-9a-f]{2}:/.test(h)) return "LAN";
  return u.protocol === "https:" ? "PUBLIC_HTTPS" : "PUBLIC_HTTP";
}
