// M9.3B.2: `playwright` dimuat MALAS (hanya saat render). Impor tingkat atas memuat playwright-core yang membaca
// `browsers.json` lewat require dinamis — tidak terlacak bundler serverless → seluruh halaman/rute yang mengimpor
// modul documents gagal dimuat (HTTP 500 /dokumen di Netlify) walau PDF tidak pernah dirender di sana.
import type { Browser, BrowserContext } from "playwright";
import type { Orientation } from "../domain/model";

/**
 * Renderer PDF server-side (DEC-066, docs/07 §2, §9):
 * - satu instance Chromium dipakai ulang per proses, konkurensi dibatasi semaphore + ANTREAN TERBATAS (M6);
 * - JavaScript halaman dinonaktifkan; semua request jaringan diblok kecuali `data:` dan sumber daya internal
 *   `https://dokumen.invalid/…` yang dilayani dari MEMORI proses (PNG tanda tangan) — TLD .invalid tidak pernah
 *   di-resolve, tidak ada koneksi keluar;
 * - ukuran kertas dari CSS @page (A4), tanpa header/footer browser;
 * - context/page selalu ditutup di `finally` (sukses, gagal, timeout, atau dibatalkan klien).
 */
export const RENDER_LIMITS = {
  /** Render bersamaan per proses. */
  maxConcurrent: 2,
  /** Permintaan yang boleh menunggu giliran; lebih dari ini ditolak cepat ("server sibuk"). */
  maxQueued: 6,
  /** Batas waktu default satu render (ms). */
  timeoutMs: 60_000,
} as const;

export const INTERNAL_RESOURCE_ORIGIN = "https://dokumen.invalid/";

export class RendererBusyError extends Error {
  constructor() {
    super("Renderer sibuk.");
    this.name = "RendererBusyError";
  }
}
export class RenderAbortedError extends Error {
  constructor(message = "Render dibatalkan.") {
    super(message);
    this.name = "RenderAbortedError";
  }
}

let browserPromise: Promise<Browser> | null = null;
let active = 0;
const waiters: Array<{ resolve: () => void; reject: (e: Error) => void }> = [];

/** Statistik untuk uji/pengukuran (tanpa data dokumen). */
export function rendererStats(): { active: number; queued: number } {
  return { active, queued: waiters.length };
}

async function acquire(signal?: AbortSignal): Promise<void> {
  if (active < RENDER_LIMITS.maxConcurrent) {
    active += 1;
    return;
  }
  if (waiters.length >= RENDER_LIMITS.maxQueued) throw new RendererBusyError();
  await new Promise<void>((resolve, reject) => {
    const w = { resolve, reject };
    waiters.push(w);
    signal?.addEventListener(
      "abort",
      () => {
        const i = waiters.indexOf(w);
        if (i >= 0) {
          waiters.splice(i, 1);
          reject(new RenderAbortedError());
        }
      },
      { once: true },
    );
  });
  active += 1;
}

function release(): void {
  active -= 1;
  waiters.shift()?.resolve();
}

function getBrowser(): Promise<Browser> {
  if (!browserPromise) {
    browserPromise = import("playwright")
      .then(({ chromium }) => chromium.launch({ headless: true }))
      .then((b) => {
        b.on("disconnected", () => {
          browserPromise = null;
        });
        return b;
      })
      .catch((err: unknown) => {
        browserPromise = null;
        throw err;
      });
  }
  return browserPromise;
}

export type RenderOptions = {
  orientation: Orientation;
  /**
   * Penanda dokumen uji di area margin atas (hanya PoC/pengujian; tidak memengaruhi tata letak isi).
   * Dokumen operasional tidak memakai header/footer apa pun (DEC-043, EXP-06).
   */
  testMarker?: string;
  /** Sumber daya internal (path relatif → byte PNG) yang direferensikan HTML lewat INTERNAL_RESOURCE_ORIGIN. */
  resources?: ReadonlyMap<string, Uint8Array>;
  timeoutMs?: number;
  signal?: AbortSignal;
};

export type RenderResult = { pdf: Buffer; durationMs: number; queueMs: number; browserVersion: string };

export async function renderPdf(html: string, opts: RenderOptions): Promise<RenderResult> {
  const queued = Date.now();
  if (opts.signal?.aborted) throw new RenderAbortedError();
  await acquire(opts.signal);
  const started = Date.now();
  const timeoutMs = opts.timeoutMs ?? RENDER_LIMITS.timeoutMs;
  let context: BrowserContext | null = null;
  let timer: NodeJS.Timeout | null = null;
  let onAbort: (() => void) | null = null;
  try {
    const browser = await getBrowser();
    context = await browser.newContext({ javaScriptEnabled: false, offline: false });
    const ctx = context;
    const work = (async () => {
      const page = await ctx.newPage();
      page.setDefaultTimeout(timeoutMs);
      await page.route("**/*", (route) => {
        const url = route.request().url();
        if (url.startsWith("data:")) return route.continue();
        if (opts.resources && url.startsWith(INTERNAL_RESOURCE_ORIGIN)) {
          const body = opts.resources.get(url.slice(INTERNAL_RESOURCE_ORIGIN.length));
          if (body) return route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from(body.buffer, body.byteOffset, body.byteLength) });
        }
        return route.abort("blockedbyclient");
      });
      await page.setContent(html, { waitUntil: "load", timeout: timeoutMs });
      await page.emulateMedia({ media: "print" });
      const marker = opts.testMarker
        ? `<div style="width:100%;font-family:Arial,sans-serif;font-size:7px;color:#666;text-align:center;letter-spacing:0.3px;">${opts.testMarker
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")}</div>`
        : null;
      return page.pdf({
        preferCSSPageSize: true,
        printBackground: true,
        format: "A4",
        landscape: opts.orientation === "landscape",
        displayHeaderFooter: marker !== null,
        headerTemplate: marker ?? "<span></span>",
        footerTemplate: "<span></span>",
        tagged: true,
        outline: false,
      });
    })();
    const guard = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new RenderAbortedError("Batas waktu render terlampaui.")), timeoutMs);
      if (opts.signal) {
        // Pembatalan yang terjadi sebelum listener terpasang (saat menunggu browser/context) tetap dihormati.
        if (opts.signal.aborted) reject(new RenderAbortedError());
        onAbort = () => reject(new RenderAbortedError());
        opts.signal.addEventListener("abort", onAbort, { once: true });
      }
    });
    // Bila timeout/abort menang, `context.close()` di finally menghentikan pekerjaan Chromium yang tersisa.
    work.catch(() => undefined);
    const pdf = await Promise.race([work, guard]);
    if (pdf.subarray(0, 5).toString("latin1") !== "%PDF-") throw new Error("Output renderer bukan PDF.");
    return { pdf, durationMs: Date.now() - started, queueMs: started - queued, browserVersion: browser.version() };
  } finally {
    if (timer) clearTimeout(timer);
    if (onAbort && opts.signal) opts.signal.removeEventListener("abort", onAbort);
    if (context) await context.close().catch(() => undefined);
    release();
  }
}

export async function closeRenderer(): Promise<void> {
  if (browserPromise) {
    const b = await browserPromise;
    browserPromise = null;
    await b.close();
  }
}
