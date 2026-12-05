/**
 * RSK-68 (M6 Closeout): render bertahap per bagian (sesi/hari) + penggabungan `pdf-lib`.
 * - Input = SATU DocumentModel dari satu snapshot DB (tidak ada query di sini). Bagian TIDAK pernah dipecah:
 *   bagian berurutan dikelompokkan menjadi "potongan" (≥ 1 bagian, target `chunkRows` baris), sehingga kop hanya di
 *   awal bagian, header tabel berulang, nomor urut, A4 & Arial identik dengan render tunggal.
 * - Dokumen satu potongan dirender langsung (keluaran sama seperti M6; tanpa merge).
 * - Potongan dirender paralel terbatas (`parallel`), DIGABUNG BERURUTAN secara inkremental di WORKER THREAD
 *   (M6.1, RSK-71) dengan backpressure (buffer potongan dilepas setelah disalin worker). Satu potongan gagal/timeout/dibatalkan → seluruh dokumen gagal; potongan lain
 *   dibatalkan; TIDAK ada dokumen parsial yang dikirim sebagai sukses.
 * - Batas: timeout per potongan + anggaran total; pembatalan klien (AbortSignal) diteruskan ke setiap potongan.
 */
import type { DocumentModel, DocumentSection } from "../domain/model";
import { INTERNAL_RESOURCE_ORIGIN, RenderAbortedError, RendererBusyError, renderPdf } from "../infrastructure/chromium-renderer";
import { MergeError, openMerge, type MergeSession } from "../infrastructure/merge-worker";
import { hasDuplicateLargeImages } from "../infrastructure/pdf-image-scan";
import { logger } from "@/shared/logging/logger";
import { renderDocumentHtml } from "../infrastructure/html-template";
import { inkViewBox } from "../infrastructure/signature-trim";

export const SECTION_RENDER = {
  /** Target baris per potongan (bagian tidak pernah dipecah). */
  chunkRows: 2_000,
  /** Potongan yang dirender bersamaan untuk SATU dokumen (tetap tunduk pada semaphore renderer global). */
  parallel: 2,
  /** Batas waktu satu potongan. */
  chunkTimeoutMs: 120_000,
  /** Anggaran total satu dokumen (snapshot di luar anggaran ini). */
  totalBudgetMs: 20 * 60_000,
} as const;

export type SectionedResult = { pdf: Buffer; chunks: number; pages: number; renderMs: number; mergeMs: number; trimMs: number; queueMs: number; /** KI-M8-01: dokumen satu potongan yang melewati dedup gambar ganda. */ deduplicated?: boolean };

export function chunkSections(sections: DocumentSection[], chunkRows: number): DocumentSection[][] {
  const out: DocumentSection[][] = [];
  let cur: DocumentSection[] = [];
  let rows = 0;
  for (const s of sections) {
    const n = Math.max(1, s.rows.length);
    if (cur.length && rows + n > chunkRows) {
      out.push(cur);
      cur = [];
      rows = 0;
    }
    cur.push(s);
    rows += n;
  }
  if (cur.length) out.push(cur);
  return out;
}

/** Hitung objek /Type /Page pada PDF Chromium (objek halaman tidak dikompresi) — tanpa parse penuh di thread utama. */
export function countPages(pdf: Buffer): number {
  const re = /\/Type\s*\/Page(?![a-zA-Z])/g;
  return (pdf.toString("latin1").match(re) ?? []).length;
}

const tick = () => new Promise<void>((r) => setImmediate(r));

/** Kotak tinta untuk baris bertanda tangan (yield berkala agar event loop tetap responsif). */
async function withViewBoxes(sections: DocumentSection[], resources: ReadonlyMap<string, Uint8Array>): Promise<DocumentSection[]> {
  let n = 0;
  const out: DocumentSection[] = [];
  for (const s of sections) {
    const rows = [];
    for (const r of s.rows) {
      const png = r.signatureRef ? resources.get(r.signatureRef) : undefined;
      if (png) {
        const v = inkViewBox(png);
        rows.push(v ? { ...r, signatureView: v } : r);
        if (++n % 50 === 0) await tick(); // M6.1: irisan kecil saat cache dingin (decode PNG sinkron)
      } else rows.push(r);
    }
    out.push({ ...s, rows });
  }
  return out;
}

export async function renderSectioned(
  model: DocumentModel,
  ctx: { kopPng: Uint8Array; resources: ReadonlyMap<string, Uint8Array>; signal?: AbortSignal; chunkRows?: number; parallel?: number; chunkTimeoutMs?: number; totalBudgetMs?: number },
): Promise<SectionedResult> {
  const chunkRows = ctx.chunkRows ?? SECTION_RENDER.chunkRows;
  const parallel = Math.max(1, ctx.parallel ?? SECTION_RENDER.parallel);
  const chunks = chunkSections(model.sections, chunkRows);
  const internal = new AbortController();
  const budget = AbortSignal.timeout(ctx.totalBudgetMs ?? SECTION_RENDER.totalBudgetMs);
  const signal = AbortSignal.any([internal.signal, budget, ...(ctx.signal ? [ctx.signal] : [])]);
  const opts = { documentTitle: "Daftar Hadir", operational: { resourceOrigin: INTERNAL_RESOURCE_ORIGIN } };
  let trimMs = 0;
  let queueMs = 0;

  const renderChunk = async (sections: DocumentSection[]) => {
    if (signal.aborted) throw new RenderAbortedError();
    const t = Date.now();
    const prepared = await withViewBoxes(sections, ctx.resources);
    trimMs += Date.now() - t;
    const html = renderDocumentHtml({ ...model, sections: prepared }, { kopPng: ctx.kopPng }, opts);
    const r = await renderPdf(html, { orientation: model.orientation, resources: ctx.resources, timeoutMs: ctx.chunkTimeoutMs ?? SECTION_RENDER.chunkTimeoutMs, signal });
    queueMs += r.queueMs;
    return r.pdf;
  };

  const started = Date.now();
  if (chunks.length === 1) {
    let pdf: Buffer;
    try {
      pdf = await renderChunk(chunks[0]!);
    } catch (err) {
      if (budget.aborted || ctx.signal?.aborted) throw new RenderAbortedError();
      throw err;
    }
    // KI-M8-01 (M8 Closeout): Chromium sesekali menanam gambar besar (kop) dua kali dengan byte identik dalam satu
    // render. Hanya bila terdeteksi, dokumen melewati worker B2 yang sama (salin halaman + dedup lossless) — batas,
    // pembatalan, dan terminate identik dengan dokumen multi-potongan. Dokumen tanpa duplikat tidak disentuh (byte sama).
    // Bila worker sibuk/gagal, PDF asli Chromium (isi identik, hanya lebih besar) tetap dipakai — aman-gagal.
    if (process.env.ABSEN_MERGE_DEDUPE !== "0" && hasDuplicateLargeImages(pdf)) {
      const m = Date.now();
      let merge: MergeSession | null = null;
      try {
        merge = await openMerge(signal);
        await merge.push(pdf);
        const out = await merge.finish();
        if (out.pdf.subarray(0, 5).toString("latin1") !== "%PDF-") throw new MergeError("NOT_PDF");
        return { pdf: out.pdf, chunks: 1, pages: out.pages, renderMs: m - started, mergeMs: Date.now() - m, trimMs, queueMs, deduplicated: true };
      } catch (err) {
        if (budget.aborted || ctx.signal?.aborted) throw new RenderAbortedError();
        if (!(err instanceof MergeError)) throw err;
        logger.warn("document.kop_dedupe_skipped", { code: err.code });
      } finally {
        await merge?.close();
      }
    }
    return { pdf, chunks: 1, pages: countPages(pdf), renderMs: Date.now() - started, mergeMs: 0, trimMs, queueMs };
  }

  // M6.1 (RSK-71): penggabungan di worker_threads — thread utama hanya merender & meneruskan potongan berurutan.
  const tasks: Array<Promise<Buffer>> = [];
  const launch = (i: number) => {
    const p = renderChunk(chunks[i]!);
    p.catch(() => undefined); // ditangani saat ditunggu berurutan
    tasks[i] = p;
  };
  let merge: MergeSession | null = null;
  let mergeMs = 0;
  try {
    merge = await openMerge(signal);
    for (let i = 0; i < Math.min(parallel, chunks.length); i++) launch(i);
    for (let i = 0; i < chunks.length; i++) {
      const buf = await tasks[i]!;
      if (i + parallel < chunks.length) launch(i + parallel);
      const m = Date.now();
      await merge.push(buf); // backpressure: menunggu worker selesai menyalin potongan ini
      mergeMs += Date.now() - m;
      delete tasks[i];
    }
    const m = Date.now();
    const out = await merge.finish();
    mergeMs += Date.now() - m;
    if (out.pdf.subarray(0, 5).toString("latin1") !== "%PDF-") throw new MergeError("NOT_PDF");
    return { pdf: out.pdf, chunks: chunks.length, pages: out.pages, renderMs: Date.now() - started - mergeMs, mergeMs, trimMs, queueMs };
  } catch (err) {
    internal.abort();
    await Promise.allSettled(tasks.filter(Boolean));
    if (budget.aborted || ctx.signal?.aborted) throw new RenderAbortedError();
    if (err instanceof MergeError && err.code === "BUSY") throw new RendererBusyError();
    throw err;
  } finally {
    await merge?.close();
  }
}
