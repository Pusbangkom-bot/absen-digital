import path from "node:path";
import { Worker } from "node:worker_threads";

/**
 * M6.1 (RSK-71): pengelola worker penggabung PDF.
 * - Satu worker per dokumen multi-potongan, dibatasi global (`MERGE_LIMITS.maxWorkers`) + antrean terbatas.
 * - Berkas worker = ESM murni `workers/pdf-merge-worker.mjs` (tidak dibundel Next; ikut diproses dari akar proyek).
 *   Untuk image Linux/standalone (M8–M9): salin folder `workers/` + dependensi `pdf-lib`.
 * - Batal/timeout/crash → `terminate()`; janji ditolak TEPAT SEKALI; slot dilepas di finally. Tidak ada fallback
 *   merge di thread utama.
 */
export const MERGE_LIMITS = {
  maxWorkers: 2,
  maxQueued: 6,
  /** Batas heap worker (MB) — dokumen 95 ribu baris terukur ±1,7 GB RSS total pada M6 Closeout. */
  maxOldGenerationSizeMb: 3072,
} as const;

export class MergeError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(`Penggabungan PDF gagal (${code}).`);
    this.name = "MergeError";
    this.code = code;
  }
}

const WORKER_PATH = path.join(process.cwd(), "workers", "pdf-merge-worker.mjs");
let active = 0;
const waiters: Array<{ resolve: () => void; reject: (e: Error) => void }> = [];

export function mergeStats(): { active: number; queued: number } {
  return { active, queued: waiters.length };
}

async function acquire(signal: AbortSignal): Promise<void> {
  if (active < MERGE_LIMITS.maxWorkers) {
    active++;
    return;
  }
  if (waiters.length >= MERGE_LIMITS.maxQueued) throw new MergeError("BUSY");
  await new Promise<void>((resolve, reject) => {
    const w = { resolve, reject };
    waiters.push(w);
    signal.addEventListener(
      "abort",
      () => {
        const i = waiters.indexOf(w);
        if (i >= 0) {
          waiters.splice(i, 1);
          reject(new MergeError("ABORTED"));
        }
      },
      { once: true },
    );
  });
  active++;
}
function release() {
  active--;
  waiters.shift()?.resolve();
}

export type MergeSession = {
  /** Kirim potongan berikutnya (berurutan); selesai setelah worker menyalin halamannya (backpressure). */
  push(part: Buffer): Promise<void>;
  /** Selesaikan & ambil PDF gabungan. */
  finish(): Promise<{ pdf: Buffer; pages: number }>;
  /** Hentikan worker (idempoten). */
  close(): Promise<void>;
};

/** Buka sesi merge (menunggu slot worker). `signal` membatalkan antrean & worker. */
export async function openMerge(signal: AbortSignal): Promise<MergeSession> {
  await acquire(signal);
  let worker: Worker;
  try {
    worker = new Worker(WORKER_PATH, { resourceLimits: { maxOldGenerationSizeMb: MERGE_LIMITS.maxOldGenerationSizeMb } });
  } catch {
    release();
    throw new MergeError("INIT_FAILED");
  }
  let closed = false;
  let seq = 0;
  let pending: { resolve: (v: unknown) => void; reject: (e: Error) => void; kind: "ack" | "done"; seq?: number } | null = null;
  let fatal: Error | null = null;

  const failAll = (e: Error) => {
    if (!fatal) fatal = e;
    const p = pending;
    pending = null;
    p?.reject(e);
  };
  worker.on("message", (m: { type?: string; seq?: number; code?: string; buf?: ArrayBuffer; pages?: number }) => {
    const p = pending;
    if (m?.type === "error") return failAll(new MergeError(typeof m.code === "string" ? m.code.slice(0, 32) : "MERGE_FAILED"));
    if (!p) return failAll(new MergeError("UNEXPECTED"));
    if (m?.type === "ack" && p.kind === "ack" && m.seq === p.seq) {
      pending = null;
      p.resolve(undefined);
    } else if (m?.type === "done" && p.kind === "done" && m.buf instanceof ArrayBuffer && typeof m.pages === "number") {
      pending = null;
      p.resolve({ pdf: Buffer.from(m.buf), pages: m.pages });
    } else failAll(new MergeError("BAD_REPLY"));
  });
  worker.on("error", () => failAll(new MergeError("CRASHED")));
  worker.on("exit", (code) => {
    if (!closed) failAll(new MergeError(code === 0 ? "EXITED" : "CRASHED"));
  });
  const onAbort = () => {
    failAll(new MergeError("ABORTED"));
    void close();
  };
  signal.addEventListener("abort", onAbort, { once: true });

  const wait = <T>(kind: "ack" | "done", s?: number) =>
    new Promise<T>((resolve, reject) => {
      if (fatal) return reject(fatal);
      pending = { resolve: resolve as (v: unknown) => void, reject, kind, ...(s !== undefined ? { seq: s } : {}) };
    });

  let closing: Promise<void> | null = null;
  /** Idempoten: semua pemanggil menunggu terminasi & pelepasan slot yang SAMA. */
  function close(): Promise<void> {
    closing ??= (async () => {
      closed = true;
      signal.removeEventListener("abort", onAbort);
      try {
        await worker.terminate();
      } finally {
        release();
      }
    })();
    return closing;
  }

  return {
    async push(part: Buffer) {
      if (fatal) throw fatal;
      const s = seq++;
      // Salinan berukuran tepat → ditransfer (tidak membawa sisa pool Buffer).
      const ab = part.buffer.slice(part.byteOffset, part.byteOffset + part.byteLength) as ArrayBuffer;
      const done = wait<void>("ack", s);
      worker.postMessage({ type: "chunk", seq: s, buf: ab }, [ab]);
      await done;
    },
    async finish() {
      if (fatal) throw fatal;
      const done = wait<{ pdf: Buffer; pages: number }>("done");
      worker.postMessage({ type: "finish", parts: seq, dedupe: process.env.ABSEN_MERGE_DEDUPE !== "0" }); // M8 B2 (0 = pembanding uji)
      return done;
    },
    close,
  };
}
