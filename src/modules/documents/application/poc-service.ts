import { buildNonpelatihan, buildPengajarPelatihan, buildPesertaPelatihan } from "../domain/build-model";
import type { DocumentModel, Orientation } from "../domain/model";
import { loadKop } from "../infrastructure/assets";
import { renderPdf } from "../infrastructure/chromium-renderer";
import { renderDocumentHtml } from "../infrastructure/html-template";
import { SYNTHETIC_NOTICE, nipVariationFixture, nonTrainingFixture, trainingFixture, type SignatureBank } from "../poc/fixtures";
import { generateSignatureBank } from "../poc/signatures";

/**
 * PoC PDF M1 (data sintetis). Bukan fitur dokumen operasional (M6).
 */
export type PocVariant = "peserta" | "pengajar" | "nonpelatihan";

let bank: Promise<SignatureBank> | null = null;
function signatures(): Promise<SignatureBank> {
  bank ??= generateSignatureBank();
  return bank;
}

export async function buildPocModel(variant: PocVariant, orientation: Orientation): Promise<DocumentModel> {
  const sig = await signatures();
  if (variant === "peserta") return buildPesertaPelatihan(trainingFixture(sig), orientation);
  if (variant === "pengajar") return buildPengajarPelatihan(trainingFixture(sig), orientation);
  return buildNonpelatihan(nonTrainingFixture(sig), orientation);
}

/** Closeout M2 (DEC-106): dokumen uji variasi panjang NIP — BUKAN bagian enam sampel yang disetujui. */
export async function buildNipVariationModel(variant: "peserta" | "pengajar", orientation: Orientation): Promise<DocumentModel> {
  const sig = await signatures();
  const src = nipVariationFixture(sig);
  return variant === "peserta" ? buildPesertaPelatihan(src, orientation) : buildPengajarPelatihan(src, orientation);
}

export async function buildPocHtml(model: DocumentModel): Promise<string> {
  const kop = await loadKop();
  return renderDocumentHtml(model, { kopPng: kop.bytes }, { documentTitle: `Daftar Hadir — ${SYNTHETIC_NOTICE}` });
}

export function pocFileName(variant: PocVariant, orientation: Orientation): string {
  const label = variant === "peserta" ? "Peserta" : variant === "pengajar" ? "Pengajar" : "Nonpelatihan";
  return `UJI_Daftar-Hadir_${label}_A4-${orientation === "portrait" ? "Portrait" : "Landscape"}_data-sintetis.pdf`;
}

export async function generatePocPdf(variant: PocVariant, orientation: Orientation) {
  const model = await buildPocModel(variant, orientation);
  const html = await buildPocHtml(model);
  const kop = await loadKop();
  const result = await renderPdf(html, { orientation, testMarker: SYNTHETIC_NOTICE });
  return {
    pdf: result.pdf,
    html,
    model,
    fileName: pocFileName(variant, orientation),
    meta: { durationMs: result.durationMs, browserVersion: result.browserVersion, kopSha256: kop.sha256, sections: model.sections.length },
  };
}
