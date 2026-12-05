/**
 * M6.1 — aturan murni administrasi pendukung (Seminar Kit, Check-in). Tanpa I/O.
 * Batas produk (keputusan PO, M6.1 Closeout): ≤ 15 barang aktif per versi, nama barang 1–80 karakter, ditambah
 * pemeriksaan TINGGI baris PDF (`kit-layout.ts`) agar satu baris peserta selalu utuh di A4 Portrait & Landscape.
 * Konfigurasi historis yang dibuat sebelum batas ini TIDAK diubah/dipotong (bukti tetap); perbaikan = versi baru.
 */
import { kitPrintFit, kitTextWidthPx, labelLines } from "./kit-layout";
import { isValidDate, isValidTime } from "./time";

export const KIT_LIMITS = { maxItems: 15, labelMax: 80 } as const;
export const LOCATION_MAX = 200;

export function normalizeLabel(v: unknown): string {
  return String(v ?? "").normalize("NFC").replace(/\s+/g, " ").trim();
}
/** Kunci deteksi nama ganda: abaikan huruf besar/kecil, diakritik, spasi, dan tanda baca ("Map A4" = "map-a4."). */
export const labelKey = (v: string) => {
  const k = normalizeLabel(v).normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase("id").replace(/[^\p{L}\p{N}]/gu, "");
  return k || normalizeLabel(v).toLocaleLowerCase("id");
};

export type KitDraftItem = { id?: string | null; label: string };
export type KitValidation = { ok: true; items: Array<{ id: string | null; label: string }> } | { ok: false; errors: Record<string, string>; message: string };

/** Validasi daftar barang: ≥ 1, ≤ 15, label 1–80, tanpa duplikat (abaikan huruf besar/kecil & spasi), ID tidak ganda, muat dicetak. */
export function validateKitItems(input: KitDraftItem[]): KitValidation {
  const errors: Record<string, string> = {};
  if (!Array.isArray(input) || input.length === 0) return { ok: false, errors: { items: "Tambahkan minimal satu barang." }, message: "Tambahkan minimal satu barang." };
  if (input.length > KIT_LIMITS.maxItems) return { ok: false, errors: { items: `Maksimal ${KIT_LIMITS.maxItems} barang.` }, message: `Maksimal ${KIT_LIMITS.maxItems} barang.` };
  const seen = new Map<string, number>();
  const ids = new Set<string>();
  const items = input.map((it, i) => {
    const label = normalizeLabel(it.label);
    if (!label) errors[`item${i}`] = "Nama barang wajib diisi.";
    else if (label.length > KIT_LIMITS.labelMax) errors[`item${i}`] = `Maksimal ${KIT_LIMITS.labelMax} karakter.`;
    else if (/[\u0000-\u001f\u007f]/.test(label)) errors[`item${i}`] = "Karakter tidak valid.";
    const k = labelKey(label);
    if (label && seen.has(k)) errors[`item${i}`] = `Nama barang sama dengan barang ${seen.get(k)! + 1}.`;
    else seen.set(k, i);
    const id = it.id ? String(it.id) : null;
    if (id) {
      if (ids.has(id)) errors[`item${i}`] = "Barang ganda.";
      ids.add(id);
    }
    return { id, label };
  });
  if (Object.keys(errors).length) return { ok: false, errors, message: "Periksa kembali daftar barang." };
  const fit = kitPrintFit(items.map((i) => i.label));
  if (!fit.ok) {
    // Opsi A (PO, M6.1 Final Recovery): konfigurasi wajib layak cetak pada KEDUA orientasi; pesan menunjukkan
    // orientasi yang gagal, seberapa banyak perlu diringkas, dan barang yang paling banyak memakan baris.
    const failed = fit.results.filter((r) => !r.fits);
    const where = failed.map((r) => (r.orientation === "portrait" ? "Portrait" : "Landscape")).join(" dan ");
    const worst = failed.reduce((a, r) => (r.heightPx / r.budgetPx > a.heightPx / a.budgetPx ? r : a));
    const over = Math.max(1, Math.ceil((1 - worst.budgetPx / worst.heightPx) * 100));
    const lines = items.map((it, i) => ({ no: i + 1, n: labelLines(it.label, kitTextWidthPx(worst.orientation)), len: it.label.length }));
    const longest = lines.filter((l) => l.n > 1).sort((a, b) => b.n - a.n || b.len - a.len || a.no - b.no).slice(0, 3).sort((a, b) => a.no - b.no).map((l) => l.no);
    const hint = longest.length ? `Persingkat nama barang terpanjang (barang ${longest.join(", ")})` : "Persingkat nama barang";
    const message = `Daftar barang terlalu panjang untuk dicetak utuh dalam satu baris PDF A4 ${where} (perlu sekitar ${over}% lebih ringkas). ${hint}, terutama yang berhuruf kapital, atau kurangi jumlah barang.`;
    return { ok: false, errors: { items: message }, message };
  }
  return { ok: true, items };
}

/** Konfigurasi yang dibuat sebelum batas Closeout dan kini melampauinya (dilaporkan, tidak diubah). */
export function kitExceedsLimits(labels: ReadonlyArray<string>): boolean {
  if (labels.length > KIT_LIMITS.maxItems || labels.some((l) => l.length > KIT_LIMITS.labelMax)) return true;
  return !kitPrintFit(labels).ok;
}

export type WindowInput = { startDate: string; startTime: string; endDate: string; endTime: string };

/** Jendela logis: tanggal & jam WIB terpisah, selesai > mulai; boleh di luar rentang kegiatan (mis. H-1). ≤ 31 hari. */
export function validateWindow(w: WindowInput): { ok: true } | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  if (!isValidDate(w.startDate)) errors.startDate = "Tanggal mulai tidak valid.";
  if (!isValidDate(w.endDate)) errors.endDate = "Tanggal selesai tidak valid.";
  if (!isValidTime(w.startTime)) errors.startTime = "Jam mulai tidak valid.";
  if (!isValidTime(w.endTime)) errors.endTime = "Jam selesai tidak valid.";
  if (!Object.keys(errors).length) {
    const a = `${w.startDate}T${w.startTime}`;
    const b = `${w.endDate}T${w.endTime}`;
    if (b <= a) errors.endTime = "Waktu selesai harus setelah waktu mulai.";
    const days = (Date.parse(`${w.endDate}T00:00:00Z`) - Date.parse(`${w.startDate}T00:00:00Z`)) / 86_400_000;
    if (days > 31) errors.endDate = "Jendela pengisian maksimal 31 hari.";
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true };
}

/** Kesiapan form pendukung (tidak pernah dibuka bila belum siap). */
export type AuxReadiness = { ready: boolean; issues: string[] };
export function auxReadiness(x: { type: "SEMINAR_KIT" | "CHECKIN"; enabled: boolean; hasWindow: boolean; location: string | null; kitItemCount: number; kitOverLimit?: boolean }): AuxReadiness {
  const issues: string[] = [];
  if (!x.enabled) issues.push("Form tidak aktif.");
  if (!x.hasWindow) issues.push("Jadwal pengisian belum diatur.");
  if (x.type === "CHECKIN" && !x.location) issues.push("Lokasi check-in belum diisi.");
  if (x.type === "SEMINAR_KIT" && x.kitItemCount < 1) issues.push("Daftar barang belum diatur.");
  if (x.type === "SEMINAR_KIT" && x.kitItemCount >= 1 && x.kitOverLimit) issues.push(`Daftar barang melampaui batas (${KIT_LIMITS.maxItems} barang, ${KIT_LIMITS.labelMax} karakter, muat dicetak). Simpan versi baru yang sesuai.`);
  return { ready: issues.length === 0, issues };
}

/** Kode alasan pembatalan tanda tangan (§7.1; usulan UX planner). */
export const VOID_REASONS = { SALAH_NAMA: "Salah memilih nama", SALAH_SESI: "Salah sesi", UJI_COBA: "Pengisian percobaan", LAINNYA: "Lainnya" } as const;
export type VoidReasonCode = keyof typeof VOID_REASONS;
