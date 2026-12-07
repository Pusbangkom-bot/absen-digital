import { resolvePrintTemplateCss, type Orientation } from "@/modules/documents";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const TEMPLATE_RE = /^[a-z0-9._-]{1,64}$/i;

/**
 * M9.4 — Stylesheet cetak eksternal same-origin (`style-src 'self'`).
 * Menggunakan registri versi template `resolvePrintTemplateCss(template, orientation)` (G2)
 * sehingga arsip historis mempertahankan format CSS sesuai `templateVersion` saat finalisasi,
 * serta bebas dari ketidakcocokan CSP nonce saat navigasi klien (`<Link>`).
 */
export function GET(req: Request) {
  const url = new URL(req.url);
  const orientation: Orientation = url.searchParams.get("orientasi") === "landscape" ? "landscape" : "portrait";
  const rawTemplate = url.searchParams.get("template") ?? "";
  const templateParam = TEMPLATE_RE.test(rawTemplate) ? rawTemplate : undefined;
  const resolved = resolvePrintTemplateCss(templateParam, orientation);
  const contentWidthMm = orientation === "landscape" ? 267 : 180;

  const css = `${resolved.css}

/* Lindungi tabel cetak dari utilitas Tailwind \`.grid { display: grid }\` di halaman Next.js. */
.print-sheet table.grid,
.print-sheet table.identity {
  display: table !important;
}
.print-sheet table.grid thead {
  display: table-header-group !important;
}
.print-sheet table.grid tbody {
  display: table-row-group !important;
}
.print-sheet table.grid tr,
.print-sheet table.identity tr {
  display: table-row !important;
}
.print-sheet table.grid th,
.print-sheet table.grid td,
.print-sheet table.identity td {
  display: table-cell !important;
}

/* Layar saja: bingkai pratinjau kertas terisolasi (terpisah dari tema terang/gelap aplikasi). */
html, body, html.dark, html.dark body {
  background: #e9eef5 !important;
  color: #101d30 !important;
}
.print-page-shell {
  min-height: 100dvh;
  padding: 20px 16px 48px 16px;
  font-family: "Inter Variable", "Inter", system-ui, sans-serif;
}
.print-toolbar {
  max-width: ${contentWidthMm + 30}mm;
  margin: 0 auto 18px auto;
  background: #101d30;
  color: #e2e8f0;
  border: 1px solid rgba(197, 166, 109, 0.35);
  border-radius: 14px;
  padding: 14px 18px;
  box-shadow: 0 12px 32px -18px rgba(8, 15, 28, 0.55);
}
.print-sheet-wrap {
  width: 100%;
  overflow-x: auto;
  padding-bottom: 12px;
}
.print-sheet {
  width: fit-content;
  margin: 0 auto;
  background: #ffffff;
  color: #000000;
  font-family: Arial, sans-serif;
  font-size: 12px;
  line-height: 1.3;
  padding: 15mm;
  border: 1px solid #cbd5e1;
  box-shadow: 0 14px 36px -22px rgba(16, 29, 48, 0.45);
}
.print-sheet .section {
  background: #ffffff;
  color: #000000;
}
.print-sheet .section + .section {
  margin-top: 24px;
  padding-top: 24px;
  border-top: 2px dashed #cbd5e1;
}

@media print {
  html, body, html.dark, html.dark body {
    background: #ffffff !important;
    color: #000000 !important;
    margin: 0 !important;
    padding: 0 !important;
    min-height: 0 !important;
    font-family: Arial, sans-serif !important;
    font-size: 12px !important;
    line-height: 1.3 !important;
  }
  .print-toolbar,
  .print-status-banner,
  .app-backdrop {
    display: none !important;
  }
  .print-page-shell {
    min-height: 0 !important;
    padding: 0 !important;
    margin: 0 !important;
    background: #ffffff !important;
  }
  .print-sheet-wrap {
    overflow: visible !important;
    padding: 0 !important;
  }
  .print-sheet {
    width: auto !important;
    margin: 0 !important;
    padding: 0 !important;
    border: none !important;
    box-shadow: none !important;
    background: #ffffff !important;
  }
  .print-sheet .section + .section {
    margin-top: 0 !important;
    padding-top: 0 !important;
    border-top: none !important;
    break-before: page !important;
    page-break-before: always !important;
  }
}
`;

  return new Response(css, {
    status: 200,
    headers: {
      "Content-Type": "text/css; charset=utf-8",
      "Cache-Control": "no-store, private",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex, nofollow",
      "X-Print-Template-Version": resolved.resolvedVersion,
      "X-Print-Template-Matched": resolved.knownVersion ? "1" : "0",
    },
  });
}
