/**
 * Waktu kegiatan (WIB, Asia/Jakarta = UTC+7 tanpa DST — docs/05 §7). Fungsi murni.
 * Jam & tanggal lokal dari admin diubah menjadi instant UTC tanpa bergantung zona perangkat/server.
 */
export const WIB_OFFSET_MINUTES = 7 * 60;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isValidTime(v: string | null | undefined): v is string {
  return typeof v === "string" && TIME_RE.test(v);
}

export function isValidDate(v: string | null | undefined): v is string {
  if (typeof v !== "string") return false;
  const m = DATE_RE.exec(v);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 2000 || y > 2100) return false;
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

export function minutesOf(time: string): number {
  const m = TIME_RE.exec(time);
  if (!m) throw new Error("Jam tidak valid");
  return Number(m[1]) * 60 + Number(m[2]);
}

/** Instant UTC untuk tanggal + jam lokal WIB. */
export function wibInstant(date: string, time: string): Date {
  if (!isValidDate(date) || !isValidTime(time)) throw new Error("Tanggal/jam tidak valid");
  const [y, mo, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, mo - 1, d, 0, minutesOf(time) - WIB_OFFSET_MINUTES));
}

/** "YYYY-MM-DD" lokal WIB dari sebuah instant. */
export function wibDate(instant: Date): string {
  return new Date(instant.getTime() + WIB_OFFSET_MINUTES * 60_000).toISOString().slice(0, 10);
}

/** "HH:mm" lokal WIB dari sebuah instant. */
export function wibTime(instant: Date): string {
  return new Date(instant.getTime() + WIB_OFFSET_MINUTES * 60_000).toISOString().slice(11, 16);
}

export function addDays(date: string, days: number): string {
  const [y, mo, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, mo - 1, d + days)).toISOString().slice(0, 10);
}

/** Selisih hari (b − a). */
function utcDay(date: string): number {
  const [y, mo, d] = date.split("-").map(Number) as [number, number, number];
  return Date.UTC(y, mo - 1, d);
}

export function dayDiff(a: string, b: string): number {
  return Math.round((utcDay(b) - utcDay(a)) / 86_400_000);
}

/** Tanggal inklusif dari start s.d. end. */
export function datesInRange(start: string, end: string): string[] {
  const n = dayDiff(start, end);
  if (n < 0) return [];
  return Array.from({ length: n + 1 }, (_, i) => addDays(start, i));
}

/** Rentang kegiatan maksimal (batas teknis terdokumentasi; mencegah pembentukan ribuan sesi harian). */
export const MAX_ACTIVITY_DAYS = 366;

/** Konversi Date (kolom @db.Date dari Prisma, tengah malam UTC) → "YYYY-MM-DD". */
export function dateOnly(d: Date | null | undefined): string | null {
  return d ? d.toISOString().slice(0, 10) : null;
}

export function toDbDate(date: string): Date {
  return new Date(`${date}T00:00:00Z`);
}
