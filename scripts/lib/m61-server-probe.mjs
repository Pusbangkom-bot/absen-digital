/**
 * KHUSUS UJI (M6.1 Closeout, beban campuran): dimuat ke proses `next start` lewat
 * NODE_OPTIONS="--import ./scripts/lib/m61-server-probe.mjs" HANYA oleh scripts/m61-mixed-load.ts.
 * Mencatat tiap 1 s keterlambatan event loop thread utama server (p50/p95/p99/maks) dan memori proses, serta
 * masa hidup worker penggabung PDF (bukti bahwa permintaan berlangsung SAAT merge di worker). Tanpa data pribadi.
 * Tidak dipakai produksi.
 */
import fs from "node:fs";
import { monitorEventLoopDelay } from "node:perf_hooks";
import wt from "node:worker_threads";

const out = process.env.M61_PROBE_FILE;
if (out && wt.isMainThread) {
  const write = (o) => fs.appendFileSync(out, `${JSON.stringify({ t: Date.now(), ...o })}\n`);
  const h = monitorEventLoopDelay({ resolution: 10 });
  h.enable();
  setInterval(() => {
    const m = process.memoryUsage();
    write({ k: "el", p50: h.percentile(50) / 1e6, p95: h.percentile(95) / 1e6, p99: h.percentile(99) / 1e6, max: h.max / 1e6, rss: m.rss, heap: m.heapUsed, ext: m.external + m.arrayBuffers });
    h.reset();
  }, 1000).unref();
  const Orig = wt.Worker;
  wt.Worker = class ProbedWorker extends Orig {
    constructor(file, opts) {
      super(file, opts);
      const name = String(file);
      if (/pdf-merge-worker/.test(name)) {
        const id = this.threadId;
        write({ k: "worker.start", id });
        this.once("exit", (code) => write({ k: "worker.exit", id, code }));
      }
    }
  };
  write({ k: "probe.ready", pid: process.pid });
}
