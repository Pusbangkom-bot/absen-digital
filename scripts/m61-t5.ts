/**
 * M6.1 Closeout — Uji tekanan T5 (3.174 peserta × 30 sesi = 95.220 baris) dengan PENGAWASAN SUMBER DAYA.
 * Dijalankan per fase dalam proses terpisah agar memori dilepas di antara fase:
 *   npx tsx scripts/m61-t5.ts seed                 # DB uji absen_m6pdf_test: roster via layanan + catatan/TTD sintetis
 *   npx tsx scripts/m61-t5.ts run portrait|landscape
 *   npx tsx scripts/m61-t5.ts verify portrait|landscape   # buka PDF hasil dengan pdf.js (proses terpisah)
 *   npx tsx scripts/m61-t5.ts cancel               # pembatalan: snapshot, render Chromium, merge worker, antrean
 * Penjaga sumber daya (PENGATURAN UJI SEMENTARA, bukan batas produk): batalkan aman bila RAM bebas < GUARD_FREE_MB
 * (default 800) 3 sampel berturut-turut, atau commit bebas < GUARD_COMMIT_MB (default 600). Hasil ABORTED tidak
 * pernah dilaporkan sebagai PASS. Keluaran: var/test-artifacts/perf/m61-t5-*.json (+ PDF hasil di var/).
 */
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import "dotenv/config";

const run = promisify(execFile);
const ROOT = process.cwd();
const base = process.env.TEST_DATABASE_URL ?? "";
const url = process.env.M6_PDF_DATABASE_URL ?? base.replace(/\/absen_test(\?|$)/, "/absen_m6pdf_test$1");
if (!/\/[a-z0-9_]+_test(\?|$)/.test(url) || !/@(127\.0\.0\.1|localhost)[:/]/.test(url)) throw new Error("Menolak: DB uji kinerja harus lokal & berakhiran _test.");
process.env.DATABASE_URL = url;
process.env.TEST_DATABASE_URL = url;

const PEOPLE = 3174;
const SESSIONS = 30;
const SIGNED_PCT = 80;
const DISTINCT_PNG = 3000;
const NAME = `Pelatihan Uji Kapasitas T5 ${PEOPLE} x ${SESSIONS} (Sintetis)`;
const OUT = path.join(ROOT, "var", "test-artifacts", "perf");
const GUARD = { freeMb: Number(process.env.GUARD_FREE_MB ?? 800), commitMb: Number(process.env.GUARD_COMMIT_MB ?? 600), consecutive: 3 };

type Sample = { t: number; freeMb: number; commitFreeMb: number; cpuPct: number; rssMb: number; heapMb: number; extMb: number; chromiumMb: number; chromiumProcs: number; postgresMb: number; nodeProcs: number; renderer: { active: number; queued: number }; merge: { active: number; queued: number } };

async function ps(cmd: string): Promise<string> {
  try {
    const { stdout } = await run("powershell", ["-NoProfile", "-Command", cmd], { timeout: 8000, windowsHide: true });
    return stdout.trim();
  } catch {
    return "";
  }
}
async function systemSnapshot() {
  const out = await ps(
    "$o=Get-CimInstance Win32_OperatingSystem; $c=Get-Process -Name chrome-headless-shell,chrome -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '*ms-playwright*' }; $p=Get-Process -Name postgres -ErrorAction SilentlyContinue; $n=Get-Process -Name node -ErrorAction SilentlyContinue; " +
      "'{0}|{1}|{2}|{3}|{4}|{5}' -f [math]::Round($o.FreeVirtualMemory/1KB), [math]::Round(($c | Measure-Object WorkingSet64 -Sum).Sum/1MB), @($c).Count, [math]::Round(($p | Measure-Object WorkingSet64 -Sum).Sum/1MB), @($n).Count, [math]::Round($o.FreePhysicalMemory/1KB)",
  );
  const [commit, chrome, chromeN, pg, nodeN, free] = out.split("|").map(Number);
  return { commitFreeMb: commit ?? -1, chromiumMb: chrome ?? -1, chromiumProcs: chromeN ?? -1, postgresMb: pg ?? -1, nodeProcs: nodeN ?? -1, freeMb: free ?? Math.round(os.freemem() / 1048576) };
}
function cpuTimes() {
  return os.cpus().reduce((a, c) => ({ idle: a.idle + c.times.idle, total: a.total + Object.values(c.times).reduce((x, y) => x + y, 0) }), { idle: 0, total: 0 });
}
const pct = (a: number[], p: number) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]! : 0;
};

/** Pemantau: sampel tiap 1 s (OS tiap 3 s), penjaga sumber daya memanggil `onCritical` sekali. */
function startMonitor(stats: () => { renderer: { active: number; queued: number }; merge: { active: number; queued: number } }, onCritical: (why: string) => void) {
  const samples: Sample[] = [];
  let stop = false;
  let low = 0;
  let fired = false;
  let last = cpuTimes();
  let sys = { commitFreeMb: -1, chromiumMb: -1, chromiumProcs: -1, postgresMb: -1, nodeProcs: -1, freeMb: -1 };
  let tick = 0;
  const t0 = Date.now();
  const done = (async () => {
    while (!stop) {
      if (tick++ % 3 === 0) sys = await systemSnapshot();
      const cur = cpuTimes();
      const cpuPct = Math.round(100 * (1 - (cur.idle - last.idle) / Math.max(1, cur.total - last.total)));
      last = cur;
      const m = process.memoryUsage();
      const s: Sample = { t: Date.now() - t0, ...sys, freeMb: Math.round(os.freemem() / 1048576), cpuPct, rssMb: Math.round(m.rss / 1048576), heapMb: Math.round(m.heapUsed / 1048576), extMb: Math.round((m.external + m.arrayBuffers) / 1048576), ...stats() };
      samples.push(s);
      const critical = s.freeMb < GUARD.freeMb || (s.commitFreeMb >= 0 && s.commitFreeMb < GUARD.commitMb);
      low = critical ? low + 1 : 0;
      if (!fired && low >= GUARD.consecutive) {
        fired = true;
        onCritical(`RAM bebas ${s.freeMb} MB / commit bebas ${s.commitFreeMb} MB di bawah ambang uji (${GUARD.freeMb}/${GUARD.commitMb} MB)`);
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  })();
  return {
    samples,
    async stop() {
      stop = true;
      await done;
    },
  };
}
function summarize(samples: Sample[]) {
  const max = (k: keyof Sample) => Math.max(...samples.map((s) => s[k] as number));
  const min = (k: keyof Sample) => Math.min(...samples.filter((s) => (s[k] as number) >= 0).map((s) => s[k] as number));
  return {
    samples: samples.length,
    cpuPct: { p50: pct(samples.map((s) => s.cpuPct), 50), max: max("cpuPct") },
    peakNodeRssMb: max("rssMb"),
    peakNodeHeapMb: max("heapMb"),
    peakNodeExternalMb: max("extMb"),
    peakChromiumMb: max("chromiumMb"),
    peakChromiumProcs: max("chromiumProcs"),
    peakPostgresMb: max("postgresMb"),
    peakNodeProcs: max("nodeProcs"),
    minFreeRamMb: min("freeMb"),
    minCommitFreeMb: min("commitFreeMb"),
    peakRendererActive: Math.max(...samples.map((s) => s.renderer.active)),
    peakRendererQueued: Math.max(...samples.map((s) => s.renderer.queued)),
    peakMergeActive: Math.max(...samples.map((s) => s.merge.active)),
    peakMergeQueued: Math.max(...samples.map((s) => s.merge.queued)),
  };
}

async function seed() {
  const { resetTestDatabase } = await import("./reset-test-db");
  const { encodePng } = await import("@/shared/image/png");
  const acts = await import("@/modules/activities");
  const { integrityHash } = await import("@/modules/attendance");
  const { db } = await import("@/shared/db");
  const fx = await import("../tests/support/attendance-fixtures");
  await resetTestDatabase();
  const t0 = Date.now();
  function png(seed: number): Buffer {
    const w = 600;
    const h = 200;
    const px = new Uint8Array(w * h * 4);
    for (let s = 0; s < 2 + (seed % 3); s++) {
      for (let x = 30; x < w - 30; x++) {
        const y = Math.round(h / 2 + Math.sin((x + s * 40 + seed * 7) / (22 + (seed % 9))) * (h / 4) + ((seed * 13) % 17) - 8);
        for (let dy = -2; dy <= 2; dy++) {
          const i = (Math.min(h - 1, Math.max(0, y + dy)) * w + x) * 4;
          px[i] = px[i + 1] = px[i + 2] = 0;
          px[i + 3] = 255;
        }
      }
    }
    return encodePng(w, h, px, 6);
  }
  const sessions = Array.from({ length: SESSIONS }, (_, i) => {
    const day = 7 + Math.floor(i / 5);
    const sh = 7 + (i % 5) * 2;
    return { key: `s${i}`, date: `2026-12-${String(day).padStart(2, "0")}`, start: `${String(sh).padStart(2, "0")}:00`, end: `${String(sh + 1).padStart(2, "0")}:45`, title: `Mata Pelatihan Sintetis ${i + 1}` };
  });
  const built = await fx.buildTraining({ name: NAME, start: sessions[0]!.date, end: sessions.at(-1)!.date, participants: [{ key: "p0", name: "Peserta Kapasitas 0000", nip: null, institution: "Instansi Fiktif 0" }], teachers: [], sessions });
  for (let i = 1; i < PEOPLE; i += 50) {
    await Promise.all(
      Array.from({ length: Math.min(50, PEOPLE - i) }, (_, j) => {
        const n = i + j;
        return acts.addManual(built.id, "PESERTA", { kind: "EXTERNAL", name: `Peserta Kapasitas ${String(n + 1).padStart(4, "0")}`, nip: `19${String(70 + (n % 25)).padStart(2, "0")}0101209903${String(10000 + n).slice(-4)}`, positionTitle: n % 7 === 0 ? "Pengembang Teknologi Pembelajaran Ahli Muda (Sintetis)" : "Analis Sintetis", institution: `Instansi Fiktif ${1 + (n % 9)}`, rank: null, confirmPossibleDuplicate: true }, fx.actor);
      }),
    );
  }
  const form = await db().attendanceForm.findFirstOrThrow({ where: { activityId: built.id, formType: "PESERTA" } });
  const entries = await db().rosterEntry.findMany({ where: { formId: form.id, status: "ACTIVE" }, select: { id: true, snapName: true, snapNip: true, snapPositionTitle: true, snapUnitName: true } });
  const ses = await db().session.findMany({ where: { activityId: built.id }, orderBy: { startsAt: "asc" } });
  let made = 0;
  const cache = new Map<number, { buf: Buffer; sha: string }>();
  for (const s of ses) {
    const batchSig: Array<Record<string, unknown>> = [];
    const batchRec: Array<Record<string, unknown>> = [];
    for (const [i, e] of entries.entries()) {
      if ((i * 37 + Number(s.startTime.slice(0, 2))) % 100 >= SIGNED_PCT) continue;
      const k = made % DISTINCT_PNG;
      let p = cache.get(k);
      if (!p) {
        const buf = png(k + 1);
        p = { buf, sha: createHash("sha256").update(buf).digest("hex") };
        cache.set(k, p);
      }
      const sigId = randomUUID();
      const recId = randomUUID();
      const recordedAt = new Date();
      const d = (x: Date) => x.toISOString().slice(0, 10);
      batchSig.push({ id: sigId, png: p.buf, width: 600, height: 200, byteSize: p.buf.length, sha256: p.sha, inkPixels: 3000 });
      batchRec.push({
        id: recId, activityId: built.id, formId: form.id, formType: "PESERTA", sessionId: s.id, rosterEntryId: e.id, assignmentId: null, signatureId: sigId, recordedAt,
        idempotencyKey: randomUUID(), payloadSha256: createHash("sha256").update(recId).digest("hex"),
        snapName: e.snapName, snapNip: e.snapNip, snapPositionTitle: e.snapPositionTitle, snapUnitName: e.snapUnitName,
        sessionDate: s.localDate, sessionEndDate: s.endLocalDate, sessionStart: s.startTime, sessionEnd: s.endTime, sessionTitle: s.title,
        integritySha256: integrityHash({ id: recId, activityId: built.id, formId: form.id, formType: "PESERTA", sessionId: s.id, rosterEntryId: e.id, assignmentId: null, recordedAt, snapName: e.snapName, snapNip: e.snapNip, snapPositionTitle: e.snapPositionTitle, snapUnitName: e.snapUnitName, sessionDate: d(s.localDate), sessionEndDate: d(s.endLocalDate), sessionStart: s.startTime, sessionEnd: s.endTime, sessionTitle: s.title, viaOther: false, signatureSha256: p.sha }),
      });
      made++;
    }
    for (let i = 0; i < batchSig.length; i += 500) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await db().attendanceSignature.createMany({ data: batchSig.slice(i, i + 500) as any });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await db().attendanceRecord.createMany({ data: batchRec.slice(i, i + 500) as any });
    }
  }
  const res = { phase: "seed", activityId: built.id, roster: entries.length, sessions: ses.length, rows: entries.length * ses.length, records: made, distinctPng: DISTINCT_PNG, seedMs: Date.now() - t0 };
  await writeFile(path.join(OUT, "m61-t5-seed.json"), JSON.stringify(res, null, 2));
  console.warn(JSON.stringify(res));
  await db().$disconnect();
}

async function activityId(): Promise<string> {
  const { db } = await import("@/shared/db");
  const a = await db().activity.findFirst({ where: { name: NAME, deletedAt: null }, select: { id: true } });
  if (!a) throw new Error("Data T5 belum di-seed (jalankan fase seed).");
  return a.id;
}

async function renderOnce(o: "portrait" | "landscape") {
  const docs = await import("@/modules/documents");
  const { mergeStats, MERGE_LIMITS } = await import("@/modules/documents/infrastructure/merge-worker");
  const { closeRenderer, rendererStats, RENDER_LIMITS } = await import("@/modules/documents/infrastructure/chromium-renderer");
  const { SECTION_RENDER } = await import("@/modules/documents/application/sectioned-render");
  const fx = await import("../tests/support/attendance-fixtures");
  const { db } = await import("@/shared/db");
  const id = await activityId();
  const ac = new AbortController();
  let guardReason: string | null = null;
  const before = await systemSnapshot();
  const mon = startMonitor(() => ({ renderer: rendererStats(), merge: mergeStats() }), (why) => {
    guardReason = why;
    ac.abort();
  });
  const h = monitorEventLoopDelay({ resolution: 10 });
  h.enable();
  const s0 = Date.now();
  let result: Record<string, unknown>;
  try {
    const out = await docs.generateActivityDocument(id, "PESERTA", o, fx.actor, ac.signal);
    const totalMs = Date.now() - s0;
    const file = path.join(OUT, `m61-t5-${o}.pdf`);
    await writeFile(file, out.pdf);
    // Pemeriksaan ringan tanpa parse penuh (parse lengkap di fase verify, proses terpisah).
    const buf = out.pdf;
    const fonts = new Set<string>();
    for (let i = buf.indexOf("/BaseFont"); i >= 0; i = buf.indexOf("/BaseFont", i + 9)) {
      const m = /^\/BaseFont\s*\/([A-Za-z0-9+_-]+)/.exec(buf.subarray(i, i + 80).toString("latin1"));
      if (m) fonts.add(m[1]!.replace(/^[A-Z]{6}\+/, ""));
    }
    result = {
      result: "OK",
      rows: out.meta.rows,
      signatures: out.meta.signatures,
      pages: out.meta.pages,
      bytes: buf.length,
      chunks: out.meta.chunks,
      snapshotMs: out.meta.snapshotMs,
      renderMs: out.meta.renderMs,
      mergeMs: out.meta.mergeMs,
      trimMs: out.meta.trimMs,
      totalMs,
      header: buf.subarray(0, 5).toString("latin1"),
      eofOk: buf.subarray(-32).toString("latin1").includes("%%EOF"),
      fonts: [...fonts],
      arialOnly: fonts.size > 0 && [...fonts].every((f) => /^Arial/.test(f)),
      fontEmbedded: buf.indexOf("/FontFile2") >= 0,
      sha256: createHash("sha256").update(buf).digest("hex"),
    };
  } catch (err) {
    result = { result: guardReason ? "ABORTED_RESOURCE_GUARD" : "FAILED", error: err instanceof Error ? `${err.name}: ${err.message}` : String(err), guardReason, totalMs: Date.now() - s0 };
  }
  h.disable();
  await mon.stop();
  const ms = (ns: number) => Math.round(ns / 1e6);
  await new Promise((r) => setTimeout(r, 3000));
  const after = { renderer: rendererStats(), merge: mergeStats(), ...(await systemSnapshot()) };
  await closeRenderer();
  await new Promise((r) => setTimeout(r, 2000));
  const afterClose = await systemSnapshot();
  const res = {
    phase: "run",
    scenario: "t5",
    orientation: o,
    people: PEOPLE,
    sessions: SESSIONS,
    ...result,
    eventLoopMs: { p50: ms(h.percentile(50)), p95: ms(h.percentile(95)), p99: ms(h.percentile(99)), max: ms(h.max) },
    resources: summarize(mon.samples),
    before,
    afterRender: after,
    afterRendererClosed: afterClose,
    guard: GUARD,
    limits: { merge: MERGE_LIMITS, render: RENDER_LIMITS, section: SECTION_RENDER },
    machine: { node: process.version, cpus: os.cpus().length, totalMemMb: Math.round(os.totalmem() / 1048576) },
  };
  await writeFile(path.join(OUT, `m61-t5-${o}.json`), JSON.stringify({ ...res, timeline: mon.samples.filter((_, i) => i % 5 === 0) }, null, 2));
  const { timeline: _t, ...brief } = { ...res, timeline: null };
  void _t;
  console.warn(JSON.stringify(brief));
  await db().$disconnect();
}

async function verify(o: "portrait" | "landscape") {
  const file = path.join(OUT, `m61-t5-${o}.pdf`);
  const meta = JSON.parse(await readFile(path.join(OUT, `m61-t5-${o}.json`), "utf8")) as { pages: number; sha256: string };
  const data = await readFile(file);
  const sha = createHash("sha256").update(data).digest("hex");
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(path.join(ROOT, "node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs")).href;
  const t0 = Date.now();
  const doc = await pdfjs.getDocument({ data: new Uint8Array(data), verbosity: 0, disableFontFace: true }).promise;
  const pick = [1, 2, Math.floor(doc.numPages / 2), doc.numPages];
  const pages: Array<{ n: number; w: number; h: number; first: string; hasTitle: boolean; images: number }> = [];
  for (const n of pick) {
    const pg = await doc.getPage(n);
    const tc = await pg.getTextContent();
    const items = tc.items.filter((it): it is typeof it & { str: string } => "str" in it).map((it) => it.str).filter((s) => s.trim());
    const ops = await pg.getOperatorList();
    let images = 0;
    for (const fn of ops.fnArray) if (fn === pdfjs.OPS.paintImageXObject) images++;
    const [x0, y0, x1, y1] = pg.view as [number, number, number, number];
    pages.push({ n, w: Math.round(x1 - x0), h: Math.round(y1 - y0), first: items[0] ?? "", hasTitle: items.includes("DAFTAR HADIR"), images });
  }
  const res = { phase: "verify", orientation: o, opened: true, numPages: doc.numPages, pagesMatchMeta: doc.numPages === meta.pages, shaMatch: sha === meta.sha256, sampledPages: pages, ms: Date.now() - t0, rssMb: Math.round(process.memoryUsage().rss / 1048576) };
  await writeFile(path.join(OUT, `m61-t5-${o}-verify.json`), JSON.stringify(res, null, 2));
  console.warn(JSON.stringify(res));
  await doc.cleanup();
  if (process.env.KEEP_PDF !== "1") await unlink(file);
}

/** Pembatalan pada empat fase. Fase dideteksi dari statistik renderer/merge (bukan tebakan waktu semata). */
async function cancel() {
  const docs = await import("@/modules/documents");
  const { mergeStats } = await import("@/modules/documents/infrastructure/merge-worker");
  const { closeRenderer, rendererStats } = await import("@/modules/documents/infrastructure/chromium-renderer");
  const fx = await import("../tests/support/attendance-fixtures");
  const { db } = await import("@/shared/db");
  const id = await activityId();
  const results: unknown[] = [];
  // Penjaga sumber daya juga berlaku pada uji pembatalan: kondisi kritis → batalkan SEMUA permintaan.
  const live = new Set<AbortController>();
  let guardReason: string | null = null;
  const mon = startMonitor(() => ({ renderer: rendererStats(), merge: mergeStats() }), (why) => {
    guardReason = why;
    for (const c of live) c.abort();
  });
  const track = () => {
    const c = new AbortController();
    live.add(c);
    if (guardReason) c.abort();
    return c;
  };
  const waitFor = async (cond: () => boolean, timeoutMs: number) => {
    const t0 = Date.now();
    while (!cond()) {
      if (Date.now() - t0 > timeoutMs) return false;
      await new Promise((r) => setTimeout(r, 25));
    }
    return true;
  };
  const settle = async (p: Promise<unknown>) => {
    try {
      await p;
      return "SELESAI (tidak dibatalkan)";
    } catch (err) {
      return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    }
  };
  async function phase(name: string, trigger: () => Promise<boolean>, orientation: "portrait" | "landscape" = "portrait") {
    const ac = track();
    const s0 = Date.now();
    let produced = false;
    const p = docs.generateActivityDocument(id, "PESERTA", orientation, fx.actor, ac.signal).then((x) => {
      produced = x.pdf.length > 0;
      return x;
    });
    const reached = await trigger();
    const atAbort = { renderer: rendererStats(), merge: mergeStats(), ms: Date.now() - s0 };
    ac.abort();
    const outcome = await settle(p);
    const stoppedMs = Date.now() - s0;
    await new Promise((r) => setTimeout(r, 3000));
    const after = { renderer: rendererStats(), merge: mergeStats(), ...(await systemSnapshot()) };
    const r = { phase: name, reachedPhase: reached, atAbort, outcome, partialPdfReturned: produced, stoppedAfterMs: stoppedMs, after, clean: after.renderer.active === 0 && after.renderer.queued === 0 && after.merge.active === 0 && after.merge.queued === 0 && !produced };
    results.push(r);
    console.warn(JSON.stringify(r));
  }
  // 1) Snapshot DB: dibatalkan sebelum renderer/merge mana pun aktif.
  await phase("snapshot", async () => {
    await new Promise((r) => setTimeout(r, 150));
    return rendererStats().active === 0 && mergeStats().active === 0;
  });
  // 2) Render Chromium: renderer aktif, merge belum aktif.
  await phase("render", async () => waitFor(() => rendererStats().active > 0 && mergeStats().active === 0, 180_000));
  // 3) Merge worker: worker merge aktif.
  await phase("merge", async () => waitFor(() => mergeStats().active > 0, 300_000));
  // 4) Antrean: dokumen A menempati renderer; dokumen B menunggu slot → B dibatalkan saat antre, lalu A dibatalkan.
  {
    const acA = track();
    const pA = docs.generateActivityDocument(id, "PESERTA", "portrait", fx.actor, acA.signal);
    await waitFor(() => rendererStats().active >= 2, 180_000);
    const acB = track();
    const s0 = Date.now();
    let producedB = false;
    const pB = docs.generateActivityDocument(id, "PESERTA", "landscape", fx.actor, acB.signal).then((x) => {
      producedB = x.pdf.length > 0;
      return x;
    });
    const queued = await waitFor(() => rendererStats().queued > 0, 120_000);
    const atAbort = { renderer: rendererStats(), merge: mergeStats(), ms: Date.now() - s0 };
    acB.abort();
    const outB = await settle(pB);
    const stoppedB = Date.now() - s0;
    const midStats = { renderer: rendererStats(), merge: mergeStats() };
    acA.abort();
    const outA = await settle(pA);
    await new Promise((r) => setTimeout(r, 3000));
    const after = { renderer: rendererStats(), merge: mergeStats(), ...(await systemSnapshot()) };
    const r = { phase: "queue", reachedPhase: queued, atAbort, outcome: outB, stoppedAfterMs: stoppedB, partialPdfReturned: producedB, statsAfterQueuedAbort: midStats, holderOutcome: outA, after, clean: after.renderer.active === 0 && after.renderer.queued === 0 && after.merge.active === 0 && after.merge.queued === 0 && !producedB };
    results.push(r);
    console.warn(JSON.stringify(r));
  }
  await mon.stop();
  await closeRenderer();
  await new Promise((r) => setTimeout(r, 2000));
  const final = await systemSnapshot();
  await writeFile(path.join(OUT, "m61-t5-cancel.json"), JSON.stringify({ guardReason, resources: summarize(mon.samples), results, afterRendererClosed: final, activeHandles: (process as unknown as { _getActiveHandles?: () => unknown[] })._getActiveHandles?.().length ?? null }, null, 2));
  console.warn(JSON.stringify({ afterRendererClosed: final }));
  await db().$disconnect();
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const [cmd, arg] = process.argv.slice(2);
  const o = arg === "landscape" ? "landscape" : "portrait";
  if (cmd === "seed") return seed();
  if (cmd === "run") return renderOnce(o);
  if (cmd === "verify") return verify(o);
  if (cmd === "cancel") return cancel();
  if (cmd === "size") return void console.warn((await stat(path.join(OUT, `m61-t5-${o}.pdf`))).size);
  throw new Error("Perintah: seed | run <o> | verify <o> | cancel");
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
