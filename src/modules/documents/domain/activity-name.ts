/**
 * Prefix Nama Kegiatan (DEC-046/048, docs/07 §5.1): kata "Pelatihan" tidak pernah ganda.
 * M9.4.1 / M9.5: Prefix Narasumber untuk seluruh kategori nonpelatihan tanpa pengulangan kata kategori.
 */
export type TrainingRole = "Peserta" | "Pengajar";

export function trainingActivityName(role: TrainingRole, storedName: string): string {
  const n = storedName.trim().replace(/\s+/g, " ");
  if (/^pelatihan\s/i.test(n)) return `${role} ${n}`;
  return `${role} Pelatihan ${n}`;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Prefix Nama Kegiatan pada Daftar Hadir Narasumber nonpelatihan tanpa pengulangan kata kategori.
 * Bila `categoryCode` kosong/tidak dikirim (snapshot historis M9.4.1), fallback mempertahankan perilaku FGD.
 */
export function narasumberActivityName(storedName: string, categoryCode?: string | null, activityForm?: string | null): string {
  const n = storedName.trim().replace(/\s+/g, " ");
  if (/^narasumber\s+/i.test(n)) return n;
  const code = categoryCode ?? "FGD";
  if (code === "FGD") {
    if (/^(fgd\b|focus\s+group\s+discussion\b)/i.test(n)) return `Narasumber ${n}`;
    return `Narasumber FGD ${n}`;
  }
  if (code === "RAPAT_KOORDINASI" || code === "RAPAT") {
    if (/^rapat\b/i.test(n)) return `Narasumber ${n}`;
    return `Narasumber Rapat ${n}`;
  }
  if (code === "SOSIALISASI") {
    if (/^sosialisasi\b/i.test(n)) return `Narasumber ${n}`;
    return `Narasumber Sosialisasi ${n}`;
  }
  if (code === "PRODUKSI_KONTEN") {
    if (/^produksi\s+konten\b/i.test(n)) return `Narasumber ${n}`;
    return `Narasumber Produksi Konten Pembelajaran ${n}`;
  }
  const form = activityForm?.trim().replace(/\s+/g, " ") ?? "";
  if (form) {
    if (new RegExp(`^${escapeRe(form)}\\b`, "i").test(n)) return `Narasumber ${n}`;
    return `Narasumber ${form} ${n}`;
  }
  return `Narasumber ${n}`;
}

/** Alias kompatibilitas M9.4.1 untuk FGD Narasumber. */
export function fgdNarasumberActivityName(storedName: string): string {
  return narasumberActivityName(storedName, "FGD");
}
