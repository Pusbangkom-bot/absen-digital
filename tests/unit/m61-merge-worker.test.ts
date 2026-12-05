/**
 * Unit M6.1 (RSK-71) — worker penggabung PDF nyata (node:worker_threads): urutan halaman, galat input,
 * pembatalan, batas slot/antrean, dan tidak ada worker yatim (slot kembali 0).
 */
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { MERGE_LIMITS, MergeError, mergeStats, openMerge } from "@/modules/documents/infrastructure/merge-worker";

async function pdfOf(pages: number, tag: number): Promise<Buffer> {
  const d = await PDFDocument.create();
  for (let i = 0; i < pages; i++) d.addPage([200 + tag, 300]);
  return Buffer.from(await d.save());
}

describe("merge worker", () => {
  it("menggabungkan berurutan dengan backpressure; slot dilepas", async () => {
    const m = await openMerge(new AbortController().signal);
    try {
      await m.push(await pdfOf(2, 1));
      await m.push(await pdfOf(3, 2));
      const out = await m.finish();
      expect(out.pages).toBe(5);
      const doc = await PDFDocument.load(out.pdf);
      expect(doc.getPages().map((p) => p.getWidth())).toEqual([201, 201, 202, 202, 202]);
    } finally {
      await m.close();
    }
    expect(mergeStats()).toEqual({ active: 0, queued: 0 });
  }, 30_000);

  it("bukan PDF → galat (tanpa hasil parsial); worker dihentikan", async () => {
    const m = await openMerge(new AbortController().signal);
    await expect(m.push(Buffer.from("bukan pdf sama sekali"))).rejects.toMatchObject({ code: "NOT_PDF" });
    await expect(m.finish()).rejects.toBeInstanceOf(MergeError);
    await m.close();
    expect(mergeStats().active).toBe(0);
  }, 30_000);

  it("PDF rusak → MERGE_FAILED", async () => {
    const m = await openMerge(new AbortController().signal);
    await expect(m.push(Buffer.from("%PDF-1.7\nrusak"))).rejects.toMatchObject({ code: "MERGE_FAILED" });
    await m.close();
  }, 30_000);

  it("pembatalan menghentikan worker & menolak operasi yang menunggu", async () => {
    const ac = new AbortController();
    const m = await openMerge(ac.signal);
    await m.push(await pdfOf(1, 1));
    ac.abort();
    await expect(m.finish()).rejects.toMatchObject({ code: "ABORTED" });
    await m.close();
    expect(mergeStats().active).toBe(0);
  }, 30_000);

  it("slot penuh → antre; antrean penuh → BUSY; antrean dibatalkan dilepas", async () => {
    const held = await Promise.all(Array.from({ length: MERGE_LIMITS.maxWorkers }, () => openMerge(new AbortController().signal)));
    const qc = new AbortController();
    const queued = Array.from({ length: MERGE_LIMITS.maxQueued }, () => openMerge(qc.signal));
    for (const q of queued) q.catch(() => undefined);
    expect(mergeStats()).toEqual({ active: MERGE_LIMITS.maxWorkers, queued: MERGE_LIMITS.maxQueued });
    await expect(openMerge(new AbortController().signal)).rejects.toMatchObject({ code: "BUSY" });
    qc.abort();
    for (const q of queued) await expect(q).rejects.toMatchObject({ code: "ABORTED" });
    for (const h of held) await h.close();
    expect(mergeStats()).toEqual({ active: 0, queued: 0 });
  }, 60_000);
});
