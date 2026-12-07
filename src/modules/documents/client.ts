/** Ekspor aman-klien modul documents (tipe saja — terhapus saat kompilasi; tidak menarik kode server). */
export type { DocumentCenterItem, DocumentCenterResult, DocumentCatalog, CatalogItem } from "./application/document-service";
export type {
  PrintSource,
  PrintMeta,
  PrintSectionSummary,
  PrintableRow,
  PrintableSection,
  PrintSectionsResult,
  PrintSignatureItem,
} from "./application/print-service";
export type { HistoricalVisualParity } from "./infrastructure/html-template";
export type { DocumentKind } from "./domain/operational";
export type { Orientation } from "./domain/model";
