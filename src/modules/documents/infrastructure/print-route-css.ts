/**
 * M9.4.2 (WP-3) — Isolasi ketat CSS halaman `/cetak/dokumen/style.css`.
 *
 * Akar masalah M9.4.1: React 19 `<link rel="stylesheet" precedence="...">` mempertahankan stylesheet
 * di `<head>` lintas navigasi SPA, sementara aturan global tak tersekop (`html, body, html.dark`,
 * `body { font-family: Arial }`, `*`) menimpa warna tema terang/gelap seluruh halaman administrasi.
 *
 * Solusi pertahanan berlapis:
 * 1. Seluruh aturan root `html`/`body`/`html.dark` disekop ketat ke `html:has(.print-page-shell)` dan
 *    `html[data-print-page="1"]` (tidak pernah mencocokkan halaman admin mana pun).
 * 2. Seluruh aturan dokumen resmi dari `resolvePrintTemplateCss()` disekop di dalam `.print-sheet`
 *    tanpa mengubah definisi template historis `html-template.ts` (G2 tetap 100% utuh).
 * 3. `@page` tetap pada root CSS sesuai spesifikasi CSS Paged Media.
 */

const PRINT_ROOT_SEL =
  'html:has(.print-page-shell), html:has(.print-page-shell) body, html[data-print-page="1"], html[data-print-page="1"] body';
const PRINT_ROOT_DARK_SEL =
  `${PRINT_ROOT_SEL}, html.dark:has(.print-page-shell), html.dark:has(.print-page-shell) body, html.dark[data-print-page="1"], html.dark[data-print-page="1"] body`;
const PRINT_BODY_SEL = 'html:has(.print-page-shell) body, html[data-print-page="1"] body';

function scopeTemplateRules(rawTemplateCss: string): string {
  const out: string[] = [];
  for (const rawLine of rawTemplateCss.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith("@page")) {
      out.push(line);
      continue;
    }
    const braceIdx = line.indexOf("{");
    if (braceIdx === -1) {
      out.push(line);
      continue;
    }
    const selector = line.slice(0, braceIdx).trim();
    const rest = line.slice(braceIdx);
    if (selector === "*") {
      out.push(`.print-page-shell *, .print-page-shell *::before, .print-page-shell *::after ${rest}`);
    } else if (/^html\s*,\s*body$/i.test(selector)) {
      out.push(`${PRINT_ROOT_SEL} ${rest}`);
    } else if (/^body$/i.test(selector)) {
      out.push(`${PRINT_BODY_SEL} ${rest}`);
    } else {
      const scoped = selector
        .split(",")
        .map((part) => `.print-sheet ${part.trim()}`)
        .join(", ");
      out.push(`${scoped} ${rest}`);
    }
  }
  return out.join("\n");
}

export function scopePrintRouteCss(rawTemplateCss: string, contentWidthMm: number): string {
  const scopedTemplate = scopeTemplateRules(rawTemplateCss);

  return `${scopedTemplate}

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

/* Layar saja: bingkai pratinjau kertas terisolasi — disekop ketat hanya saat .print-page-shell aktif. */
${PRINT_ROOT_DARK_SEL} {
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
  ${PRINT_ROOT_DARK_SEL} {
    background: #ffffff !important;
    color: #000000 !important;
    margin: 0 !important;
    padding: 0 !important;
    min-height: 0 !important;
    font-family: Arial, sans-serif !important;
    font-size: 12px !important;
    line-height: 1.3 !important;
  }
  .print-page-shell .print-toolbar,
  .print-page-shell .print-status-banner,
  html:has(.print-page-shell) .app-backdrop,
  html[data-print-page="1"] .app-backdrop {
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
}
