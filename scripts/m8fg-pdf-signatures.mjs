// M8 Final Gate — hitung tanda tangan yang BENAR-BENAR tercetak di PDF (pdf.js operator list): setiap pengecatan gambar
// raster selain kop (kop = lebar ≥ 1500 px) dihitung sebagai satu TTD. Hanya untuk berkas uji sintetis.
//   node scripts/m8fg-pdf-signatures.mjs <berkas.pdf> [...]
import { readFileSync } from "node:fs";
const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
const PAINTS = new Set([pdfjs.OPS.paintImageXObject, pdfjs.OPS.paintInlineImageXObject, pdfjs.OPS.paintImageXObjectRepeat]);
for (const f of process.argv.slice(2)) {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(f)), disableFontFace: true, verbosity: 0 }).promise;
  let sig = 0, kop = 0;
  for (let i = 1; i <= doc.numPages; i++) {
    const p = await doc.getPage(i);
    const ops = await p.getOperatorList();
    for (let k = 0; k < ops.fnArray.length; k++) {
      if (!PAINTS.has(ops.fnArray[k])) continue;
      const a = ops.argsArray[k];
      const w = typeof a?.[1] === "number" ? a[1] : 0;
      if (w >= 1500) kop++;
      else sig++;
    }
    p.cleanup();
  }
  console.warn(JSON.stringify({ file: f.split(/[\/]/).pop(), pages: doc.numPages, signatures: sig, kop }));
  await doc.cleanup();
}
