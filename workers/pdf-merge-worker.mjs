// M6.1 (RSK-71) — worker penggabung PDF (node:worker_threads). JANGAN mengakses DB/otorisasi/berkas di sini.
// Input HANYA potongan PDF hasil render Chromium internal, dikirim berurutan (seq 0..n-1) sebagai ArrayBuffer
// (transfer). Balasan: {type:"ack", seq} setelah halaman disalin (backpressure), {type:"done", buf, pages, dedup} saat selesai.
// Pesan tidak memuat PII/path/token; galat hanya kode.
// M8 (B2): sebelum disimpan, aliran GAMBAR, PROFIL ICC & PROGRAM FONT yang byte DAN kamusnya identik (mis. kop & subset Arial
// yang sama pada setiap potongan) digabung menjadi satu objek; referensi diarahkan ulang; duplikat dihapus. Lossless:
// tampilan, glyph, ToUnicode, urutan halaman tidak berubah. Subset font yang berbeda tidak pernah digabung.
import { createHash } from "node:crypto";
import { parentPort } from "node:worker_threads";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef } from "pdf-lib";

const MAX_PART_BYTES = 512 * 1024 * 1024;
let out = null;
let next = 0;
let chain = Promise.resolve();

function fail(code) {
  parentPort.postMessage({ type: "error", code });
}

const FONT_FILE_SUBTYPES = new Set(["/Type1C", "/CIDFontType0C", "/OpenType"]);
function dedupable(stream) {
  const d = stream.dict;
  const sub = d.get(PDFName.of("Subtype"))?.toString();
  if (sub === "/Image") return true;
  // Profil warna ICC (ruang warna /ICCBased gambar): punya /N, tanpa /Type & /Subtype.
  if (d.has(PDFName.of("N")) && !d.has(PDFName.of("Type")) && !sub) return true;
  return d.has(PDFName.of("Length1")) || d.has(PDFName.of("Length2")) || d.has(PDFName.of("Length3")) || FONT_FILE_SUBTYPES.has(sub);
}

/** Ganti referensi (rekursif) sesuai peta; mengembalikan nilai baru (objek diubah di tempat). */
function remap(value, map) {
  if (value instanceof PDFRef) return map.get(value.tag) ?? value;
  if (value instanceof PDFDict) {
    for (const [k, v] of value.entries()) {
      const nv = remap(v, map);
      if (nv !== v) value.set(k, nv);
    }
    return value;
  }
  if (value instanceof PDFArray) {
    for (let i = 0; i < value.size(); i++) {
      const v = value.get(i);
      const nv = remap(v, map);
      if (nv !== v) value.set(i, nv);
    }
    return value;
  }
  if (value instanceof PDFRawStream) {
    remap(value.dict, map);
    return value;
  }
  return value;
}

/** B2: gabungkan aliran identik. Iteratif (maks. 4 putaran) agar SMask yang tergabung membuat gambar induk identik. */
export function dedupeIdenticalStreams(doc) {
  let removed = 0;
  let savedBytes = 0;
  for (let pass = 0; pass < 4; pass++) {
    const canonical = new Map();
    const map = new Map();
    for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
      if (!(obj instanceof PDFRawStream) || !dedupable(obj)) continue;
      const key = `${obj.dict.toString()}|${createHash("sha256").update(obj.contents).digest("hex")}`;
      const first = canonical.get(key);
      if (!first) canonical.set(key, ref);
      else {
        map.set(ref.tag, first);
        savedBytes += obj.contents.length;
      }
    }
    if (!map.size) break;
    for (const [, obj] of doc.context.enumerateIndirectObjects()) remap(obj, map);
    remap(doc.context.trailerInfo.Root, map);
    for (const tag of map.keys()) {
      const [num, gen] = tag.split(" ").map(Number);
      doc.context.delete(PDFRef.of(num, gen));
      removed++;
    }
  }
  return { removed, savedBytes };
}

async function handle(m) {
  if (!m || typeof m !== "object") return fail("BAD_MESSAGE");
  if (m.type === "chunk") {
    if (m.seq !== next || !(m.buf instanceof ArrayBuffer) || m.buf.byteLength < 5 || m.buf.byteLength > MAX_PART_BYTES) return fail("BAD_MESSAGE");
    const bytes = new Uint8Array(m.buf);
    if (String.fromCharCode(...bytes.subarray(0, 5)) !== "%PDF-") return fail("NOT_PDF");
    out ??= await PDFDocument.create({ updateMetadata: false });
    const src = await PDFDocument.load(bytes, { updateMetadata: false });
    const pages = await out.copyPages(src, src.getPageIndices());
    for (const p of pages) out.addPage(p);
    next++;
    parentPort.postMessage({ type: "ack", seq: m.seq });
    return;
  }
  if (m.type === "finish") {
    if (!out || m.parts !== next) return fail("BAD_MESSAGE");
    out.setTitle("Daftar Hadir");
    const dedup = m.dedupe === false ? { removed: 0, savedBytes: 0 } : dedupeIdenticalStreams(out);
    const bytes = await out.save({ useObjectStreams: false });
    const pages = out.getPageCount();
    out = null;
    // ArrayBuffer berukuran tepat → transfer tanpa salinan tambahan.
    const buf = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer;
    parentPort.postMessage({ type: "done", buf, pages, dedup }, [buf]);
    return;
  }
  fail("BAD_MESSAGE");
}

if (parentPort) {
  parentPort.on("message", (m) => {
    chain = chain.then(() => handle(m)).catch(() => fail("MERGE_FAILED"));
  });
}
