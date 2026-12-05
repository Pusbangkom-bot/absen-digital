/**
 * Pengurutan peserta PDF (DEC-047). Sejak M2 seluruh logika berada di mesin bersama
 * `@/shared/domain/administrative-sort` (satu sumber kebenaran untuk master data, PDF, dan roster).
 * Modul ini hanya mempertahankan API publik M1.
 */
export {
  compareAdministrative as compareParticipants,
  sortAdministrative as sortParticipants,
  rankScore,
  tierOf,
  type PositionLevel,
  type SortablePerson,
} from "@/shared/domain/administrative-sort";
export { birthDateFromNip } from "@/shared/domain/nip";
