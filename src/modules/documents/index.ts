/** API publik modul documents. */
export { trainingActivityName } from "./domain/activity-name";
export { compareParticipants, sortParticipants, rankScore, birthDateFromNip } from "./domain/sorting";
export {
  buildPesertaPelatihan,
  buildPengajarPelatihan,
  buildNonpelatihan,
  PESERTA_COLUMNS,
  PENGAJAR_COLUMNS,
  type TrainingSource,
  type NonTrainingSource,
  type PersonSnapshot,
} from "./domain/build-model";
export type { DocumentModel, DocumentSection, Orientation, DocumentVariant } from "./domain/model";
export { generatePocPdf, buildPocModel, buildPocHtml, buildNipVariationModel, pocFileName, type PocVariant } from "./application/poc-service";
export { SYNTHETIC_NOTICE, NIP_VARIATION_VALUES } from "./poc/fixtures";
// M6 Official Document Engine (dokumen operasional dinamis).
export {
  documentCatalog,
  documentCenter,
  generateActivityDocument,
  loadDocumentSnapshot,
  loadDocumentSnapshots,
  renderLoadedSnapshot,
  type LoadedSnapshot,
  documentFileName,
  DOCUMENT_KIND_LABEL,
  DOCUMENT_CENTER_PAGE_SIZE,
  type DocumentCatalog,
  type CatalogItem,
  type DocumentCenterItem,
  type DocumentCenterQuery,
  type DocumentCenterResult,
  type DocumentCenterStatus,
  type GeneratedDocument,
} from "./application/document-service";
export { buildOperationalDocument, hariTanggalRentang, DocumentBuildError, type DocumentKind, type DocumentSnapshot } from "./domain/operational";
// M6.1 (RSK-71): pemanasan aset dokumen saat server mulai.
export { warmDocumentAssets, KOP_BASELINE } from "./infrastructure/assets";
