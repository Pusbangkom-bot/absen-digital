/** API publik modul documents. */
export { trainingActivityName, narasumberActivityName, fgdNarasumberActivityName } from "./domain/activity-name";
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
  buildOperationalDocumentStepwise,
  SNAPSHOT_PAGE_ROWS,
  SNAPSHOT_MAP_SLICE,
  yieldToEventLoop,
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
export {
  buildOperationalDocument,
  hariTanggalRentang,
  DocumentBuildError,
  type DocumentKind,
  type DocumentSnapshot,
  type DocSession,
  type DocEntry,
  type DocAssignment,
  type DocRecord,
} from "./domain/operational";
// M6.1 (RSK-71): pemanasan aset dokumen saat server mulai.
export { warmDocumentAssets, loadKop, KOP_BASELINE } from "./infrastructure/assets";
export {
  documentPrintCss,
  CURRENT_PRINT_TEMPLATE_VERSION,
  PRINT_TEMPLATE_REGISTRY,
  resolvePrintTemplateCss,
  evaluateHistoricalVisualParity,
  type ResolvedPrintTemplate,
  type HistoricalVisualParity,
} from "./infrastructure/html-template";
export { scopePrintRouteCss } from "./infrastructure/print-route-css";
// M9.4: Browser Print engine (dokumen aktif & cetak ulang arsip snapshot).
export {
  loadPrintMeta,
  loadPrintSections,
  loadPrintSignatureBatch,
  resolveArchiveTemplateVersion,
  PRINT_SIGNATURE_BATCH_MAX,
  PRINT_RECOMMEND_SECTION_ROWS,
  PRINT_RECOMMEND_SECTION_SIGS,
  PRINT_SECTION_CHUNK_ROWS,
  type PrintSource,
  type PrintMeta,
  type PrintSectionSummary,
  type PrintableRow,
  type PrintableSection,
  type PrintSectionsResult,
  type PrintSignatureItem,
} from "./application/print-service";
