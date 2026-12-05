/**
 * Domain impor jadwal Excel (Master Prompt M3 §12, default teknis TD-M3-02). Fungsi murni.
 * Template: Tanggal | Waktu Mulai | Waktu Selesai | Mata Pelatihan. Pengajar ditugaskan lewat UI.
 *
 * Tanggal diterima dari:
 *  - sel tanggal/serial Excel (sistem 1900 atau 1904; serial 60 pada sistem 1900 = 29 Feb 1900 fiktif → galat);
 *  - teks ISO "2026-12-07";
 *  - teks Indonesia "7 Desember 2026" (boleh diawali nama hari, mis. "Senin, 7 Desember 2026"; singkatan bulan 3 huruf).
 * Format angka bergaris miring (07/12/2026, 12/07/2026) DITOLAK karena ambigu (hari/bulan) — tanggal tidak ditebak.
 * Jam diterima dari pecahan hari (sel waktu Excel) atau teks "HH:mm" / "HH.mm".
 */
import { titleKey, tidyTitle } from "./schedule";
import { isValidDate, isValidTime } from "./time";

export type ScheduleField = "date" | "start" | "end" | "title";
export const SCHEDULE_FIELD_LABEL: Record<ScheduleField, string> = { date: "Tanggal", start: "Waktu Mulai", end: "Waktu Selesai", title: "Mata Pelatihan" };
export const SCHEDULE_COLUMNS: ScheduleField[] = ["date", "start", "end", "title"];
export const SCHEDULE_HEADER_ALIASES: Record<ScheduleField, string[]> = {
  date: ["tanggal", "hari & tanggal", "hari/tanggal", "hari, tanggal", "tgl"],
  start: ["waktu mulai", "jam mulai", "mulai"],
  end: ["waktu selesai", "jam selesai", "selesai"],
  title: ["mata pelatihan", "mapel", "materi", "nama mata pelatihan"],
};

export type ScheduleCell = { kind: "string" | "number" | "boolean" | "error" | "date"; raw: string; formula: boolean };
export type Parsed<T> = { ok: true; value: T; note?: string } | { ok: false; reason: string };

const MONTHS: Record<string, number> = {
  januari: 1, jan: 1, februari: 2, feb: 2, maret: 3, mar: 3, april: 4, apr: 4, mei: 5, juni: 6, jun: 6, juli: 7, jul: 7,
  agustus: 8, agu: 8, agt: 8, ags: 8, september: 9, sep: 9, sept: 9, oktober: 10, okt: 10, november: 11, nov: 11, nopember: 11, desember: 12, des: 12,
};
const DAYS = ["minggu", "senin", "selasa", "rabu", "kamis", "jumat", "jum'at", "sabtu"];

function iso(y: number, m: number, d: number): string | null {
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  return t.toISOString().slice(0, 10);
}

/** Serial tanggal Excel → ISO. Bagian pecahan (jam) diabaikan untuk tanggal. */
export function excelSerialToDate(serial: number, date1904: boolean): Parsed<string> {
  if (!Number.isFinite(serial) || serial < 1 || serial > 2_958_465) return { ok: false, reason: "Nilai tanggal Excel di luar batas." };
  const day = Math.floor(serial);
  if (date1904) {
    const t = Date.UTC(1904, 0, 1) + day * 86_400_000;
    return { ok: true, value: new Date(t).toISOString().slice(0, 10) };
  }
  if (day === 60) return { ok: false, reason: "Tanggal 29 Februari 1900 tidak ada (anomali kalender Excel). Ketik ulang tanggal." };
  // Sistem 1900: serial 1 = 1900-01-01; Excel menganggap 1900 kabisat sehingga serial > 60 bergeser satu hari.
  const offset = day > 60 ? day - 1 : day;
  const t = Date.UTC(1899, 11, 31) + offset * 86_400_000;
  return { ok: true, value: new Date(t).toISOString().slice(0, 10) };
}

export function parseDateText(text: string): Parsed<string> {
  const t = text.trim().replace(/\s+/g, " ");
  if (!t) return { ok: false, reason: "Tanggal wajib diisi." };
  const isoM = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  if (isoM) {
    const v = iso(Number(isoM[1]), Number(isoM[2]), Number(isoM[3]));
    return v ? { ok: true, value: v } : { ok: false, reason: "Tanggal tidak ada di kalender." };
  }
  if (/^\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}$/.test(t)) {
    return { ok: false, reason: "Format tanggal angka bergaris miring/titik ambigu (hari/bulan). Gunakan sel tanggal Excel, format 2026-12-07, atau 7 Desember 2026." };
  }
  let rest = t.toLowerCase();
  const day = DAYS.find((d) => rest.startsWith(d));
  if (day) rest = rest.slice(day.length).replace(/^[\s,]+/, "");
  const m = /^(\d{1,2}) ([a-z]+)\.? (\d{4})$/.exec(rest);
  if (!m) return { ok: false, reason: "Tanggal tidak dikenali. Gunakan sel tanggal Excel, format 2026-12-07, atau 7 Desember 2026." };
  const month = MONTHS[m[2]!];
  if (!month) return { ok: false, reason: "Nama bulan tidak dikenali." };
  const v = iso(Number(m[3]), month, Number(m[1]));
  return v ? { ok: true, value: v } : { ok: false, reason: "Tanggal tidak ada di kalender." };
}

export function parseDateCell(cell: ScheduleCell | undefined, date1904: boolean): Parsed<string> {
  if (!cell || (cell.raw.trim() === "" && !cell.formula)) return { ok: false, reason: "Tanggal wajib diisi." };
  if (cell.formula) return { ok: false, reason: "Sel tanggal berisi rumus. Rumus tidak dievaluasi — ganti dengan nilai." };
  if (cell.kind === "date" || cell.kind === "number") {
    const n = Number(cell.raw);
    if (!/^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(cell.raw.trim())) return { ok: false, reason: "Nilai tanggal Excel tidak valid." };
    if (cell.kind === "number" && n < 20000) return { ok: false, reason: "Angka pada kolom Tanggal bukan tanggal yang wajar. Gunakan sel bertipe tanggal." };
    const r = excelSerialToDate(n, date1904);
    return r.ok && !isValidDate(r.value) ? { ok: false, reason: "Tanggal di luar rentang yang didukung (2000–2100)." } : r;
  }
  if (cell.kind !== "string") return { ok: false, reason: "Sel tanggal tidak valid." };
  const r = parseDateText(cell.raw);
  return r.ok && !isValidDate(r.value) ? { ok: false, reason: "Tanggal di luar rentang yang didukung (2000–2100)." } : r;
}

/** Pecahan hari Excel → "HH:mm" (dibulatkan ke menit terdekat; 24:00 ditolak). */
export function excelFractionToTime(value: number): Parsed<string> {
  if (!Number.isFinite(value) || value < 0) return { ok: false, reason: "Nilai jam tidak valid." };
  const frac = value - Math.floor(value);
  if (value >= 1 && frac === 0) return { ok: false, reason: "Sel jam berisi tanggal, bukan jam." };
  const minutes = Math.round(frac * 1440);
  if (minutes >= 1440) return { ok: false, reason: "Jam harus sebelum 24:00." };
  const hh = String(Math.floor(minutes / 60)).padStart(2, "0");
  const mm = String(minutes % 60).padStart(2, "0");
  return { ok: true, value: `${hh}:${mm}` };
}

export function parseTimeCell(cell: ScheduleCell | undefined, label: string): Parsed<string> {
  if (!cell || (cell.raw.trim() === "" && !cell.formula)) return { ok: false, reason: `${label} wajib diisi.` };
  if (cell.formula) return { ok: false, reason: `${label}: sel berisi rumus. Ganti dengan nilai jam.` };
  if (cell.kind === "date" || cell.kind === "number") {
    if (!/^\d+(\.\d+)?(e-?\d+)?$/i.test(cell.raw.trim())) return { ok: false, reason: `${label} tidak valid.` };
    const r = excelFractionToTime(Number(cell.raw));
    return r.ok ? r : { ok: false, reason: `${label}: ${r.reason}` };
  }
  if (cell.kind !== "string") return { ok: false, reason: `${label} tidak valid.` };
  const m = /^(\d{1,2})[:.](\d{2})$/.exec(cell.raw.trim());
  if (!m) return { ok: false, reason: `${label} harus berformat JJ:MM (mis. 08:00).` };
  const v = `${m[1]!.padStart(2, "0")}:${m[2]}`;
  return isValidTime(v) ? { ok: true, value: v } : { ok: false, reason: `${label} di luar 00:00–23:59.` };
}

export function parseTitleCell(cell: ScheduleCell | undefined): Parsed<{ title: string; key: string }> {
  if (!cell || cell.raw.trim() === "") return { ok: false, reason: "Mata Pelatihan wajib diisi." };
  if (cell.formula) return { ok: false, reason: "Mata Pelatihan: sel berisi rumus. Ganti dengan teks." };
  if (cell.kind !== "string" && cell.kind !== "number") return { ok: false, reason: "Mata Pelatihan tidak valid." };
  const title = tidyTitle(cell.raw);
  if (title.length > 300) return { ok: false, reason: "Mata Pelatihan maksimal 300 karakter." };
  return { ok: true, value: { title, key: titleKey(title) } };
}

export function normalizeScheduleHeader(h: string): string {
  return h.toLowerCase().replace(/[*:]+/g, " ").replace(/\s+/g, " ").trim().replace(/\.+$/, "");
}
