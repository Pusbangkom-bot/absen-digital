/**
 * Prefix Nama Kegiatan (DEC-046/048, docs/07 §5.1): kata "Pelatihan" tidak pernah ganda.
 * M9.4.1: Prefix Narasumber FGD tanpa duplikasi kata "FGD".
 */
export type TrainingRole = "Peserta" | "Pengajar";

export function trainingActivityName(role: TrainingRole, storedName: string): string {
  const n = storedName.trim().replace(/\s+/g, " ");
  if (/^pelatihan\s/i.test(n)) return `${role} ${n}`;
  return `${role} Pelatihan ${n}`;
}

export function fgdNarasumberActivityName(storedName: string): string {
  const n = storedName.trim().replace(/\s+/g, " ");
  if (/^narasumber\s+/i.test(n)) return n;
  if (/^(fgd\b|focus\s+group\s+discussion\b)/i.test(n)) return `Narasumber ${n}`;
  return `Narasumber FGD ${n}`;
}
