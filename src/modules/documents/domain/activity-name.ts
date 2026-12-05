/**
 * Prefix Nama Kegiatan (DEC-046/048, docs/07 §5.1): kata "Pelatihan" tidak pernah ganda.
 */
export type TrainingRole = "Peserta" | "Pengajar";

export function trainingActivityName(role: TrainingRole, storedName: string): string {
  const n = storedName.trim().replace(/\s+/g, " ");
  if (/^pelatihan\s/i.test(n)) return `${role} ${n}`;
  return `${role} Pelatihan ${n}`;
}
