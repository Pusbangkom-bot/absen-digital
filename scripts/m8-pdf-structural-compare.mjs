// M8 — pembanding STRUKTURAL dua PDF (RSK-44: raster pdf.js dapat berbeda antarsesi). Membandingkan per halaman:
// jumlah halaman, ukuran halaman, setiap item teks (string + posisi transform, dibulatkan 0,01 pt), dan multiset
// SHA-256 isi gambar yang DIGAMBAR halaman tsb (lewat operator paintImageXObject → nama → objek).
//   node scripts/m8-pdf-structural-compare.mjs <a.pdf> <b.pdf> [...pasangan]
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName, PDFRawStream, PDFDict } from "pdf-lib";

const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");

async function textOf(buf) {
  const d = await pdfjs.getDocument({ data: new Uint8Array(buf), disableFontFace: true, verbosity: 0 }).promise;
  const pages = [];
  for (let i = 1; i <= d.numPages; i++) {
    const p = await d.getPage(i);
    const vp = p.getViewport({ scale: 1 });
    const tc = await p.getTextContent();
    pages.push({ size: `${vp.width.toFixed(2)}x${vp.height.toFixed(2)}`, text: tc.items.filter((x) => "str" in x && x.str.trim()).map((x) => `${x.str}@${x.transform.map((n) => n.toFixed(2)).join(",")}`) });
  }
  await d.cleanup();
  return pages;
}

async function imagesOf(buf) {
  const doc = await PDFDocument.load(buf, { updateMetadata: false });
  return doc.getPages().map((page) => {
    const res = page.node.Resources();
    const xo = res?.lookupMaybe(PDFName.of("XObject"), PDFDict);
    const hashes = [];
    if (xo) for (const [, ref] of xo.entries()) {
      const obj = doc.context.lookup(ref);
      if (obj instanceof PDFRawStream && obj.dict.get(PDFName.of("Subtype"))?.toString() === "/Image") hashes.push(createHash("sha256").update(obj.contents).digest("hex").slice(0, 16));
    }
    return hashes.sort().join(",");
  });
}

const args = process.argv.slice(2);
let allSame = true;
for (let i = 0; i < args.length; i += 2) {
  const [a, b] = [readFileSync(args[i]), readFileSync(args[i + 1])];
  const [ta, tb, ia, ib] = await Promise.all([textOf(a), textOf(b), imagesOf(a), imagesOf(b)]);
  const problems = [];
  if (ta.length !== tb.length) problems.push(`halaman ${ta.length}≠${tb.length}`);
  for (let p = 0; p < Math.min(ta.length, tb.length); p++) {
    if (ta[p].size !== tb[p].size) problems.push(`hal ${p + 1} ukuran`);
    if (ta[p].text.join("|") !== tb[p].text.join("|")) problems.push(`hal ${p + 1} teks/posisi`);
    if (ia[p] !== ib[p]) problems.push(`hal ${p + 1} gambar`);
  }
  allSame &&= problems.length === 0;
  process.stdout.write(`${args[i].split(/[\\/]/).pop()}: ${problems.length ? "BERBEDA " + problems.join("; ") : `IDENTIK (halaman ${ta.length}, teks+posisi & gambar per halaman sama)`}\n`);
}
process.exitCode = allSame ? 0 : 1;
