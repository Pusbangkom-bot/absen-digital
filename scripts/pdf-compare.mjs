// Pembanding regresi visual PDF (M1.1): membandingkan raster PNG per halaman antara
// baseline yang disetujui PO dan hasil render terbaru. Tanpa dependensi tambahan.
//   node scripts/pdf-compare.mjs <dir-baseline> <dir-baru> [berkas-laporan.json]
// Setiap dir berisi subfolder per dokumen dengan hal-01.png, hal-02.png, ...
// Keluaran: jumlah halaman, piksel berbeda, dan kotak pembatas (bbox) perbedaan per halaman.
import { readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { decodePng } from "./lib/png.mjs";

const [baseDir, newDir, reportFile] = process.argv.slice(2);
if (!baseDir || !newDir) {
  console.error("Pemakaian: node scripts/pdf-compare.mjs <dir-baseline> <dir-baru> [laporan.json]");
  process.exit(2);
}
const THRESHOLD = 24; // toleransi per kanal (anti-aliasing)

function diffPage(a, b) {
  if (a.width !== b.width || a.height !== b.height) return { sizeMismatch: true, a: [a.width, a.height], b: [b.width, b.height] };
  const ch = a.channels;
  let count = 0;
  let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1;
  for (let y = 0; y < a.height; y++) {
    for (let x = 0; x < a.width; x++) {
      const i = (y * a.width + x) * ch;
      let d = 0;
      for (let c = 0; c < Math.min(ch, 3); c++) d = Math.max(d, Math.abs(a.pixels[i + c] - b.pixels[i + c]));
      if (d > THRESHOLD) {
        count++;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  return { count, bbox: count ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 } : null, width: a.width, height: a.height };
}

const docs = readdirSync(baseDir, { withFileTypes: true })
  .filter((d) => d.isDirectory() && d.name.startsWith("UJI_"))
  .map((d) => d.name)
  .sort();
const report = { generatedAt: new Date().toISOString(), baseDir, newDir, threshold: THRESHOLD, documents: [] };
let problems = 0;
for (const doc of docs) {
  const bp = path.join(baseDir, doc);
  const np = path.join(newDir, doc);
  const basePages = readdirSync(bp).filter((f) => f.endsWith(".png")).sort();
  const newPages = existsSync(np) ? readdirSync(np).filter((f) => f.endsWith(".png")).sort() : [];
  const entry = { document: doc, pagesBaseline: basePages.length, pagesNew: newPages.length, pages: [] };
  if (basePages.length !== newPages.length) problems++;
  for (const f of basePages) {
    if (!newPages.includes(f)) continue;
    const d = diffPage(decodePng(readFileSync(path.join(bp, f))), decodePng(readFileSync(path.join(np, f))));
    entry.pages.push({ page: f, ...d });
    if (d.sizeMismatch) problems++;
  }
  report.documents.push(entry);
  const changed = entry.pages.filter((p) => p.count > 0);
  console.warn(
    `${doc}: halaman ${entry.pagesBaseline}→${entry.pagesNew}; berubah ${changed.length}: ` +
      changed.map((p) => `${p.page} ${p.count}px bbox(x${p.bbox.x},y${p.bbox.y},${p.bbox.w}×${p.bbox.h})`).join("; "),
  );
}
if (reportFile) writeFileSync(reportFile, JSON.stringify(report, null, 2));
console.warn(problems ? `MASALAH: ${problems}` : "Jumlah & ukuran halaman identik dengan baseline.");
process.exit(problems ? 1 : 0);
