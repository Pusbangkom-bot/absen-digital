/**
 * Deteksi tingkat jabatan dari teks (DEC-091, Opsi A — paritas Formulirku).
 * Pola disalin perilakunya dari source Formulirku (halaman pelatihan, dibaca read-only) (ESELON_PATTERNS,
 * normalisasiJabatan; dibaca read-only, DEC-076). Plt./Plh./Pj. diperlakukan sama dengan jabatan
 * yang diemban — default pengurutan administratif, BUKAN kesetaraan jabatan secara hukum.
 * Deteksi hanya usulan: admin dapat mengoreksi (position_level_source = MANUAL) — DEC-102 / OD-27.
 *
 * Tambahan EKSPLISIT di luar Formulirku (DEC-102): "Kepala Badan Keahlian" = Eselon I (ditetapkan PO).
 * SENGAJA tidak digeneralisasi: jabatan "Kepala Badan …" lain tetap Non-Eselon sampai PO menetapkan.
 */
import type { PositionLevel } from "@/shared/domain/administrative-sort";

const ESELON_PATTERNS: Array<{ level: PositionLevel; patterns: RegExp[] }> = [
  {
    level: "ESELON_I",
    patterns: [
      /^direktur jenderal\b/, /^sekretaris jenderal\b/, /^sekretaris utama\b/, /^inspektur utama\b/, /^staf ahli\b/, /^staf khusus\b/, /^deputi\b/,
      /^kepala badan keahlian\b/, // DEC-102 — ditetapkan PO, bukan pola Formulirku
    ],
  },
  {
    level: "ESELON_II",
    patterns: [/^asisten deputi\b/, /^sekretaris deputi\b/, /^kepala biro\b/, /^kepala pusat\b/, /^direktur\b/, /^inspektur (?:i|ii)\b/],
  },
  { level: "ESELON_III", patterns: [/^kepala bidang\b/, /^kepala bagian\b/] },
  { level: "ESELON_IV", patterns: [/^kepala sub ?bagian\b/] },
];

export function normalizePositionForDetection(title: string | null | undefined): string {
  let t = String(title ?? "").trim();
  t = t.replace(/^\s*(?:gol(?:ongan)?\.?\s*)?(?:IV|III|II|I)\s*\/\s*[a-e]\s*[-–—:]?\s*/i, "");
  t = t.replace(/^(?:(?:plt|plh|pj)\.?|pelaksana\s+(?:tugas|harian)|penjabat)\s+/i, "");
  return t.trim().toLowerCase().replace(/\s+/g, " ");
}

export type LevelDetection = { level: PositionLevel; actingPrefix: boolean };

export function detectPositionLevel(title: string | null | undefined): LevelDetection {
  const raw = String(title ?? "").trim();
  const actingPrefix = /^(?:(?:plt|plh|pj)\.?|pelaksana\s+(?:tugas|harian)|penjabat)\s+/i.test(raw);
  const t = normalizePositionForDetection(raw);
  for (const group of ESELON_PATTERNS) {
    if (group.patterns.some((re) => re.test(t))) return { level: group.level, actingPrefix };
  }
  return { level: "NON_ESELON", actingPrefix };
}

export const POSITION_LEVEL_LABEL: Record<PositionLevel, string> = {
  ESELON_I: "Eselon I",
  ESELON_II: "Eselon II",
  ESELON_III: "Eselon III",
  ESELON_IV: "Eselon IV",
  NON_ESELON: "Non-Eselon",
};

export const POSITION_LEVELS: readonly PositionLevel[] = ["ESELON_I", "ESELON_II", "ESELON_III", "ESELON_IV", "NON_ESELON"];
