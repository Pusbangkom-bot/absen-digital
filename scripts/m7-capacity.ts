/**
 * M7 — uji kapasitas REPRESENTATIF finalisasi/arsip + uji crash nyata (UJI SAJA; DB `absen_m6pdf_test`, DATA SINTETIS).
 *
 *   npx tsx scripts/m7-capacity.ts            # A: 30 peserta × 3 sesi, 4 jenis (8 PDF) + finalisasi ulang;
 *                                             # B: 300 peserta × 10 sesi, 2 jenis (4 PDF); C: crash proses nyata.
 *
 * Diukur: waktu job, dokumen, ukuran arsip, pertumbuhan DB & WAL (pg_wal_lsn_diff), puncak RSS/heap Node, puncak
 * Chromium (working set), event loop maks. Crash: proses anak menjalankan job lalu DIMATIKAN (taskkill /T /F) di tengah
 * render → lease kedaluwarsa → runner lain memulihkan (attempt 2) → satu versi arsip, staging bersih, Chromium yatim 0.
 * Penjaga: commit bebas < 1.200 MB sebelum skenario → skenario dilewati (NOT RUN), bukan dipaksa.
 * T5 3.174 × 30 & beban campuran HTTP penuh TIDAK dijalankan di sini (DEFERRED TO M8).
 */
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { promisify } from "node:util";
import "dotenv/config";

const base = process.env.TEST_DATABASE_URL ?? "";
const url = process.env.M6_PDF_DATABASE_URL ?? base.replace(/\/absen_test(\?|$)/, "/absen_m6pdf_test$1");
process.env.DATABASE_URL = url;
process.env.TEST_DATABASE_URL = url;
const run = promisify(execFile);
const mb = (n: number) => Math.round(n / 1048576);
const wib = (d: number) => new Date(Date.now() + 7 * 3600_000 + d * 86_400_000).toISOString().slice(0, 10);

async function commitFreeMb(): Promise<number | null> {
  if (os.platform() !== "win32") return null;
  try {
    const { stdout } = await run("powershell.exe", ["-NoProfile", "-Command", "[int]((Get-CimInstance Win32_OperatingSystem).FreeVirtualMemory/1024)"]);
    return Number(stdout.trim());
  } catch {
    return null;
  }
}
async function chromium(): Promise<{ procs: number; wsMb: number }> {
  if (os.platform() !== "win32") return { procs: 0, wsMb: 0 };
  try {
    // M8 Closeout: hanya Chromium TURUNAN proses uji ini (server operasional PO :3100 dapat memiliki Chromium sendiri
    // yang tidak boleh dihentikan dan tidak boleh dihitung sebagai yatim milik uji).
    const ps1 = `$all = @{}; Get-CimInstance Win32_Process | ForEach-Object { $all[[int]$_.ProcessId] = $_ }; $mine = @(); foreach ($p in $all.Values) { if ($p.ExecutablePath -notlike '*ms-playwright*') { continue }; $q = $p; $hit = $false; for ($i = 0; $i -lt 12 -and $q; $i++) { if ([int]$q.ParentProcessId -eq ${process.pid}) { $hit = $true; break }; $q = $all[[int]$q.ParentProcessId] }; if ($hit) { $mine += $p } }; "$(@($mine).Count) $([int](($mine | Measure-Object WorkingSetSize -Sum).Sum/1MB))"`;
    const { stdout } = await run("powershell.exe", ["-NoProfile", "-Command", ps1]);
    const [a, b] = stdout.trim().split(/\s+/).map(Number);
    return { procs: a ?? 0, wsMb: b ?? 0 };
  } catch {
    return { procs: 0, wsMb: 0 };
  }
}

async function main() {
  const mode = process.argv[2] ?? "all";
  const acts = await import("@/modules/activities");
  const archive = await import("@/modules/archive");
  const { submitAttendance } = await import("@/modules/attendance");
  const { closeRenderer } = await import("@/modules/documents/infrastructure/chromium-renderer");
  const { db } = await import("@/shared/db");
  const fx = await import("../tests/support/attendance-fixtures");
  const actor = fx.actor;
  const version = async (id: string) => (await acts.getActivity(id)).version;

  if (mode === "crash-child") {
    // Proses anak: proses job yang sudah dibuat (akan DIMATIKAN induk di tengah render).
    await archive.runFinalizationOnce(`anak-${process.pid}`);
    return;
  }

  const { resetTestDatabase } = await import("./reset-test-db");
  await resetTestDatabase();
  let n = 20_000;
  const chromiumBefore = (await chromium()).procs;
  if (chromiumBefore > 0) throw new Error(`Ada ${chromiumBefore} proses Chromium Playwright lain berjalan; hentikan dulu agar hitungan yatim valid.`);
  const results: Record<string, unknown> = { machine: { cpus: os.cpus().length, totalRamMb: mb(os.totalmem()), node: process.version }, generatedAt: new Date().toISOString() };

  async function build(name: string, people: number, sessions: number, aux: boolean, signRate: number) {
    const b = await fx.buildTraining({
      name,
      start: wib(-sessions - 1),
      end: wib(-1),
      participants: Array.from({ length: people }, (_, i) => ({ key: `p${i}`, name: `Peserta Kapasitas ${String(i + 1).padStart(4, "0")}`, nip: i % 5 === 0 ? null : `1985${String(1 + (i % 12)).padStart(2, "0")}${String(1 + (i % 27)).padStart(2, "0")}2099${String(10000 + i).slice(-4)}` })),
      teachers: [{ key: "g1", name: "Pengajar Kapasitas" }],
      sessions: Array.from({ length: sessions }, (_, s) => ({ key: `s${s}`, date: wib(-sessions - 1 + s), start: "08:00", end: "10:00", title: `Mapel Kapasitas ${s + 1}`, teachers: ["g1"] })),
      forceOpen: true,
    });
    if (aux) {
      await acts.enableAuxForm(b.id, "SEMINAR_KIT", actor);
      await acts.enableAuxForm(b.id, "CHECKIN", actor);
      await acts.saveKitConfig(b.id, null, [{ label: "Tas" }, { label: "Modul" }], actor);
      await acts.setCheckinLocation(b.id, "Wisma Sintetis", actor);
      for (const [t, d] of [["SEMINAR_KIT", -sessions - 1], ["CHECKIN", -sessions - 1]] as const) await acts.setAuxWindow(b.id, t, { startDate: wib(d), startTime: "06:00", endDate: wib(d), endTime: "07:00", reason: "Jadwal" }, actor);
    }
    let signed = 0;
    for (let s = 0; s < sessions; s++) {
      for (let i = 0; i < people; i++) {
        if ((i * 7 + s * 3) % 100 >= signRate) continue;
        await submitAttendance({ token: b.tokens.PESERTA!, sessionId: b.sessions[`s${s}`]!, entryId: b.entries[`p${i}`]!, idempotencyKey: randomUUID(), signature: fx.signatureDataUrl(n++ % 400) });
        signed++;
      }
      await submitAttendance({ token: b.tokens.PENGAJAR!, sessionId: b.sessions[`s${s}`]!, entryId: b.entries.g1!, idempotencyKey: randomUUID(), signature: fx.signatureDataUrl(n++ % 400) });
      for (const f of ["PESERTA", "PENGAJAR"]) await acts.setGatePolicy(b.id, b.sessions[`s${s}`]!, b.formIds[f]!, { mode: "IKUTI_JADWAL" }, actor);
    }
    return { b, rows: people * sessions, signed };
  }

  async function measure(label: string, id: string, fn: () => Promise<unknown>) {
    const commit0 = await commitFreeMb();
    if (commit0 !== null && commit0 < 1200) return { label, status: "NOT RUN", reason: `commit bebas ${commit0} MB < 1200 MB` };
    const sz0 = (await db().$queryRaw<Array<{ s: bigint; lsn: string }>>`SELECT pg_database_size(current_database()) AS s, pg_current_wal_lsn()::text AS lsn`)[0]!;
    const h = monitorEventLoopDelay({ resolution: 10 });
    h.enable();
    let peak = { rss: 0, heap: 0, chrome: 0, chromeProcs: 0, minCommitFree: commit0 ?? 0 };
    let polling = true;
    let tick = 0;
    const poll = (async () => {
      while (polling) {
        const m = process.memoryUsage();
        const c = await chromium();
        const cf = tick++ % 3 === 0 ? await commitFreeMb() : null;
        peak = { rss: Math.max(peak.rss, m.rss), heap: Math.max(peak.heap, m.heapUsed), chrome: Math.max(peak.chrome, c.wsMb), chromeProcs: Math.max(peak.chromeProcs, c.procs), minCommitFree: cf !== null ? Math.min(peak.minCommitFree, cf) : peak.minCommitFree };
        await new Promise((r) => setTimeout(r, 700));
      }
    })();
    const cpu0 = process.cpuUsage();
    const t0 = Date.now();
    await fn();
    const ms = Date.now() - t0;
    const cpu = process.cpuUsage(cpu0);
    polling = false;
    await poll;
    h.disable();
    const sz1 = (await db().$queryRaw<Array<{ s: bigint; wal: string }>>`SELECT pg_database_size(current_database()) AS s, pg_wal_lsn_diff(pg_current_wal_lsn(), ${sz0.lsn}::pg_lsn)::text AS wal`)[0]!;
    const ov = await archive.archiveOverview(id);
    const v = ov.versions[0]!;
    const job = await archive.latestFinalizationJob(id);
    return {
      label,
      status: job?.status === "SUCCEEDED" ? "PASS" : `FAIL (${job?.status})`,
      jobMs: ms,
      documents: v.docCount,
      archiveBytes: v.documents.reduce((x, d) => x + d.byteSize, 0),
      pages: v.documents.reduce((x, d) => x + d.pageCount, 0),
      dbGrowthMb: mb(Number(sz1.s - sz0.s)),
      walMb: mb(Number(sz1.wal)),
      peakNodeRssMb: mb(peak.rss),
      peakNodeHeapMb: mb(peak.heap),
      peakChromiumMb: peak.chrome,
      peakChromiumProcs: peak.chromeProcs,
      eventLoopMaxMs: Math.round(h.max / 1e6),
      // CPU proses Node (termasuk worker merge; Chromium = proses terpisah, diukur lewat working set).
      nodeCpuMs: Math.round((cpu.user + cpu.system) / 1000),
      nodeCpuAvgPctOfOneCore: Math.round(((cpu.user + cpu.system) / 1000 / Math.max(1, ms)) * 100),
      commitFreeStartMb: commit0,
      commitFreeMinMb: peak.minCommitFree,
    };
  }
  const finalize = async (id: string, label: string) => {
    await archive.requestFinalization(id, { version: await version(id), reason: label, confirm: "FINAL", requestKey: randomUUID() }, actor);
    const r = await archive.runFinalizationOnce("m7-capacity");
    if (r?.outcome !== "SUCCEEDED") throw new Error(`finalisasi ${label}: ${r?.outcome}`);
  };

  // A — 30 peserta × 3 sesi, 4 jenis → 8 PDF; lalu buka kembali + finalisasi ulang (versi 2).
  const A = await build("Kapasitas A — 30 peserta 4 jenis", 30, 3, true, 80);
  results.A = { rows: A.rows, signed: A.signed, first: await measure("A v1 (8 PDF)", A.b.id, () => finalize(A.b.id, "A v1")) };
  await acts.reopenActivity(A.b.id, await version(A.b.id), "Uji finalisasi ulang", "BUKA", actor);
  (results.A as Record<string, unknown>).refinalize = await measure("A v2 (finalisasi ulang)", A.b.id, () => finalize(A.b.id, "A v2"));

  // B — 300 peserta × 10 sesi, 2 jenis → 4 PDF.
  const B = await build("Kapasitas B — 300 × 10", 300, 10, false, 85);
  results.B = { rows: B.rows, signed: B.signed, run: await measure("B (300 × 10, 4 PDF)", B.b.id, () => finalize(B.b.id, "Kapasitas B 300 x 10")) };
  await closeRenderer();

  // C — crash proses nyata di tengah render, pemulihan lewat lease kedaluwarsa.
  const C = await build("Kapasitas C — crash", 60, 4, false, 80);
  const job = await archive.requestFinalization(C.b.id, { version: await version(C.b.id), reason: "Uji crash", confirm: "FINAL", requestKey: randomUUID() }, actor);
  const child = spawn(process.execPath, [path.join(process.cwd(), "node_modules", "tsx", "dist", "cli.mjs"), "scripts/m7-capacity.ts", "crash-child"], { env: process.env, stdio: "ignore" });
  const t0 = Date.now();
  let killedAt: number | null = null;
  while (Date.now() - t0 < 180_000) {
    const j = await db().finalizationJob.findUniqueOrThrow({ where: { id: job.id } });
    if (j.status === "RUNNING" && j.docsDone >= 1) {
      if (os.platform() === "win32") await run("taskkill", ["/T", "/F", "/PID", String(child.pid)]).catch(() => undefined);
      else child.kill("SIGKILL");
      killedAt = Date.now();
      break;
    }
    if (["SUCCEEDED", "FAILED"].includes(j.status)) break;
    await new Promise((r) => setTimeout(r, 300));
  }
  await new Promise((r) => setTimeout(r, 3000));
  const afterKill = await db().finalizationJob.findUniqueOrThrow({ where: { id: job.id } });
  const staged = await db().finalizationStaging.count({ where: { jobId: job.id } });
  const orphan = await chromium();
  // Tunggu lease kedaluwarsa (60 s) lalu runner lain memulihkan.
  while (true) {
    const j = await db().finalizationJob.findUniqueOrThrow({ where: { id: job.id } });
    if (!j.leaseExpiresAt || j.leaseExpiresAt.getTime() < Date.now() - 1000) break;
    await new Promise((r) => setTimeout(r, 2000));
  }
  const rec = await archive.runFinalizationOnce("m7-capacity-pemulih");
  const end = await db().finalizationJob.findUniqueOrThrow({ where: { id: job.id } });
  results.C = {
    killedDuringRender: killedAt !== null,
    stateAfterKill: { status: afterKill.status, docsDone: afterKill.docsDone, stagedRows: staged, chromiumProcsAfterKill: orphan.procs },
    recovery: { outcome: rec?.outcome, attempt: end.attempt, status: end.status },
    archiveVersions: await db().documentArchiveVersion.count({ where: { activityId: C.b.id } }),
    stagingLeft: await db().finalizationStaging.count({ where: { jobId: job.id } }),
    activityStatus: (await acts.getActivity(C.b.id)).status,
  };
  await closeRenderer();

  // D — pencegahan job ganda saat RUNNING, pembatalan di tengah render, kegagalan render, retry (120 × 5, 2 jenis).
  const D = await build("Kapasitas D — batal & gagal", 120, 5, false, 80);
  const code = async (p: Promise<unknown>) => p.then(() => "OK", (e: { code?: string }) => e?.code ?? "ERR");
  const dJob1 = await archive.requestFinalization(D.b.id, { version: await version(D.b.id), reason: "D batal", confirm: "FINAL", requestKey: randomUUID() }, actor);
  let dupWhileRunning = "";
  let secondRunner: unknown = "belum";
  const dCancel = await archive.runFinalizationOnce("m7-capacity-d", {
    afterDocument: async (n) => {
      if (n !== 1) return;
      dupWhileRunning = await code(archive.requestFinalization(D.b.id, { version: await version(D.b.id), reason: "D ganda", confirm: "FINAL", requestKey: randomUUID() }, actor));
      secondRunner = await archive.runFinalizationOnce("m7-capacity-d2"); // lease aktif → tidak ada yang diklaim
      await archive.cancelFinalization(D.b.id, dJob1.id, actor);
    },
  });
  const afterCancel = { outcome: dCancel?.outcome, archives: await db().documentArchiveVersion.count({ where: { activityId: D.b.id } }), staging: await db().finalizationStaging.count(), status: (await acts.getActivity(D.b.id)).status };
  await archive.requestFinalization(D.b.id, { version: await version(D.b.id), reason: "D gagal", confirm: "FINAL", requestKey: randomUUID() }, actor);
  const dFail = await archive.runFinalizationOnce("m7-capacity-d", { afterDocument: (n) => { if (n === 2) throw new Error("simulasi render gagal"); } });
  const afterFail = { outcome: dFail?.outcome, archives: await db().documentArchiveVersion.count({ where: { activityId: D.b.id } }), staging: await db().finalizationStaging.count(), status: (await acts.getActivity(D.b.id)).status };
  const dRetry = await measure("D retry (120 × 5, 4 PDF)", D.b.id, () => finalize(D.b.id, "D retry"));
  results.D = { rows: D.rows, signed: D.signed, duplicateRequestWhileRunning: dupWhileRunning, secondRunnerClaim: secondRunner === null ? "null (tidak ada klaim ganda)" : secondRunner, afterCancel, afterFail, retry: dRetry };
  await closeRenderer();

  // Pembersihan sumber daya akhir.
  await new Promise((r) => setTimeout(r, 1500));
  results.cleanup = {
    chromiumProcsAfterClose: (await chromium()).procs,
    stagingRowsTotal: await db().finalizationStaging.count(),
    activeJobs: await db().finalizationJob.count({ where: { status: { in: ["QUEUED", "RUNNING", "VERIFYING"] } } }),
    nodeRssMbEnd: mb(process.memoryUsage().rss),
  };
  const out = process.env.CAPACITY_DIR ? path.resolve(process.env.CAPACITY_DIR) : path.join(process.cwd(), "var", "test-artifacts", "perf", "m7-capacity");
  await mkdir(out, { recursive: true });
  await writeFile(path.join(out, "m7-capacity.json"), JSON.stringify(results, null, 2));
  console.warn(JSON.stringify(results, null, 2));
  await db().$disconnect();
}

main().catch(async (e) => {
  console.error(e);
  // Gagal = tutup renderer & keluar; proses uji yang menggantung (Chromium/DB terbuka) mencemari pengukuran berikutnya.
  try {
    const { closeRenderer } = await import("@/modules/documents/infrastructure/chromium-renderer");
    await closeRenderer();
  } catch {
    /* abaikan */
  }
  process.exit(1);
});
