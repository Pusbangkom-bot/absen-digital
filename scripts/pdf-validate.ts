/**
 * Validasi PDF PoC M1 (docs/07 §13, M1 §23). Tidak menganggap lulus hanya karena berkas terbentuk.
 *   npm run pdf:validate   (jalankan setelah npm run pdf:poc)
 * Pemeriksaan:
 *  A. Dimensi kertas (MediaBox) A4 portrait/landscape ±1 pt.
 *  B. Font aktual tertanam (nama BaseFont + FontFile2) — hanya Arial.
 *  C. Teks: judul "DAFTAR HADIR" tepat sekali per bagian; tidak ada "DAFTAR HADIR PESERTA/PENGAJAR";
 *     tidak ada nomor halaman/URL; semua NIP 18 digit utuh; identitas & kolom sesuai varian.
 *  D. Pagination: jumlah bagian, halaman pertama tiap bagian, tidak ada halaman kosong,
 *     halaman lanjutan diawali header tabel.
 *  E. Gambar: jumlah gambar yang digambar = kop per bagian + TTD aktif.
 *  F. Layout DOM (Chromium, media print, lebar area isi): tidak ada sel meluap (clipping),
 *     NIP muat satu baris, tidak ada baris lebih tinggi dari halaman.
 *  G. Rasterisasi semua halaman ke PNG (pdf.js di Chromium) untuk inspeksi visual manual,
 *     termasuk sampel referensi Formulirku.
 *  H. Closeout M2 (DEC-106): dokumen uji TAMBAHAN variasi panjang NIP (6–32 digit, nol di depan) —
 *     NIP ≤ 18 digit tetap satu baris & utuh; NIP > 18 digit boleh membungkus tanpa terpotong.
 *     Disimpan terpisah (var/test-artifacts/pdf/m2-nip-variation/); enam sampel disetujui tidak berubah.
 */
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, type Page } from "playwright";
import { NIP_VARIATION_VALUES, SYNTHETIC_NOTICE, buildNipVariationModel, buildPocHtml, buildPocModel, pocFileName, type DocumentModel, type PocVariant } from "@/modules/documents";
import { closeRenderer, renderPdf } from "@/modules/documents/infrastructure/chromium-renderer";

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, "var", "test-artifacts", "pdf", "m1-poc");
const NIPV_DIR = path.join(ROOT, "var", "test-artifacts", "pdf", "m2-nip-variation");
const PNG_DIR = path.join(OUT_DIR, "png");
/** Clean Release: PDF contoh audit Formulirku tidak disertakan di repositori. Raster pembanding visual opsional lewat PDF_REFERENCE_PDF; tidak memengaruhi PASS/FAIL. */
const REFERENCE_PDF = process.env.PDF_REFERENCE_PDF ? path.resolve(process.env.PDF_REFERENCE_PDF) : null;
const PDFJS_DIR = path.join(ROOT, "node_modules", "pdfjs-dist");

type Check = { id: string; name: string; status: "PASS" | "FAIL"; detail: string };

const A4 = { w: 595.28, h: 841.89 };
const MM_TO_PX = 96 / 25.4;

async function loadPdfjs() {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(path.join(PDFJS_DIR, "legacy", "build", "pdf.worker.mjs")).href;
  return pdfjs;
}

type PageText = { items: Array<{ str: string; x: number; y: number }>; text: string };

async function analyzePdf(bytes: Uint8Array) {
  const pdfjs = await loadPdfjs();
  const doc = await pdfjs.getDocument({ data: bytes.slice(), useSystemFonts: false, disableFontFace: true, verbosity: 0 }).promise;
  const pages: Array<{ w: number; h: number; text: PageText; images: number }> = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const [x0, y0, x1, y1] = page.view as [number, number, number, number];
    const tc = await page.getTextContent();
    const items = tc.items
      .filter((it): it is typeof it & { str: string; transform: number[] } => "str" in it)
      .map((it) => ({ str: it.str, x: it.transform[4] ?? 0, y: it.transform[5] ?? 0 }))
      .filter((it) => it.str.trim().length > 0);
    const ops = await page.getOperatorList();
    let images = 0;
    for (const fn of ops.fnArray) if (fn === pdfjs.OPS.paintImageXObject || fn === pdfjs.OPS.paintInlineImageXObject) images++;
    pages.push({ w: x1 - x0, h: y1 - y0, text: { items, text: items.map((i) => i.str).join(" ") }, images });
  }
  await doc.cleanup?.();
  return pages;
}

function fontsOf(raw: Buffer) {
  const s = raw.toString("latin1");
  const names = [...s.matchAll(/\/BaseFont\s*\/([A-Za-z0-9+_-]+)/g)].map((m) => m[1]!.replace(/^[A-Z]{6}\+/, ""));
  const embedded = (s.match(/\/FontFile2|\/FontFile3|\/FontFile\b/g) ?? []).length;
  const descriptors = (s.match(/\/Type\s*\/FontDescriptor/g) ?? []).length;
  return { names: [...new Set(names)], embedded, descriptors };
}

async function domLayoutCheck(page: Page, html: string, model: DocumentModel) {
  const contentMm = model.orientation === "portrait" ? { w: 180, h: 267 } : { w: 267, h: 180 };
  await page.setViewportSize({ width: Math.ceil(contentMm.w * MM_TO_PX), height: 1200 });
  await page.emulateMedia({ media: "print" });
  await page.setContent(html, { waitUntil: "load" });
  return page.evaluate((pageHeightPx: number) => {
    const res = { overflowCells: [] as string[], nipTightestSlackPx: Infinity, nipWrapped: 0, nipLongWrapped: 0, tallestRowPx: 0, rowsTallerThanPage: 0, cells: 0 };
    document.querySelectorAll("table.grid").forEach((table) => {
      const headers = [...table.querySelectorAll("thead th")].map((th) => th.textContent ?? "");
      table.querySelectorAll("tr").forEach((tr) => {
        const h = tr.getBoundingClientRect().height;
        res.tallestRowPx = Math.max(res.tallestRowPx, h);
        if (h > pageHeightPx) res.rowsTallerThanPage++;
        [...tr.children].forEach((cell, idx) => {
          res.cells++;
          const el = cell as HTMLElement;
          if (el.scrollWidth > el.clientWidth + 0.5) res.overflowCells.push(`${headers[idx] ?? idx}: "${(el.textContent ?? "").slice(0, 40)}"`);
          if (headers[idx] === "NIP" && cell.tagName === "TD") {
            const range = document.createRange();
            range.selectNodeContents(el);
            const rects = range.getClientRects();
            const textW = range.getBoundingClientRect().width;
            const cs = getComputedStyle(el);
            const inner = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
            const len = (el.textContent ?? "").trim().length;
            if (len <= 18) {
              res.nipTightestSlackPx = Math.min(res.nipTightestSlackPx, inner - textW);
              if (rects.length > 1) res.nipWrapped++;
            } else if (rects.length > 1) res.nipLongWrapped++;
          }
          const img = el.querySelector("img");
          if (img) {
            const r = img.getBoundingClientRect();
            const ratioRendered = r.width / r.height;
            const ratioNatural = img.naturalWidth / img.naturalHeight;
            if (Math.abs(ratioRendered - ratioNatural) / ratioNatural > 0.02) res.overflowCells.push(`TTD terdistorsi (${ratioRendered.toFixed(2)} vs ${ratioNatural.toFixed(2)})`);
          }
        });
      });
    });
    return res;
  }, contentMm.h * MM_TO_PX);
}

async function rasterize(page: Page, pdfBytes: Buffer, outDir: string, scale = 1.4): Promise<string[]> {
  await mkdir(outDir, { recursive: true });
  await page.route("https://pdfjs.local/**", async (route) => {
    const u = new URL(route.request().url());
    if (u.pathname === "/doc.pdf") return route.fulfill({ body: pdfBytes, contentType: "application/pdf" });
    if (u.pathname === "/index.html") return route.fulfill({ body: "<!doctype html><html><body></body></html>", contentType: "text/html" });
    const file = path.join(PDFJS_DIR, "build", path.basename(u.pathname));
    return route.fulfill({ body: await readFile(file), contentType: "text/javascript" });
  });
  await page.goto("https://pdfjs.local/index.html");
  const dataUrls: string[] = await page.evaluate(async (s: number) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const pdfjs: any = await import("https://pdfjs.local/pdf.min.mjs" as string);
    pdfjs.GlobalWorkerOptions.workerSrc = "https://pdfjs.local/pdf.worker.min.mjs";
    const doc = await pdfjs.getDocument({ url: "https://pdfjs.local/doc.pdf" }).promise;
    const urls: string[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const p = await doc.getPage(i);
      const vp = p.getViewport({ scale: s });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(vp.width);
      canvas.height = Math.ceil(vp.height);
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await p.render({ canvasContext: ctx, viewport: vp, canvas }).promise;
      urls.push(canvas.toDataURL("image/png"));
    }
    return urls;
  }, scale);
  await page.unroute("https://pdfjs.local/**");
  const files: string[] = [];
  for (let i = 0; i < dataUrls.length; i++) {
    const f = path.join(outDir, `hal-${String(i + 1).padStart(2, "0")}.png`);
    await writeFile(f, Buffer.from(dataUrls[i]!.split(",")[1]!, "base64"));
    files.push(path.relative(ROOT, f).replace(/\\/g, "/"));
  }
  return files;
}

function push(checks: Check[], id: string, name: string, ok: boolean, detail: string) {
  checks.push({ id, name, status: ok ? "PASS" : "FAIL", detail });
}

async function validateOne(variant: PocVariant, orientation: "portrait" | "landscape", browserPage: Page) {
  const fileName = pocFileName(variant, orientation);
  const pdfPath = path.join(OUT_DIR, fileName);
  const raw = await readFile(pdfPath);
  const html = await readFile(path.join(OUT_DIR, "html", fileName.replace(/\.pdf$/, ".html")), "utf8");
  const model = await buildPocModel(variant, orientation);
  return validateDoc({ variant, orientation, pdfPath, raw, html, model, pngDir: path.join(PNG_DIR, fileName.replace(/\.pdf$/, "")) }, browserPage);
}

type DocInput = { variant: PocVariant; orientation: "portrait" | "landscape"; pdfPath: string; raw: Buffer; html: string; model: DocumentModel; pngDir: string; nipVariation?: boolean };

async function validateDoc(input: DocInput, browserPage: Page) {
  const { variant, orientation, pdfPath, raw, html, model } = input;
  const pages = await analyzePdf(new Uint8Array(raw));
  const checks: Check[] = [];

  // A. Dimensi
  const expW = orientation === "portrait" ? A4.w : A4.h;
  const expH = orientation === "portrait" ? A4.h : A4.w;
  const badSize = pages.filter((p) => Math.abs(p.w - expW) > 1 || Math.abs(p.h - expH) > 1);
  push(checks, "A1", `Ukuran A4 ${orientation}`, badSize.length === 0, `${pages.length} halaman; contoh ${pages[0]?.w.toFixed(2)}×${pages[0]?.h.toFixed(2)} pt (target ${expW}×${expH} ±1 pt)`);

  // B. Font
  const f = fontsOf(raw);
  const onlyArial = f.names.length > 0 && f.names.every((n) => /^Arial(-BoldMT|MT|-ItalicMT|-BoldItalicMT)$/.test(n));
  push(checks, "B1", "Font aktual = Arial (tertanam)", onlyArial && f.embedded === f.descriptors && f.embedded > 0, `BaseFont: ${f.names.join(", ")}; FontFile tertanam ${f.embedded}/${f.descriptors} descriptor`);

  // C/D. Teks & pagination
  const sectionStarts = pages.map((p, i) => (p.text.items.some((it) => it.str.trim() === "DAFTAR HADIR") ? i : -1)).filter((i) => i >= 0);
  const titleCount = pages.reduce((n, p) => n + p.text.items.filter((it) => it.str.includes("DAFTAR HADIR")).length, 0);
  push(checks, "C1", "Judul 'DAFTAR HADIR' tepat sekali per bagian", titleCount === model.sections.length && sectionStarts.length === model.sections.length, `ditemukan ${titleCount}, bagian ${model.sections.length}, halaman awal bagian: ${sectionStarts.map((i) => i + 1).join(", ")}`);
  const all = pages.map((p) => p.text.text).join("\n");
  const forbidden = [/DAFTAR HADIR\s+(PESERTA|PENGAJAR)/, /Halaman\s+\d/i, /\b\d+\s*\/\s*\d+\s*$/m, /about:blank/, /https?:\/\//, /Seminar Kit/i, /\bJP\b/];
  const hit = forbidden.filter((re) => re.test(all)).map(String);
  push(checks, "C2", "Tidak ada teks terlarang (judul berakhiran, nomor halaman, URL)", hit.length === 0, hit.length ? hit.join(", ") : "bersih");

  const expectedNips = model.sections.flatMap((s) => s.rows.map((r) => r.cells.nip).filter((n): n is string => !!n && /^\d{18}$/.test(n)));
  const pdfNips: string[] = all.match(/\b\d{18}\b/g) ?? [];
  const missing = expectedNips.filter((n) => !pdfNips.includes(n));
  push(checks, "C3", "Semua NIP 18 digit utuh sebagai satu string", missing.length === 0 && pdfNips.length >= expectedNips.length, `diharapkan ${expectedNips.length} kemunculan, ditemukan ${pdfNips.length}; hilang/terpotong: ${missing.length}`);

  const expectedLabels = model.sections[0]!.identity.map((r) => r.label);
  const forbiddenLabels = variant === "pengajar" ? ["Waktu", "Mata Pelatihan"] : [];
  // Blok identitas = teks di atas header tabel ("No.") pada setiap halaman awal bagian.
  const identityBlocks = sectionStarts.map((idx) => {
    const items = pages[idx]!.text.items;
    const headerY = items.find((it) => it.str.trim() === "No.")?.y ?? 0;
    // Label identitas berada di kolom kiri (x < 120 pt); header tabel bertingkat tidak ikut terbaca.
    return items.filter((it) => it.y > headerY + 2 && it.x < 120).map((it) => it.str.trim());
  });
  const labelsOk = identityBlocks.every(
    (block) => expectedLabels.every((l) => block.includes(l)) && forbiddenLabels.every((l) => !block.includes(l)),
  );
  push(checks, "C4", "Blok identitas sesuai varian", labelsOk, `label: ${expectedLabels.join(" · ")}${forbiddenLabels.length ? `; tanpa ${forbiddenLabels.join("/")}` : ""}`);
  // DEC-080: label tanggal "Hari & Tanggal" sebagai SATU item teks (satu baris) di setiap awal bagian; label lama tidak ada.
  const dateLabelOk =
    identityBlocks.every((block) => block.filter((s) => s === "Hari & Tanggal").length === 1) && !/Hari,\s*Tanggal/.test(all);
  push(checks, "C4b", "Label 'Hari & Tanggal' satu baris di setiap bagian (DEC-080)", dateLabelOk, `${identityBlocks.length} bagian diperiksa`);
  const nameValue = model.sections[0]!.identity[0]!.value;
  push(checks, "C5", "Nama Kegiatan tanpa 'Pelatihan' ganda", !/Pelatihan\s+Pelatihan/i.test(all) && all.includes(nameValue.slice(0, 30)), nameValue);

  const headers = model.sections[0]!.columns.map((c) => c.header);
  const headerOk = pages.every((p) => headers.every((h) => p.text.text.includes(h)));
  push(checks, "D1", "Header tabel lengkap & berulang di setiap halaman", headerOk, headers.join(" | "));
  const empty = pages.filter((p) => p.text.items.length < 5).length;
  push(checks, "D2", "Tidak ada halaman kosong", empty === 0, `${empty} halaman nyaris kosong dari ${pages.length}`);
  // Halaman lanjutan: item teks teratas (y terbesar) harus header tabel / penanda uji margin.
  const contOk = pages.every((p, i) => {
    if (sectionStarts.includes(i)) return true;
    const sorted = [...p.text.items].filter((it) => !it.str.includes("DOKUMEN UJI")).sort((a, b) => b.y - a.y);
    return headers.includes(sorted[0]?.str.trim() ?? "");
  });
  push(checks, "D3", "Halaman lanjutan diawali header tabel (tanpa kop/identitas)", contOk, `halaman lanjutan: ${pages.length - sectionStarts.length}`);
  const kopPages = pages.map((p, i) => ({ i, images: p.images }));
  const expectedImages = model.sections.length + model.sections.reduce((n, s) => n + s.rows.filter((r) => r.signaturePng).length, 0);
  const drawn = kopPages.reduce((n, p) => n + p.images, 0);
  push(checks, "E1", "Gambar = kop per bagian + TTD aktif (tanpa TTD sintetis tambahan)", drawn === expectedImages, `digambar ${drawn}, diharapkan ${expectedImages}`);
  const markerOk = pages.every((p) => p.text.text.includes("DOKUMEN UJI"));
  push(checks, "E2", "Penanda dokumen uji di setiap halaman", markerOk, "margin atas: DOKUMEN UJI — DATA SINTETIS — BUKAN BUKTI KEHADIRAN");

  // F. Layout DOM
  const dom = await domLayoutCheck(browserPage, html, model);
  push(checks, "F1", "Tidak ada clipping/overflow sel", dom.overflowCells.length === 0, dom.overflowCells.length ? dom.overflowCells.slice(0, 5).join("; ") : `${dom.cells} sel diperiksa`);
  push(checks, "F2", "NIP 18 digit muat satu baris (nowrap, tanpa luapan)", dom.nipWrapped === 0 && dom.nipTightestSlackPx >= 0, `sisa ruang tersempit ${(dom.nipTightestSlackPx / MM_TO_PX).toFixed(2)} mm`);
  push(checks, "F3", "Tidak ada baris lebih tinggi dari satu halaman", dom.rowsTallerThanPage === 0, `baris tertinggi ${(dom.tallestRowPx / MM_TO_PX).toFixed(1)} mm`);

  // H. Variasi panjang NIP (DEC-106)
  if (input.nipVariation) {
    const allNips = model.sections.flatMap((sec) => sec.rows.map((r) => r.cells.nip).filter((n): n is string => !!n && n !== "-"));
    const compact = pages.map((p) => p.text.items.map((it) => it.str).join("")).join("");
    const tokens = new Set(all.split(/\s+/));
    const shortMissing = allNips.filter((n) => n.length <= 18 && !tokens.has(n));
    const longMissing = allNips.filter((n) => n.length > 18 && !compact.includes(n));
    const lengths = [...new Set(allNips.map((n) => n.length))].sort((a, b) => a - b);
    push(checks, "H1", "NIP ≤ 18 digit utuh sebagai satu string (nol di depan dipertahankan)", shortMissing.length === 0, `panjang diuji: ${lengths.join(", ")}; hilang/terpotong: ${shortMissing.length}`);
    push(checks, "H2", "NIP > 18 digit utuh (boleh membungkus, tidak terpotong)", longMissing.length === 0, `${allNips.filter((n) => n.length > 18).length} kemunculan; dibungkus ${dom.nipLongWrapped}; hilang: ${longMissing.length}`);
  }

  // G. Raster
  const pngs = await rasterize(browserPage, raw, input.pngDir);
  return { file: path.relative(ROOT, pdfPath).replace(/\\/g, "/"), variant, orientation, pages: pages.length, sections: model.sections.length, sectionStartPages: sectionStarts.map((i) => i + 1), fonts: f.names, checks, pngs };
}

async function main() {
  const files = await readdir(OUT_DIR).catch(() => []);
  if (!files.some((f) => f.endsWith(".pdf"))) throw new Error("PDF PoC belum ada. Jalankan `npm run pdf:poc` terlebih dahulu.");
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const results = [];
  for (const v of ["peserta", "pengajar", "nonpelatihan"] as const) {
    for (const o of ["portrait", "landscape"] as const) {
      const r = await validateOne(v, o, page);
      results.push(r);
      const fails = r.checks.filter((c) => c.status === "FAIL");
      console.warn(`${fails.length === 0 ? "PASS" : "FAIL"}  ${r.file}  (${r.pages} hal, ${r.sections} bagian)`);
      for (const c of r.checks) console.warn(`   ${c.status}  ${c.id} ${c.name} — ${c.detail}`);
    }
  }
  // H. Dokumen uji variasi panjang NIP (tidak termasuk enam sampel yang disetujui).
  await mkdir(NIPV_DIR, { recursive: true });
  for (const v of ["peserta", "pengajar"] as const) {
    for (const o of ["portrait", "landscape"] as const) {
      const model = await buildNipVariationModel(v, o);
      const html = await buildPocHtml(model);
      const out = await renderPdf(html, { orientation: o, testMarker: SYNTHETIC_NOTICE });
      const fileName = `UJI_Variasi-NIP_${v === "peserta" ? "Peserta" : "Pengajar"}_A4-${o === "portrait" ? "Portrait" : "Landscape"}_data-sintetis.pdf`;
      const pdfPath = path.join(NIPV_DIR, fileName);
      await writeFile(pdfPath, out.pdf);
      const r = await validateDoc({ variant: v, orientation: o, pdfPath, raw: Buffer.from(out.pdf), html, model, pngDir: path.join(NIPV_DIR, "png", fileName.replace(/\.pdf$/, "")), nipVariation: true }, page);
      results.push(r);
      const fails = r.checks.filter((c) => c.status === "FAIL");
      console.warn(`${fails.length === 0 ? "PASS" : "FAIL"}  ${r.file}  (${r.pages} hal, ${r.sections} bagian) — variasi NIP ${NIP_VARIATION_VALUES.map((n) => n.length).join("/")}`);
      for (const c of r.checks) console.warn(`   ${c.status}  ${c.id} ${c.name} — ${c.detail}`);
    }
  }
  await closeRenderer();

  const refPngs = REFERENCE_PDF ? await rasterize(page, await readFile(REFERENCE_PDF), path.join(PNG_DIR, "referensi-formulirku")) : [];
  if (!REFERENCE_PDF) console.warn("Raster referensi Formulirku dilewati (PDF_REFERENCE_PDF tidak diatur) — hanya pembanding visual, bukan pemeriksaan.");
  await browser.close();
  const report = { generatedAt: new Date().toISOString(), results, referencePngs: refPngs };
  await writeFile(path.join(OUT_DIR, "validation-report.json"), JSON.stringify(report, null, 2));
  const failed = results.flatMap((r) => r.checks.filter((c) => c.status === "FAIL"));
  console.warn(`\nRingkasan: ${results.length} PDF, ${results.reduce((n, r) => n + r.checks.length, 0)} pemeriksaan otomatis, FAIL=${failed.length}`);
  console.warn(`Raster PNG: ${path.relative(ROOT, PNG_DIR)}`);
  if (failed.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
