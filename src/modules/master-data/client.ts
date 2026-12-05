/**
 * Ekspor AMAN-KLIEN modul master-data: hanya fungsi domain murni (tanpa DB/infrastruktur),
 * dipakai komponen UI untuk umpan balik langsung. Validasi otoritatif tetap di server.
 */
export { detectPositionLevel, POSITION_LEVEL_LABEL, POSITION_LEVELS } from "./domain/position-level";
export { FIELD_LABEL, OUTCOME_LABEL, TEMPLATE_COLUMNS, type ImportField, type ImportOutcome } from "./domain/import";
export { LIMITS as PERSON_LIMITS, parseNip } from "./domain/identity";
export { PNS_GRADES, PPPK_GRADES, formatRank } from "@/shared/domain/rank";
export { maskNip } from "@/shared/domain/nip";
export type { PositionLevel, PersonKind } from "@/shared/domain/administrative-sort";
