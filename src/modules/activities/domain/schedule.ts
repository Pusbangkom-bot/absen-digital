/**
 * Aturan jadwal (OD-03 → DEC-110, docs/04 §4.2). Fungsi murni.
 *  - Identik (tanggal + mulai + selesai + mapel ternormalisasi) → GALAT (diblok, juga oleh indeks unik DB).
 *  - Mapel sama, tanggal sama, slot berbeda → dua sesi berbeda + PERINGATAN (bukan galat).
 *  - Tumpang tindih waktu (termasuk karena toleransi buka/tutup) → PERINGATAN, tidak digabung.
 */
import { addDays, dayDiff, isValidDate, isValidTime, minutesOf, wibInstant } from "./time";

export const TITLE_MAX = 300;

/** Tampilan mapel: hanya spasi tepi/ganda yang dirapikan; huruf & tanda baca asli dipertahankan. */
export function tidyTitle(title: string | null | undefined): string {
  return String(title ?? "").replace(/\s+/g, " ").trim();
}

/** Kunci pembanding mapel: NFKC, spasi wajar, tanpa membedakan kapitalisasi. Tidak pernah ditampilkan. */
export function titleKey(title: string | null | undefined): string {
  return tidyTitle(title).normalize("NFKC").toLocaleLowerCase("id-ID");
}

export type SessionInput = { date: string; endDate?: string | null; start: string; end: string; title?: string | null };
export type SessionFieldErrors = Partial<Record<"date" | "endDate" | "start" | "end" | "title", string>>;

export type ValidSession = {
  localDate: string;
  endLocalDate: string;
  startTime: string;
  endTime: string;
  startsAt: Date;
  endsAt: Date;
  title: string | null;
  titleKey: string | null;
};

/**
 * Validasi satu sesi terhadap rentang kegiatan. `requireTitle` = pelatihan (mata pelatihan wajib).
 * Sesi pelatihan selalu satu hari (mulai < selesai pada tanggal yang sama, tidak melewati tengah malam).
 * Nonpelatihan SEKALI dapat lintas hari (endDate ≥ date).
 */
export function validateSession(
  input: SessionInput,
  range: { start: string | null; end: string | null },
  opts: { requireTitle: boolean; allowMultiDay?: boolean },
): { ok: true; value: ValidSession } | { ok: false; errors: SessionFieldErrors } {
  const errors: SessionFieldErrors = {};
  const date = String(input.date ?? "").trim();
  const endDate = opts.allowMultiDay && input.endDate ? String(input.endDate).trim() : date;
  if (!isValidDate(date)) errors.date = "Tanggal wajib diisi dengan format yang benar.";
  else if (range.start && range.end && (date < range.start || date > range.end)) errors.date = "Tanggal harus berada dalam rentang tanggal kegiatan.";
  if (opts.allowMultiDay) {
    if (!isValidDate(endDate)) errors.endDate = "Tanggal selesai wajib diisi dengan format yang benar.";
    else if (range.start && range.end && (endDate < range.start || endDate > range.end)) errors.endDate = "Tanggal selesai harus berada dalam rentang tanggal kegiatan.";
    else if (isValidDate(date) && endDate < date) errors.endDate = "Tanggal selesai tidak boleh sebelum tanggal mulai.";
  }
  if (!isValidTime(input.start)) errors.start = "Jam mulai wajib diisi (format JJ:MM, WIB).";
  if (!isValidTime(input.end)) errors.end = "Jam selesai wajib diisi (format JJ:MM, WIB).";
  if (!errors.start && !errors.end && !errors.date && !errors.endDate) {
    const sameDay = endDate === date;
    if (sameDay && minutesOf(input.end) <= minutesOf(input.start)) errors.end = "Jam selesai harus setelah jam mulai.";
  }
  let title: string | null = null;
  if (opts.requireTitle) {
    title = tidyTitle(input.title);
    if (!title) errors.title = "Mata pelatihan wajib diisi.";
    else if (title.length > TITLE_MAX) errors.title = `Mata pelatihan maksimal ${TITLE_MAX} karakter.`;
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      localDate: date,
      endLocalDate: endDate,
      startTime: input.start,
      endTime: input.end,
      startsAt: wibInstant(date, input.start),
      endsAt: wibInstant(endDate, input.end),
      title,
      titleKey: title === null ? null : titleKey(title),
    },
  };
}

export type ScheduleItem = {
  id: string;
  localDate: string;
  endLocalDate: string;
  startTime: string;
  endTime: string;
  startsAt: Date;
  endsAt: Date;
  title: string | null;
  titleKey: string | null;
};

export function identityKey(s: Pick<ScheduleItem, "localDate" | "endLocalDate" | "startTime" | "endTime" | "titleKey">): string {
  return `${s.localDate}|${s.endLocalDate}|${s.startTime}|${s.endTime}|${s.titleKey ?? ""}`;
}

export type ScheduleWarning =
  | { type: "SAME_TITLE_SAME_DAY"; date: string; title: string; sessionIds: string[] }
  | { type: "OVERLAP"; sessionIds: [string, string]; byTolerance: boolean };

export type ScheduleAnalysis = { identical: string[][]; warnings: ScheduleWarning[] };

/** Urutan stabil sesi: tanggal, jam mulai, jam selesai, mapel, id. */
export function compareSessions(a: ScheduleItem, b: ScheduleItem): number {
  return (
    a.startsAt.getTime() - b.startsAt.getTime() ||
    a.endsAt.getTime() - b.endsAt.getTime() ||
    (a.titleKey ?? "").localeCompare(b.titleKey ?? "") ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

/**
 * Analisis jadwal aktif. `tolerance` = toleransi buka/tutup TERBESAR yang berlaku (menit) untuk
 * mendeteksi tumpang tindih jendela absensi akibat toleransi.
 */
export function analyzeSchedule(items: ScheduleItem[], tolerance: { before: number; after: number } = { before: 0, after: 0 }): ScheduleAnalysis {
  const sorted = [...items].sort(compareSessions);
  const byIdentity = new Map<string, string[]>();
  for (const s of sorted) byIdentity.set(identityKey(s), [...(byIdentity.get(identityKey(s)) ?? []), s.id]);
  const identical = [...byIdentity.values()].filter((ids) => ids.length > 1);
  const warnings: ScheduleWarning[] = [];
  const byDayTitle = new Map<string, ScheduleItem[]>();
  for (const s of sorted) {
    if (!s.titleKey) continue;
    const k = `${s.localDate}|${s.titleKey}`;
    byDayTitle.set(k, [...(byDayTitle.get(k) ?? []), s]);
  }
  for (const list of byDayTitle.values()) {
    const distinct = new Set(list.map(identityKey));
    if (distinct.size > 1) warnings.push({ type: "SAME_TITLE_SAME_DAY", date: list[0]!.localDate, title: list[0]!.title ?? "", sessionIds: list.map((s) => s.id) });
  }
  const tolB = tolerance.before * 60_000;
  const tolA = tolerance.after * 60_000;
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      const a = sorted[i]!;
      const b = sorted[j]!;
      if (b.startsAt.getTime() - tolB >= a.endsAt.getTime() + tolA) break; // terurut: selanjutnya tidak mungkin tumpang tindih
      if (identityKey(a) === identityKey(b)) continue;
      const schedule = a.startsAt < b.endsAt && b.startsAt < a.endsAt;
      warnings.push({ type: "OVERLAP", sessionIds: [a.id, b.id], byTolerance: !schedule });
    }
  }
  return { identical, warnings };
}

/** Sesi nonpelatihan dari pilihan frekuensi (TD-M3-01 — default rancangan, bukan keputusan baru PO). SEKALI: satu sesi kontinu; HARIAN: satu sesi per tanggal. */
export function nonTrainingSessions(
  mode: "SEKALI" | "HARIAN",
  range: { start: string; end: string },
  times: { start: string; end: string },
  perDay?: Record<string, { start: string; end: string }>,
): SessionInput[] {
  if (mode === "SEKALI") return [{ date: range.start, endDate: range.end, start: times.start, end: times.end }];
  const out: SessionInput[] = [];
  for (let i = 0; i <= dayDiff(range.start, range.end); i++) {
    const date = addDays(range.start, i);
    const t = perDay?.[date] ?? times;
    out.push({ date, start: t.start, end: t.end });
  }
  return out;
}
