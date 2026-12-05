/**
 * M6.1 (RSK-71) — Beban campuran via HTTP nyata selama render + merge PDF besar (DB TERISOLASI absen_m61load_test).
 *   npx tsx scripts/m61-mixed-load.ts
 * Langkah: reset DB uji → data sintetis 3.174 peserta × 10 sesi (±80% bertanda tangan) + Check-in terbuka →
 * akun admin SINTETIS acak → `next start` (build produksi) → login → baseline probe → unduh PDF Peserta landscape
 * sambil: 300 submit publik Check-in (konkurensi 20), 10 pemantau monitoring (1 s), probe ringan tiap 200 ms.
 * Closeout: fase A tanpa PDF (pembanding), fase B saat PDF (beban dimulai setelah worker merge terbukti aktif — probe UJI
 * `scripts/lib/m61-server-probe.mjs`), fase C idempotensi/keamanan; pemeriksaan integritas DB & sesi polling.
 * Keluaran: var/test-artifacts/perf/m61-mixed-load.json (latensi p50/p95/p99/max per kelas; tanpa data pribadi).
 */
import { execFile, spawn } from "node:child_process";
import { readFileSync, existsSync, unlinkSync } from "node:fs";
import os from "node:os";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import "dotenv/config";

const ROOT = process.cwd();
const base = process.env.TEST_DATABASE_URL ?? "";
const url = base.replace(/\/absen_test(\?|$)/, "/absen_m61load_test$1");
if (!/\/absen_m61load_test(\?|$)/.test(url) || !/@(127\.0\.0\.1|localhost)[:/]/.test(url)) throw new Error("Menolak: DB beban harus lokal absen_m61load_test.");
process.env.DATABASE_URL = url;
process.env.TEST_DATABASE_URL = url;
const PORT = Number(process.env.M61_LOAD_PORT ?? 3190);
const ORIGIN = `http://localhost:${PORT}`;

const pct = (a: number[], p: number) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]! : null;
};
const stats = (a: number[]) => ({ n: a.length, p50: pct(a, 50), p95: pct(a, 95), p99: pct(a, 99), max: a.length ? Math.max(...a) : null });

async function main() {
  const { resetTestDatabase } = await import("./reset-test-db");
  const { encodePng } = await import("@/shared/image/png");
  const acts = await import("@/modules/activities");
  const { integrityHash } = await import("@/modules/attendance");
  const { setAdminCredentials, csrfTokenFor } = await import("@/modules/auth");
  const { db } = await import("@/shared/db");
  const fx = await import("../tests/support/attendance-fixtures");

  await resetTestDatabase();
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  const shift = (iso: string, d: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + d * 86_400_000).toISOString().slice(0, 10);
  const sessions = Array.from({ length: 10 }, (_, i) => ({ key: `s${i}`, date: shift(today, Math.floor(i / 5)), start: `${String(7 + (i % 5) * 2).padStart(2, "0")}:00`, end: `${String(8 + (i % 5) * 2).padStart(2, "0")}:45`, title: `Mata Pelatihan Sintetis ${i + 1}` }));
  const built = await fx.buildTraining({ name: "Pelatihan Uji Beban Campuran (Sintetis)", start: today, end: shift(today, 1), participants: [{ key: "p0", name: "Peserta Beban 0000", nip: null }], teachers: [], sessions });
  const PEOPLE = 3174;
  for (let i = 1; i < PEOPLE; i += 50) {
    await Promise.all(Array.from({ length: Math.min(50, PEOPLE - i) }, (_, j) => acts.addManual(built.id, "PESERTA", { kind: "EXTERNAL", name: `Peserta Beban ${String(i + j + 1).padStart(4, "0")}`, nip: null, positionTitle: "Analis Sintetis", institution: `Instansi Fiktif ${1 + ((i + j) % 9)}`, rank: null, confirmPossibleDuplicate: true }, fx.actor).catch(() => null)));
  }
  const form = await db().attendanceForm.findFirstOrThrow({ where: { activityId: built.id, formType: "PESERTA" } });
  const entries = await db().rosterEntry.findMany({ where: { formId: form.id, status: "ACTIVE" }, select: { id: true, snapName: true, snapNip: true, snapPositionTitle: true, snapUnitName: true }, orderBy: { sortKey: "asc" } });
  const ses = await db().session.findMany({ where: { activityId: built.id, auxFormId: null }, orderBy: { startsAt: "asc" } });
  const png = (seed: number) => {
    const w = 600, h = 200, px = new Uint8Array(w * h * 4);
    for (let x = 30; x < w - 30; x++) {
      const y = Math.round(h / 2 + Math.sin((x + seed * 7) / (22 + (seed % 9))) * (h / 4));
      for (let dy = -2; dy <= 2; dy++) { const k = ((y + dy) * w + x) * 4; px[k] = px[k + 1] = px[k + 2] = 0; px[k + 3] = 255; }
    }
    return encodePng(w, h, px, 6);
  };
  let made = 0;
  for (const s of ses) {
    const sig: Array<Record<string, unknown>> = [];
    const rec: Array<Record<string, unknown>> = [];
    for (const [i, e] of entries.entries()) {
      if ((i * 37 + Number(s.startTime.slice(0, 2))) % 100 >= 80) continue;
      const buf = png((made % 3000) + 1);
      const sha = createHash("sha256").update(buf).digest("hex");
      const sigId = randomUUID(), recId = randomUUID(), recordedAt = new Date();
      const d = (x: Date) => x.toISOString().slice(0, 10);
      sig.push({ id: sigId, png: buf, width: 600, height: 200, byteSize: buf.length, sha256: sha, inkPixels: 3000 });
      rec.push({ id: recId, activityId: built.id, formId: form.id, formType: "PESERTA", sessionId: s.id, rosterEntryId: e.id, assignmentId: null, signatureId: sigId, recordedAt, idempotencyKey: randomUUID(), payloadSha256: createHash("sha256").update(recId).digest("hex"), snapName: e.snapName, snapNip: e.snapNip, snapPositionTitle: e.snapPositionTitle, snapUnitName: e.snapUnitName, sessionDate: s.localDate, sessionEndDate: s.endLocalDate, sessionStart: s.startTime, sessionEnd: s.endTime, sessionTitle: s.title, integritySha256: integrityHash({ id: recId, activityId: built.id, formId: form.id, formType: "PESERTA", sessionId: s.id, rosterEntryId: e.id, assignmentId: null, recordedAt, snapName: e.snapName, snapNip: e.snapNip, snapPositionTitle: e.snapPositionTitle, snapUnitName: e.snapUnitName, sessionDate: d(s.localDate), sessionEndDate: d(s.endLocalDate), sessionStart: s.startTime, sessionEnd: s.endTime, sessionTitle: s.title, viaOther: false, signatureSha256: sha }) });
      made++;
    }
    for (let i = 0; i < sig.length; i += 500) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await db().attendanceSignature.createMany({ data: sig.slice(i, i + 500) as any });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await db().attendanceRecord.createMany({ data: rec.slice(i, i + 500) as any });
    }
  }
  await acts.enableAuxForm(built.id, "CHECKIN", fx.actor);
  await acts.setCheckinLocation(built.id, "Wisma Uji Beban Sintetis", fx.actor);
  const w = await acts.setAuxWindow(built.id, "CHECKIN", { startDate: shift(today, -1), startTime: "00:00", endDate: shift(today, 1), endTime: "23:59", reason: "Uji beban sintetis" }, fx.actor);
  const chk = await db().attendanceForm.findFirstOrThrow({ where: { activityId: built.id, formType: "CHECKIN" }, select: { token: true } });
  const user = `beban${randomBytes(4).toString("hex")}`;
  const pass = randomBytes(18).toString("base64url");
  await setAdminCredentials(user, pass);
  const sigs = Array.from({ length: 300 }, (_, i) => fx.signatureDataUrl(5000 + i));
  // Sesi pembelajaran s0 & s1 dibuka paksa: s1 = beban dasar TANPA PDF; s0 = pengisian Peserta SAAT PDF (uji snapshot).
  const pesertaForm = form.id;
  for (const k of [0, 1]) await acts.setGatePolicy(built.id, ses[k]!.id, pesertaForm, { mode: "PAKSA_BUKA", reason: "Uji beban sintetis" }, fx.actor);
  const signedIn = async (sid: string) => new Set((await db().attendanceRecord.findMany({ where: { sessionId: sid, status: "ACTIVE" }, select: { rosterEntryId: true } })).map((r) => r.rosterEntryId));
  const s1Signed = await signedIn(ses[1]!.id);
  const s0Signed = await signedIn(ses[0]!.id);
  const baseEntries = entries.filter((e) => !s1Signed.has(e.id)).slice(0, 300);
  const s0Entries = entries.filter((e) => !s0Signed.has(e.id)).slice(0, 60);
  const baseSigs = Array.from({ length: 300 }, (_, i) => fx.signatureDataUrl(7000 + i));
  const s0Sigs = Array.from({ length: 60 }, (_, i) => fx.signatureDataUrl(8000 + i));
  const pesertaToken = (await db().attendanceForm.findUniqueOrThrow({ where: { id: pesertaForm }, select: { token: true } })).token;
  await db().$disconnect();
  console.warn(`data: ${entries.length} peserta × ${ses.length} sesi, ${made} catatan; server :${PORT}`);

  // Server produksi (build terbaru) terhadap DB beban + probe UJI (event loop, memori, masa hidup worker merge).
  const probeFile = path.join(ROOT, "var", "test-artifacts", "perf", "m61-mixed-load-probe.jsonl");
  await mkdir(path.dirname(probeFile), { recursive: true });
  if (existsSync(probeFile)) unlinkSync(probeFile);
  const server = spawn(process.execPath, [path.join(ROOT, "node_modules", "next", "dist", "bin", "next"), "start", "-p", String(PORT)], {
    cwd: ROOT,
    env: { ...process.env, DATABASE_URL: url, APP_BASE_URL: ORIGIN, NODE_ENV: "production", NODE_OPTIONS: "--import ./scripts/lib/m61-server-probe.mjs", M61_PROBE_FILE: probeFile },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let serverErr = "";
  const logs: Array<Record<string, unknown>> = [];
  // M8 Final Gate: logger M8 menulis level info/warn ke STDERR (console.warn) — baca KEDUA aliran agar baris
  // `document.rendered` (jumlah TTD di PDF) tertangkap untuk pemeriksaan konsistensi snapshot.
  const tails = new Map<string, string>();
  const collector = (stream: string) => (d: Buffer) => {
    const parts = ((tails.get(stream) ?? "") + d.toString()).split(/\r?\n/);
    tails.set(stream, parts.pop() ?? ""); // baris terakhir mungkin belum lengkap
    for (const line of parts) {
      if (!line.startsWith("{")) continue;
      try {
        const j = JSON.parse(line) as Record<string, unknown>;
        if (typeof j.msg === "string" && j.msg.startsWith("document.")) logs.push(j);
      } catch {
        /* bukan JSON */
      }
    }
  };
  const collectErr = collector("stderr");
  server.stderr.on("data", (d: Buffer) => {
    serverErr = (serverErr + d.toString()).slice(-2000);
    collectErr(d);
  });
  server.stdout.on("data", collector("stdout"));
  const probe = () => (existsSync(probeFile) ? readFileSync(probeFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { t: number; k: string; [x: string]: unknown }) : []);
  // Penjaga sumber daya (pengaturan uji sementara): RAM bebas < 800 MB 3× berturut-turut → hentikan server, ABORTED.
  let guard: string | null = null;
  let low = 0;
  let minFree = Infinity;
  // + commit bebas < GUARD_COMMIT_MB (default 400; dicek tiap 3 s via CIM) — pengaturan uji, bukan batas produk.
  let commitFree = -1;
  let minCommit = Infinity;
  const commitGuard = Number(process.env.GUARD_COMMIT_MB ?? 400);
  let tick = 0;
  const guardTimer = setInterval(() => {
    if (tick++ % 3 === 0)
      execFile("powershell", ["-NoProfile", "-Command", "[math]::Round((Get-CimInstance Win32_OperatingSystem).FreeVirtualMemory/1KB)"], { windowsHide: true, timeout: 8000 }, (_e, out) => {
        const v = Number(String(out ?? "").trim());
        if (Number.isFinite(v) && v > 0) {
          commitFree = v;
          minCommit = Math.min(minCommit, v);
        }
      });
    const free = Math.round(os.freemem() / 1048576);
    minFree = Math.min(minFree, free);
    low = free < 800 || (commitFree > 0 && commitFree < commitGuard) ? low + 1 : 0;
    if (low >= 3 && !guard) {
      guard = `RAM bebas ${free} MB / commit bebas ${commitFree} MB di bawah ambang uji (800/${commitGuard} MB)`;
      server.kill();
    }
  }, 1000);
  const wall = (t: number) => new Date(t).toISOString();
  try {
    for (let i = 0; ; i++) {
      try {
        if ((await fetch(`${ORIGIN}/masuk`)).ok) break;
      } catch {
        /* belum siap */
      }
      if (i > 120) throw new Error(`Server tidak siap. ${serverErr}`);
      await new Promise((r) => setTimeout(r, 500));
    }
    const doLogin = async () => {
      const login = await fetch(`${ORIGIN}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", Origin: ORIGIN }, body: JSON.stringify({ username: user, password: pass }) });
      const cookie = /ad_sess=([^;]+)/.exec(login.headers.get("set-cookie") ?? "")?.[1];
      if (!login.ok || !cookie) throw new Error(`Login gagal (${login.status}).`);
      return cookie;
    };
    const cookieA = await doLogin(); // unduh PDF + probe ringan (interaktif)
    const cookieB = await doLogin(); // 10 pemantau monitoring (polling latar belakang)
    const hA = { Cookie: `ad_sess=${cookieA}`, Origin: ORIGIN };
    const hB = { Cookie: `ad_sess=${cookieB}`, Origin: ORIGIN, "X-Absen-Background": "1" };
    type Hit = { ms: number; status: number; start: number; end: number };
    const timed = async (fn: () => Promise<Response>): Promise<Hit> => {
      const start = Date.now();
      const t = performance.now();
      try {
        const r = await fn();
        await r.arrayBuffer();
        return { ms: Math.round(performance.now() - t), status: r.status, start, end: Date.now() };
      } catch {
        return { ms: Math.round(performance.now() - t), status: 0, start, end: Date.now() };
      }
    };
    const monUrl = `${ORIGIN}/api/admin/activities/${built.id}/monitoring?form=PESERTA`;
    const probeUrl = `${ORIGIN}/api/admin/activities/${built.id}/pendukung`;
    const submit = (token: string, sessionId: string, entryId: string, signature: string, key: string = randomUUID(), headers: Record<string, string> = { Origin: ORIGIN, "Sec-Fetch-Site": "same-origin" }) =>
      timed(() => fetch(`${ORIGIN}/api/public/attendance`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ action: "submit", token, sessionId, entryId, idempotencyKey: key, signature }) }));
    for (let i = 0; i < 5; i++) await timed(() => fetch(probeUrl, { headers: hA }));
    const { db: dbx } = await import("@/shared/db");
    const sessB0 = await dbx().adminSession.findMany({ select: { id: true, lastSeenAt: true, idleExpiresAt: true }, orderBy: { createdAt: "asc" } });

    // Fase A — beban dasar TANPA PDF: 300 pengisian publik (Peserta s1, konkurensi 20) + 10 pemantau + probe.
    const runLoad = async (jobs: Array<() => Promise<Hit>>, until: () => boolean) => {
      const res = { submits: [] as Hit[], monitors: [] as Hit[], probes: [] as Hit[] };
      let stop = false;
      const probeP = (async () => {
        while (!stop && !until()) {
          res.probes.push(await timed(() => fetch(probeUrl, { headers: hA })));
          await new Promise((r) => setTimeout(r, 200));
        }
      })();
      const monP = Promise.all(Array.from({ length: 10 }, async () => {
        while (!stop && !until()) {
          res.monitors.push(await timed(() => fetch(monUrl, { headers: hB })));
          await new Promise((r) => setTimeout(r, 1000));
        }
      }));
      let next = 0;
      await Promise.all(Array.from({ length: 20 }, async () => {
        while (next < jobs.length) {
          const j = jobs[next++]!;
          res.submits.push(await j());
        }
      }));
      return { res, finish: async () => { stop = true; await Promise.all([probeP, monP]); } };
    };
    const aStart = Date.now();
    const a = await runLoad(baseEntries.map((e, i) => () => submit(pesertaToken, ses[1]!.id, e.id, baseSigs[i]!)), () => false);
    await new Promise((r) => setTimeout(r, 2000));
    await a.finish();
    const aEnd = Date.now();

    // Fase B — PDF Peserta landscape 3.174 × 10; beban dimulai SETELAH worker merge terbukti aktif.
    const beforePeserta = await dbx().attendanceRecord.count({ where: { activityId: built.id, formType: "PESERTA", status: "ACTIVE" } });
    let pdfDone = false;
    const bStart = Date.now();
    // M8 Final Gate: simpan byte PDF fase B (berkas uji sintetis) agar konsistensi snapshot dapat dibuktikan dari isi PDF
    // (logger produk sengaja tidak mencatat jumlah TTD — allowlist privasi). Diverifikasi `scripts/m8fg-pdf-signatures.mjs`.
    const pdfFile = path.join(ROOT, "var", "test-artifacts", "perf", "m8fg-mixed-peserta-landscape.pdf");
    const pdfP: Promise<Hit> = (async () => {
      const start = Date.now();
      const t = performance.now();
      try {
        const r = await fetch(`${ORIGIN}/api/admin/activities/${built.id}/documents`, { method: "POST", headers: { ...hA, "Content-Type": "application/json", "x-csrf-token": csrfTokenFor(decodeURIComponent(cookieA)) }, body: JSON.stringify({ kind: "PESERTA", orientation: "landscape" }) });
        const buf = Buffer.from(await r.arrayBuffer());
        if (r.status === 200) await writeFile(pdfFile, buf);
        return { ms: Math.round(performance.now() - t), status: r.status, start, end: Date.now() };
      } catch {
        return { ms: Math.round(performance.now() - t), status: 0, start, end: Date.now() };
      }
    })().finally(() => (pdfDone = true));
    for (let i = 0; i < 1200 && !probe().some((x) => x.k === "worker.start" && x.t >= bStart) && !pdfDone; i++) await new Promise((r) => setTimeout(r, 250));
    const workerSeenAt = probe().find((x) => x.k === "worker.start" && x.t >= bStart)?.t ?? null;
    const keys: string[] = baseEntries.map(() => randomUUID());
    const chkEntries = entries.slice(0, 300);
    const jobsB: Array<() => Promise<Hit>> = [
      ...chkEntries.map((e, i) => () => submit(chk.token, w.sessionId, e.id, sigs[i]!, keys[i]!)),
      ...s0Entries.map((e, i) => () => submit(pesertaToken, ses[0]!.id, e.id, s0Sigs[i]!)),
    ];
    const b = await runLoad(jobsB, () => pdfDone);
    const subEndAll = Date.now();
    const pdf = await pdfP;
    await b.finish();
    const bEnd = Date.now();
    const pr = probe();
    const wStart = pr.find((x) => x.k === "worker.start" && x.t >= bStart);
    const wExit = pr.find((x) => x.k === "worker.exit" && x.t >= bStart);
    const mergeWin = wStart && wExit ? { start: wStart.t, end: wExit.t } : null;
    const inMerge = (h: Hit) => !!mergeWin && h.start < mergeWin.end && h.end > mergeWin.start;
    const docLog = logs.filter((l) => l.msg === "document.rendered").at(-1) ?? null;

    // Fase C — idempotensi/ganda & keamanan publik setelah beban.
    const replay = await Promise.all(chkEntries.slice(0, 20).map((e, i) => submit(chk.token, w.sessionId, e.id, sigs[i]!, keys[i]!)));
    const dupNew = await Promise.all(chkEntries.slice(20, 30).map((e, i) => submit(chk.token, w.sessionId, e.id, sigs[20 + i]!)));
    const sec = {
      noOrigin: (await submit(chk.token, w.sessionId, entries[2000]!.id, sigs[0]!, randomUUID(), {})).status,
      crossOrigin: (await submit(chk.token, w.sessionId, entries[2000]!.id, sigs[0]!, randomUUID(), { Origin: "http://contoh-asing.invalid", "Sec-Fetch-Site": "cross-site" })).status,
      oversized: (await timed(() => fetch(`${ORIGIN}/api/public/attendance`, { method: "POST", headers: { "Content-Type": "application/json", Origin: ORIGIN, "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ action: "submit", token: chk.token, pad: "x".repeat(1_700_000) }) }))).status,
      unknownToken: (await timed(() => fetch(`${ORIGIN}/api/public/attendance`, { method: "POST", headers: { "Content-Type": "application/json", Origin: ORIGIN, "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ action: "state", token: "x".repeat(43) }) }))).status,
      adminWithoutSession: (await timed(() => fetch(monUrl))).status,
    };

    // Pemeriksaan integritas DB.
    const { verifyIntegrity } = await import("@/modules/attendance");
    const chkRecs = await dbx().attendanceRecord.findMany({ where: { activityId: built.id, formType: "CHECKIN" }, select: { idempotencyKey: true, rosterEntryId: true, sessionId: true, status: true, snapName: true } });
    const expectByKey = new Map(chkEntries.map((e, i) => [keys[i]!, e]));
    const mixed = chkRecs.filter((r) => {
      const e = expectByKey.get(r.idempotencyKey);
      return !e || e.id !== r.rosterEntryId || r.sessionId !== w.sessionId || r.snapName !== e.snapName;
    }).length;
    const dupGroups = await dbx().$queryRaw<Array<{ n: bigint }>>`SELECT count(*)::bigint AS n FROM (SELECT 1 FROM attendance_record WHERE activity_id = ${built.id}::uuid AND status = 'ACTIVE' GROUP BY form_id, session_id, roster_entry_id HAVING count(*) > 1) d`;
    const orphanSig = await dbx().$queryRaw<Array<{ n: bigint }>>`SELECT count(*)::bigint AS n FROM attendance_signature s WHERE NOT EXISTS (SELECT 1 FROM attendance_record r WHERE r.signature_id = s.id)`;
    const integ = await verifyIntegrity(built.id);
    const s0Stored = await dbx().attendanceRecord.count({ where: { sessionId: ses[0]!.id, rosterEntryId: { in: s0Entries.map((e) => e.id) }, status: "ACTIVE" } });
    const baseStored = await dbx().attendanceRecord.count({ where: { sessionId: ses[1]!.id, rosterEntryId: { in: baseEntries.map((e) => e.id) }, status: "ACTIVE" } });
    const buckets = await dbx().rateLimitBucket.count();
    const sessB1 = await dbx().adminSession.findMany({ select: { id: true, lastSeenAt: true, idleExpiresAt: true }, orderBy: { createdAt: "asc" } });
    const sB0 = sessB0.at(-1)!;
    const sB1 = sessB1.find((x) => x.id === sB0.id)!;

    const elIn = (from: number, to: number) => {
      const xs = pr.filter((x) => x.k === "el" && x.t >= from && x.t <= to + 1000) as unknown as Array<{ p50: number; p95: number; p99: number; max: number; rss: number }>;
      return { seconds: xs.length, p50Median: pct(xs.map((x) => x.p50), 50), p95Max: xs.length ? Math.round(Math.max(...xs.map((x) => x.p95))) : null, p99Max: xs.length ? Math.round(Math.max(...xs.map((x) => x.p99))) : null, max: xs.length ? Math.round(Math.max(...xs.map((x) => x.max))) : null, peakRssMb: xs.length ? Math.round(Math.max(...xs.map((x) => x.rss)) / 1048576) : null };
    };
    const statusCount = (hs: Hit[]) => hs.reduce<Record<string, number>>((m, h) => ((m[h.status] = (m[h.status] ?? 0) + 1), m), {});
    const cls = (hs: Hit[]) => ({ ...stats(hs.map((h) => h.ms)), statuses: statusCount(hs), failed: hs.filter((h) => h.status < 200 || h.status >= 300).length });
    const subB = b.res.submits;
    const out = {
      generatedAt: new Date().toISOString(),
      result: guard ? "ABORTED_RESOURCE_GUARD" : "COMPLETED",
      guard: guard ?? "tidak terpicu",
      minFreeRamMb: minFree,
      minCommitFreeMb: minCommit,
      dataset: { people: entries.length, sessions: ses.length, records: made },
      phaseA_noPdf: {
        window: { from: wall(aStart), to: wall(aEnd), ms: aEnd - aStart },
        publicSubmits: { ...cls(a.res.submits), throughputPerS: +(a.res.submits.length / ((Math.max(...a.res.submits.map((h) => h.end)) - aStart) / 1000)).toFixed(1), stored: baseStored },
        monitoring: cls(a.res.monitors),
        probe: cls(a.res.probes),
        serverEventLoopMs: elIn(aStart, aEnd),
      },
      phaseB_withPdf: {
        pdf: { status: pdf.status, totalMs: pdf.ms, serverLog: docLog ? { rows: docLog.rows, signatures: docLog.signatures, pages: docLog.pages, bytes: docLog.bytes, chunks: docLog.chunks, snapshotMs: docLog.snapshotMs, renderMs: docLog.renderMs, mergeMs: docLog.mergeMs } : null },
        mergeWorker: mergeWin ? { start: wall(mergeWin.start), end: wall(mergeWin.end), ms: mergeWin.end - mergeWin.start, workerSeenBeforeLoadStart: workerSeenAt !== null } : null,
        loadStartedAfterWorker: workerSeenAt ? wall(workerSeenAt) : null,
        publicSubmits: { ...cls(subB), throughputPerS: +(subB.length / ((subEndAll - (workerSeenAt ?? bStart)) / 1000)).toFixed(1), duringMerge: subB.filter(inMerge).length, checkinStored: chkRecs.filter((r) => r.status === "ACTIVE").length, pesertaS0Stored: s0Stored },
        monitoring: { ...cls(b.res.monitors), duringMerge: b.res.monitors.filter(inMerge).length },
        probe: { ...cls(b.res.probes), duringMerge: b.res.probes.filter(inMerge).length },
        serverEventLoopMs: { wholePdf: elIn(bStart, bEnd), mergeWindow: mergeWin ? elIn(mergeWin.start, mergeWin.end) : null },
        snapshotConsistency: { pesertaActiveBeforePdf: beforePeserta, pdfSignatures: docLog?.signatures ?? null, pesertaSubmittedDuringPdf: s0Stored, consistent: docLog?.signatures === beforePeserta },
      },
      phaseC: {
        idempotentReplays: statusCount(replay),
        duplicateNewKey: statusCount(dupNew),
        security: sec,
        rateLimitBuckets: buckets,
      },
      integrity: {
        checkinActive: chkRecs.filter((r) => r.status === "ACTIVE").length,
        checkinExpected: 300,
        mixedUpRecords: mixed,
        duplicateActiveGroups: Number(dupGroups[0]!.n),
        orphanSignatures: Number(orphanSig[0]!.n),
        integrityMismatched: integ.mismatched.length,
      },
      backgroundPollingSession: { lastSeenUnchanged: sB0.lastSeenAt.getTime() === sB1.lastSeenAt.getTime(), idleExpiryUnchanged: sB0.idleExpiresAt.getTime() === sB1.idleExpiresAt.getTime() },
      reference: { m6CloseoutEventLoopMaxMs: 2096, note: "M6 Closeout (merge di thread utama) diukur dalam proses skrip, bukan via HTTP; build pra-worker tidak direproduksi ulang." },
      note: "Klien & server satu mesin (Windows, data sintetis). Event loop = probe UJI di proses server (resolusi 10 ms, jendela 1 s).",
    };
    await writeFile(path.join(ROOT, "var", "test-artifacts", "perf", "m61-mixed-load.json"), JSON.stringify(out, null, 2));
    console.warn(JSON.stringify(out));
    await dbx().$disconnect();
  } finally {
    clearInterval(guardTimer);
    server.kill();
    if (guard) {
      await writeFile(path.join(ROOT, "var", "test-artifacts", "perf", "m61-mixed-load.json"), JSON.stringify({ generatedAt: new Date().toISOString(), result: "ABORTED_RESOURCE_GUARD", guard, minFreeRamMb: minFree, minCommitFreeMb: minCommit, probeTail: probe().slice(-20) }, null, 2));
      console.error(`ABORTED: ${guard}`);
    }
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
