/**
 * Jenis kegiatan (M8, Master Prompt M8 §3; menggantikan delapan kategori DEC-108): ENAM pilihan aktif.
 * Hanya Pelatihan memakai skema pelatihan (peserta per sesi + pengajar + form pendukung opsional); lainnya
 * nonpelatihan (satu daftar hadir, sekali/harian). "Kegiatan Lainnya" (jenis kegiatan, wajib isi Bentuk Kegiatan)
 * berbeda dari "Peserta Lainnya" (peserta tambahan nonpelatihan).
 * Kategori lama tetap ada di DB (nonaktif, `legacy_target_code`) agar kegiatan lama tidak ditulis ulang.
 */
export type ActivityKind = "PELATIHAN" | "NONPELATIHAN";
/** Daftar hadir utama (M3 + M9.4.1 FGD Narasumber) — penentu sesi & progres. */
export type MainFormType = "PESERTA" | "PENGAJAR" | "UMUM" | "NARASUMBER";
/** M6.1 (DEC-153): administrasi pendukung pelatihan, opsional; tidak pernah masuk penyebut pembelajaran. */
export type AuxFormType = "SEMINAR_KIT" | "CHECKIN";
export type FormType = MainFormType | AuxFormType;
export const AUX_FORM_TYPES: readonly AuxFormType[] = ["SEMINAR_KIT", "CHECKIN"];
export function isAuxForm(t: string): t is AuxFormType {
  return t === "SEMINAR_KIT" || t === "CHECKIN";
}

export const CATEGORIES = [
  { code: "PELATIHAN", name: "Pelatihan", kind: "PELATIHAN" },
  { code: "RAPAT_KOORDINASI", name: "Rapat", kind: "NONPELATIHAN" },
  { code: "SOSIALISASI", name: "Sosialisasi", kind: "NONPELATIHAN" },
  { code: "FGD", name: "Focus Group Discussion (FGD)", kind: "NONPELATIHAN" },
  { code: "PRODUKSI_KONTEN", name: "Produksi Konten Pembelajaran", kind: "NONPELATIHAN" },
  { code: "LAINNYA", name: "Kegiatan Lainnya", kind: "NONPELATIHAN" },
] as const satisfies ReadonlyArray<{ code: string; name: string; kind: ActivityKind }>;

export type CategoryCode = (typeof CATEGORIES)[number]["code"];
export const CATEGORY_CODES = CATEGORIES.map((c) => c.code) as unknown as readonly [CategoryCode, ...CategoryCode[]];

/**
 * Kategori lama (nonaktif) → kategori baku untuk tampilan & filter (M8 §3.2). Kategori sumber tetap tersimpan
 * pada kegiatan. Kategori yang dipetakan ke Kegiatan Lainnya memakai nama lamanya sebagai bentuk kegiatan
 * bila kegiatan belum memiliki Bentuk Kegiatan sendiri.
 */
export const LEGACY_CATEGORIES = {
  RAPAT: { name: "Rapat", target: "RAPAT_KOORDINASI" },
  PODCAST_VIDEO: { name: "Produksi Konten Podcast/Video", target: "LAINNYA" },
  BENCHMARKING: { name: "Benchmarking", target: "LAINNYA" },
  PENDAMPINGAN: { name: "Pendampingan", target: "LAINNYA" },
  SOSIALISASI_SEMINAR: { name: "Sosialisasi/Seminar", target: "LAINNYA" },
} as const satisfies Record<string, { name: string; target: CategoryCode }>;
export type LegacyCategoryCode = keyof typeof LEGACY_CATEGORIES;

export const ACTIVITY_FORM_MAX = 100;

/** Kategori yang ditampilkan untuk kode sumber apa pun (aktif atau lama). */
export function displayCategory(sourceCode: string, activityForm: string | null | undefined): { code: CategoryCode; name: string; form: string | null; sourceCode: string; legacy: boolean } {
  const legacy = (LEGACY_CATEGORIES as Record<string, { name: string; target: CategoryCode }>)[sourceCode];
  const code = (legacy ? legacy.target : sourceCode) as CategoryCode;
  const base = categoryByCode(code);
  const form = activityForm?.trim() || (legacy && legacy.target === "LAINNYA" ? legacy.name : null);
  return { code, name: base?.name ?? sourceCode, form: code === "LAINNYA" ? form : null, sourceCode, legacy: !!legacy };
}

/** Label satu baris, mis. "Kegiatan Lainnya · Benchmarking". */
export function categoryLabel(sourceCode: string, activityForm: string | null | undefined): string {
  const d = displayCategory(sourceCode, activityForm);
  return d.form ? `${d.name} · ${d.form}` : d.name;
}

/** Kode sumber (aktif + lama) yang termasuk sebuah kategori baku — untuk filter. */
export function sourceCodesFor(code: CategoryCode): string[] {
  return [code, ...Object.entries(LEGACY_CATEGORIES).filter(([, v]) => v.target === code).map(([k]) => k)];
}

/** Kode sumber untuk filter dari parameter URL apa pun (kode baku atau kode lama); null bila tidak dikenal. */
export function categoryFilterCodes(raw: string | null | undefined): string[] | null {
  const v = String(raw ?? "").trim().toUpperCase();
  if (!v) return null;
  const legacy = (LEGACY_CATEGORIES as Record<string, { target: CategoryCode }>)[v];
  const target = legacy ? legacy.target : (categoryByCode(v)?.code ?? null);
  return target ? sourceCodesFor(target) : null;
}

/** Validasi Bentuk Kegiatan: wajib (Kegiatan Lainnya), trim, 1–100 karakter, tanpa karakter kendali. */
export function normalizeActivityForm(raw: string | null | undefined): { value: string | null; error: string | null } {
  const v = String(raw ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (!v) return { value: null, error: null };
  if ([...v].length > ACTIVITY_FORM_MAX) return { value: null, error: `Bentuk kegiatan maksimal ${ACTIVITY_FORM_MAX} karakter.` };
  return { value: v, error: null };
}

export function categoryByCode(code: string): (typeof CATEGORIES)[number] | undefined {
  return CATEGORIES.find((c) => c.code === code);
}

/** M9.5: seluruh kategori nonpelatihan mendukung Daftar Hadir Narasumber opsional (aktif default untuk kegiatan baru). */
export function supportsNarasumber(kind: ActivityKind): boolean {
  return kind === "NONPELATIHAN";
}

/** Struktur daftar hadir default per jenis: pelatihan PESERTA + PENGAJAR; nonpelatihan baru UMUM + NARASUMBER. */
export function formTypesFor(kind: ActivityKind, _categoryCode?: string | null): MainFormType[] {
  if (kind === "PELATIHAN") return ["PESERTA", "PENGAJAR"];
  return ["UMUM", "NARASUMBER"];
}

export const FORM_LABEL: Record<FormType, string> = {
  PESERTA: "Peserta",
  PENGAJAR: "Pengajar",
  UMUM: "Daftar Hadir",
  NARASUMBER: "Narasumber",
  SEMINAR_KIT: "Seminar Kit",
  CHECKIN: "Check-in",
};

/** Nama lengkap form administrasi pendukung (label tetap, DEC-153). */
export const AUX_FORM_TITLE: Record<AuxFormType, string> = {
  SEMINAR_KIT: "Penerimaan Seminar Kit",
  CHECKIN: "Check-in Bungalow/Wisma",
};

/** Label daftar hadir lengkap (tanpa "Pelatihan" ganda — prefix PDF ditangani M6/M9.5). */
export function formTitle(kind: ActivityKind, type: FormType, _categoryCode?: string | null): string {
  if (isAuxForm(type)) return AUX_FORM_TITLE[type];
  if (type === "NARASUMBER") return "Narasumber";
  if (kind === "PELATIHAN") return type === "PENGAJAR" ? "Pengajar Pelatihan" : "Peserta Pelatihan";
  return "Daftar Hadir Kegiatan";
}
