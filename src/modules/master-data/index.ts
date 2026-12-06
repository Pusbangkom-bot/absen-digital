/** API publik modul master-data (docs/05 §1). UI & modul lain hanya mengimpor dari sini. */
import { buildImportTemplate } from "./infrastructure/template";
import { listWorkUnits } from "./application/unit-service";
import type { PersonKind } from "@/shared/domain/administrative-sort";

export {
  listPersons,
  getPerson,
  personStats,
  createPerson,
  updatePerson,
  setPersonStatus,
  personUsage,
  deletePerson,
  recomputeDerivedColumns,
  PAGE_SIZES,
  type Actor,
  type PersonView,
  type PersonListQuery,
  type PersonFormInput,
} from "./application/person-service";
export { bulkPreviewIds, bulkPreviewFilter, bulkReselectDeletable, bulkAbandon, bulkCommit, BULK_LIMITS, type BulkPreview, type BulkFilter } from "./application/bulk-service";
export {
  listWorkUnits,
  searchWorkUnitOptions,
  createWorkUnit,
  updateWorkUnit,
  deleteWorkUnit,
  listOrganizers,
  activeOrganizerOptions,
  createOrganizer,
  updateOrganizer,
  deleteOrganizer,
  type WorkUnitView,
  type OrganizerView,
  type OrganizerInput,
} from "./application/unit-service";
export { masterOverview } from "./application/overview";
export {
  previewImport,
  analyzeImport,
  getImportPreview,
  resolveImportRow,
  resolveIdenticalMatches,
  confirmNewUnits,
  abandonImport,
  commitImport,
  commitImportIdempotent,
  purgeExpiredImports,
  IMPORT_LIMITS,
  type PreviewResponse,
  type BatchSummary,
  type PreviewRowView,
  type CommitSummary,
} from "./application/import-service";
export { POSITION_LEVEL_LABEL, POSITION_LEVELS, detectPositionLevel } from "./domain/position-level";
export { FIELD_LABEL, OUTCOME_LABEL, TEMPLATE_COLUMNS, type ImportField, type ImportOutcome } from "./domain/import";
export { parseNip, validatePerson, searchKey, tidyText, unitNameKey, LIMITS as PERSON_LIMITS, type NormalizedPerson, type PersonInput, type FieldErrors } from "./domain/identity";
export { identityNameKey } from "./domain/import";
/** Pembaca XLSX internal yang diperkeras (DEC-104) & pemeriksaan amplop berkas — dipakai ulang impor jadwal M3. */
export { XlsxWorkbook, WorkbookError, DEFAULT_XLSX_LIMITS, columnLetter, type SheetData, type Cell as XlsxCell } from "./infrastructure/xlsx/reader";
export { sanitizeFileName, checkFileEnvelope } from "./application/import-service";
export { derivedColumns } from "./application/person-service";

/** Template XLSX; internal memuat daftar unit kerja aktif sebagai saran pilihan. */
export async function importTemplate(kind: PersonKind): Promise<{ fileName: string; bytes: Buffer }> {
  const units = kind === "INTERNAL" ? (await listWorkUnits({ status: "ACTIVE" })).map((u) => u.name) : [];
  const bytes = await buildImportTemplate(kind, units);
  return { fileName: kind === "INTERNAL" ? "Template_Database_Pegawai.xlsx" : "Template_Database_Eksternal.xlsx", bytes };
}

