/**
 * Modul waktu tunggal: zona Asia/Jakarta (WIB, UTC+7, tanpa DST). docs/05 §7.
 */
export const APP_TIME_ZONE = "Asia/Jakarta";

const HARI = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"] as const;
const BULAN = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
] as const;

/** Tanggal lokal "YYYY-MM-DD" → komponen. Validasi ketat. */
export function parseLocalDate(isoDate: string): { y: number; m: number; d: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) throw new Error(`Tanggal tidak valid: ${isoDate}`);
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const probe = new Date(Date.UTC(y, m - 1, d));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) {
    throw new Error(`Tanggal tidak valid: ${isoDate}`);
  }
  return { y, m, d };
}

export function hariIndonesia(isoDate: string): string {
  const { y, m, d } = parseLocalDate(isoDate);
  return HARI[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]!;
}

/** "7 Desember 2026". */
export function tanggalIndonesia(isoDate: string): string {
  const { y, m, d } = parseLocalDate(isoDate);
  return `${d} ${BULAN[m - 1]} ${y}`;
}

/** "Senin, 7 Desember 2026". */
export function hariTanggalIndonesia(isoDate: string): string {
  return `${hariIndonesia(isoDate)}, ${tanggalIndonesia(isoDate)}`;
}

/** "08:00 - 10:15" (gaya Formulirku; format final menunggu OD-09d). */
export function rentangWaktu(start: string, end: string): string {
  return `${start} - ${end}`;
}

/** "HH:MM" WIB untuk sebuah instant. */
export function jamWib(instant: Date): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: APP_TIME_ZONE,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(instant);
  const h = parts.find((p) => p.type === "hour")?.value ?? "00";
  const m = parts.find((p) => p.type === "minute")?.value ?? "00";
  return `${h}:${m}`;
}

/** "7 Desember 2026 pukul 08:00 WIB". */
export function tanggalJamWib(instant: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: APP_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);
  return `${tanggalIndonesia(parts)} pukul ${jamWib(instant)} WIB`;
}
