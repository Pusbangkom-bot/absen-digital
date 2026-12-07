import type { DocumentModel, DocumentRow, DocumentSection, Orientation } from "../domain/model";
import { KIT_PDF_TYPE } from "@/modules/activities/client";

/**
 * Template HTML dokumen resmi. Semua nilai data melewati `escapeHtml` (tidak ada
 * penyisipan HTML mentah dari data, docs/07 §9). Gaya meniru baseline Formulirku
 * (Arial, judul tebal kapital, identitas label tebal + titik dua, tabel garis hitam,
 * header abu-abu #f0f0f0) dengan @page A4 eksplisit.
 */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Hanya data URI PNG yang lolos magic-byte check yang boleh menjadi src gambar. */
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
export function pngDataUri(bytes: Uint8Array): string {
  if (bytes.length < 8 || PNG_MAGIC.some((b, i) => bytes[i] !== b)) throw new Error("Bukan PNG valid.");
  return `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`;
}

export type TemplateAssets = {
  /** PNG kop (varian crop) — dibaca server dari path tetap. */
  kopPng: Uint8Array;
};

export type TemplateOptions = {
  /** Judul metadata dokumen (<title>). */
  documentTitle: string;
  /**
   * M6 (dokumen operasional): origin sumber daya internal renderer untuk `signatureRef`, dan filter "tinta"
   * yang menghitamkan goresan sekaligus membuat latar putih/terang menjadi transparan (sel tetap putih).
   * Tidak dipakai enam sampel baseline (DEC-078) sehingga keluarannya tidak berubah.
   */
  operational?: { resourceOrigin: string };
};

const CONTENT_WIDTH_MM = { portrait: 180, landscape: 267 } as const;
/** OD-09l (default sementara): lebar kop tetap 180 mm, di tengah, untuk kedua orientasi. */
const KOP_WIDTH_MM = 180;

/**
 * Sumber tunggal CSS dokumen resmi (dipakai Chromium server-side & halaman Browser Print M9.4).
 * Mempertahankan A4 Portrait/Landscape, margin 15 mm, font Arial, kop 180 mm, header tabel berulang,
 * tanpa nomor halaman, dan pemecahan halaman per bagian tanpa memotong baris.
 */
export function documentPrintCss(orientation: Orientation): string {
  return `
@page { size: A4 ${orientation}; margin: 15mm; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: #ffffff; color: #000000; }
body { font-family: Arial, sans-serif; font-size: 12px; line-height: 1.3; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.section { width: ${CONTENT_WIDTH_MM[orientation]}mm; }
.section + .section { break-before: page; page-break-before: always; }
.kop { display: block; width: ${KOP_WIDTH_MM}mm; height: auto; margin: 0 auto 20px auto; }
.title { margin: 0 0 15px 0; font-size: 14px; font-weight: bold; text-align: center; text-transform: uppercase; }
table.identity { border-collapse: collapse; margin: 0 0 15px 0; font-size: 12px; }
table.identity td { padding: 3px 0; vertical-align: top; text-align: left; }
table.identity td.label { width: 150px; font-weight: bold; }
table.identity td.colon { width: 10px; }
table.grid { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 11px; }
table.grid thead { display: table-header-group; }
table.grid tbody { display: table-row-group; }
table.grid tr { break-inside: avoid; page-break-inside: avoid; }
table.grid th { background: #f0f0f0; border: 1px solid #000; padding: 6px 4px; font-weight: bold; text-align: center; vertical-align: middle; }
table.grid td { border: 1px solid #000; padding: 5px 4px; vertical-align: middle; overflow-wrap: anywhere; word-break: normal; hyphens: manual; }
table.grid td.c { text-align: center; }
table.grid td.l { text-align: left; }
table.grid td.nowrap { white-space: nowrap; overflow-wrap: normal; }
table.grid td.ttd { padding: 2px 4px; }
.sig { height: 11mm; display: flex; align-items: center; justify-content: center; }
.sig img { display: block; max-width: 100%; max-height: 10mm; width: auto; height: auto; object-fit: contain; filter: brightness(0); }
.sig img.ink { filter: url(#ink); }
td.empty { text-align: center; padding: 12px 4px; }
td.kit { padding: 4px 4px; font-size: ${KIT_PDF_TYPE.fontPx}px; }
td.kit .ki { display: flex; align-items: flex-start; gap: 4px; line-height: ${KIT_PDF_TYPE.lineHeight}; margin: 1px 0; overflow-wrap: anywhere; }
td.kit .ki span { min-width: 0; }
td.kit .cb { flex: 0 0 auto; margin-top: 2px; }
.note { margin: 6px 0 0 0; font-size: 10px; }
`;
}

export const CURRENT_PRINT_TEMPLATE_VERSION = "m9.4-browser-print-v1" as const;

/**
 * Registri immutable versi template cetak historis (G2 — Historical Template Preservation).
 * Versi lama TIDAK BOLEH diubah/dihapus saat versi template baru ditambahkan di masa depan,
 * agar arsip snapshot lama selalu direproduksi dengan aturan CSS historis yang sesuai.
 */
export const PRINT_TEMPLATE_REGISTRY: Readonly<Record<string, (orientation: Orientation) => string>> = Object.freeze({
  "m9.4-browser-print-v1": documentPrintCss,
});

export type ResolvedPrintTemplate = {
  css: string;
  requestedVersion: string;
  resolvedVersion: string;
  knownVersion: boolean;
};

/** Menyelesaikan CSS cetak berdasarkan `templateVersion` arsip/aktif tanpa diam-diam mengabaikan versi tak dikenal. */
export function resolvePrintTemplateCss(templateVersion: string | null | undefined, orientation: Orientation): ResolvedPrintTemplate {
  const requested = (templateVersion ?? "").trim() || CURRENT_PRINT_TEMPLATE_VERSION;
  const builder = Object.prototype.hasOwnProperty.call(PRINT_TEMPLATE_REGISTRY, requested) ? PRINT_TEMPLATE_REGISTRY[requested] : undefined;
  if (builder) {
    return { css: builder(orientation), requestedVersion: requested, resolvedVersion: requested, knownVersion: true };
  }
  return {
    css: documentPrintCss(orientation),
    requestedVersion: requested,
    resolvedVersion: CURRENT_PRINT_TEMPLATE_VERSION,
    knownVersion: false,
  };
}

export type HistoricalVisualParity = {
  /** Integritas data snapshot (manifest_sha256, daftar hadir, TTD & digest) telah terverifikasi fail-closed. */
  dataIntegrityVerified: true;
  recordedTemplateVersion: string;
  renderedTemplateVersion: string;
  templateMatched: boolean;
  recordedKopBandSha256: string;
  currentKopBandSha256: string;
  recordedKopSourceSha256: string;
  currentKopSourceSha256: string;
  kopMatched: boolean;
  /** Pemberitahuan eksplisit bila format cetak / aset kop historis berbeda dengan aset runtime saat ini. */
  notices: string[];
};

/**
 * Membedakan integritas data snapshot dengan reproduksi visual dokumen arsip (G2).
 * Bila versi template atau hash kop surat saat ini berbeda dari saat finalisasi,
 * sistem wajib memberi pemberitahuan eksplisit (tidak pernah diam-diam).
 */
export function evaluateHistoricalVisualParity(input: {
  recordedTemplateVersion: string;
  recordedKopBandSha256: string;
  recordedKopSourceSha256: string;
  currentKopBandSha256: string;
  currentKopSourceSha256: string;
}): HistoricalVisualParity {
  const resolved = resolvePrintTemplateCss(input.recordedTemplateVersion, "portrait");
  const templateMatched = resolved.knownVersion && resolved.resolvedVersion === input.recordedTemplateVersion;
  const kopMatched =
    input.recordedKopBandSha256 === input.currentKopBandSha256 &&
    input.recordedKopSourceSha256 === input.currentKopSourceSha256;
  const notices: string[] = [];
  if (!templateMatched) {
    notices.push(
      `Versi template cetak arsip (${input.recordedTemplateVersion}) tidak terdaftar pada runtime saat ini; tampilan cetak memakai template ${resolved.resolvedVersion}. Integritas data snapshot dan tanda tangan tetap utuh dan terverifikasi.`,
    );
  }
  if (!kopMatched) {
    notices.push(
      "Aset kop surat pada sistem saat ini berbeda dengan kop surat yang tercatat saat finalisasi (hash kop historis tidak sama). Integritas data kegiatan, kehadiran, dan tanda tangan tetap utuh dan terverifikasi, namun reproduksi visual kop menggunakan aset terbaru.",
    );
  }
  return {
    dataIntegrityVerified: true,
    recordedTemplateVersion: input.recordedTemplateVersion,
    renderedTemplateVersion: resolved.resolvedVersion,
    templateMatched,
    recordedKopBandSha256: input.recordedKopBandSha256,
    currentKopBandSha256: input.currentKopBandSha256,
    recordedKopSourceSha256: input.recordedKopSourceSha256,
    currentKopSourceSha256: input.currentKopSourceSha256,
    kopMatched,
    notices,
  };
}

function css(model: DocumentModel): string {
  return documentPrintCss(model.orientation);
}

/** Referensi sumber daya hanya karakter aman (dibangkitkan server, bukan input pengguna). */
const SAFE_REF = /^[a-z0-9/-]{1,80}\.png$/;

function signatureImg(row: DocumentRow, opts: TemplateOptions): string {
  if (row.signatureRef && opts.operational) {
    if (!SAFE_REF.test(row.signatureRef)) throw new Error("Referensi tanda tangan tidak valid.");
    const v = row.signatureView;
    const crop = v && [v.top, v.right, v.bottom, v.left].every((n) => Number.isInteger(n) && n >= 0 && n < 10_000) ? ` style="object-view-box: inset(${v.top}px ${v.right}px ${v.bottom}px ${v.left}px)"` : "";
    return `<img class="ink" alt="" src="${opts.operational.resourceOrigin}${row.signatureRef}"${crop}>`;
  }
  return row.signaturePng ? `<img alt="" src="${pngDataUri(row.signaturePng)}">` : "";
}

function renderRow(section: DocumentSection, row: DocumentRow, opts: TemplateOptions): string {
  const tds = section.columns.map((col) => {
    if (col.key === "no") return `<td class="c">${row.no}</td>`;
    if (col.key === "ttd") {
      const img = signatureImg(row, opts);
      return `<td class="ttd"><div class="sig">${img}</div></td>`;
    }
    if (col.key === "kit") {
      // Kotak centang vektor (SVG) — tidak bergantung glyph font; label di-escape; daftar vertikal satu kolom.
      const items = row.kit ?? [];
      if (!items.length) return `<td class="l">-</td>`;
      const box = (on: boolean) =>
        `<svg class="cb" width="9" height="9" viewBox="0 0 10 10" aria-hidden="true"><rect x="0.5" y="0.5" width="9" height="9" fill="#fff" stroke="#000" stroke-width="1"/>${on ? '<polyline points="2,5.2 4.2,7.4 8,2.6" fill="none" stroke="#000" stroke-width="1.4"/>' : ""}</svg>`;
      return `<td class="l kit">${items.map((i) => `<div class="ki">${box(i.checked)}<span>${escapeHtml(i.label)}</span></div>`).join("")}</td>`;
    }
    const value = row.cells[col.key] ?? "-";
    const nowrap = col.nowrap && (col.nowrapMaxChars === undefined || value.length <= col.nowrapMaxChars);
    const cls = [col.align === "center" ? "c" : "l", nowrap ? "nowrap" : ""].filter(Boolean).join(" ");
    return `<td class="${cls}">${escapeHtml(value)}</td>`;
  });
  return `<tr>${tds.join("")}</tr>`;
}

function renderSection(section: DocumentSection, kopUri: string, opts: TemplateOptions): string {
  const colgroup = section.columns.map((c) => `<col style="width:${c.widthPct}%">`).join("");
  const head = section.columns.map((c) => `<th>${escapeHtml(c.header)}</th>`).join("");
  const identity = section.identity
    .map(
      (r) =>
        `<tr><td class="label">${escapeHtml(r.label)}</td><td class="colon">:</td><td class="value">${escapeHtml(r.value)}</td></tr>`,
    )
    .join("");
  const body =
    section.rows.length > 0
      ? section.rows.map((r) => renderRow(section, r, opts)).join("")
      : `<tr><td class="empty" colspan="${section.columns.length}">Belum ada data</td></tr>`;
  return `<section class="section">
<img class="kop" alt="Kop Sekretariat Jenderal DPR RI" src="${kopUri}">
<h1 class="title">${escapeHtml(section.title ?? "DAFTAR HADIR")}</h1>
<table class="identity"><tbody>${identity}</tbody></table>
<table class="grid"><colgroup>${colgroup}</colgroup><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>
${section.note ? `<p class="note">${escapeHtml(section.note)}</p>` : ""}
</section>`;
}


export function renderDocumentHtml(model: DocumentModel, assets: TemplateAssets, opts: TemplateOptions): string {
  const kopUri = pngDataUri(assets.kopPng);
  const sections = model.sections.map((s) => renderSection(s, kopUri, opts)).join("\n");
  const op = opts.operational;
  const imgSrc = op ? `data: ${op.resourceOrigin}` : "data:";
  // Filter tinta (feColorMatrix, non-premultiplied): RGB → hitam; alfa' = alfa − luminans. Latar putih buram → transparan,
  // latar transparan tetap transparan, goresan gelap tetap pekat; anti-alias dipertahankan.
  const inkSvg = op
    ? `<svg width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false"><filter id="ink" color-interpolation-filters="sRGB"><feColorMatrix type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 -0.2126 -0.7152 -0.0722 1 0"/></filter></svg>`
    : "";
  return `<!doctype html>
<html lang="id"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${imgSrc}; style-src 'unsafe-inline'">
<title>${escapeHtml(opts.documentTitle)}</title>
<style>${css(model)}</style></head>
<body>${inkSvg}${sections}</body></html>`;
}
