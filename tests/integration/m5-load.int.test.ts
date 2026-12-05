/**
 * Kinerja lokal M5 (bukan SLA): roster 3.174 × 30 sesi, catatan ribuan, query monitoring per sesi/matriks/center,
 * polling admin serentak dengan submit M4 (tanpa lost update), dan EXPLAIN query utama.
 * Keluaran: var/test-artifacts/perf/m5-load.json. DB uji sintetis.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addUnit, createDraft, createSession, getActivity, setGatePolicy, updateInfo } from "@/modules/activities";
import { submitAttendance } from "@/modules/attendance";
import { createWorkUnit } from "@/modules/master-data";
import { activityMonitoring, missingNames, monitoringCenter } from "@/modules/monitoring";
import { db } from "@/shared/db";
import { administrativeSortKey, nameSortKey } from "@/shared/domain/administrative-sort";
import { actor, publishActivity, signatureDataUrl, wipeAll } from "../support/attendance-fixtures";

const metrics: Record<string, unknown> = { machine: { platform: os.platform(), cpus: os.cpus().length, cpu: os.cpus()[0]?.model, memGb: Math.round(os.totalmem() / 1e9), node: process.version, dbPoolMax: 10 }, method: "Layanan dipanggil in-process terhadap DB uji lokal PostgreSQL 18 (tanpa HTTP)." };
const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]! * 10) / 10;
};
async function timed<T>(fn: () => Promise<T>): Promise<[T, number]> {
  const t = performance.now();
  const r = await fn();
  return [r, performance.now() - t];
}

let activityId = "";
let token = "";
let formId = "";
const sessions: string[] = [];
let entries: string[] = [];

beforeAll(async () => {
  await wipeAll();
  const unit = (await createWorkUnit("Unit Besar Sintetis M5", actor)).id;
  const rows = Array.from({ length: 3_174 }, (_, i) => {
    const name = `Pegawai Beban ${String(i).padStart(4, "0")}`;
    return { id: randomUUID(), kind: "INTERNAL" as const, fullName: name, nip: String(400_000_000_000 + i), positionTitle: "Analis Sintetis", workUnitId: unit, institution: null, rankScheme: "PNS" as const, rankGrade: "III/a", positionLevel: "NON_ESELON" as const, source: "IMPORT" as const, searchText: name.toLowerCase(), nameSortKey: nameSortKey(name), sortKey: "" };
  });
  for (const r of rows) r.sortKey = administrativeSortKey({ id: r.id, name: r.fullName, nip: r.nip, kind: r.kind, positionTitle: r.positionTitle, positionLevel: r.positionLevel, rankGrade: r.rankGrade });
  for (let i = 0; i < rows.length; i += 2000) await db().person.createMany({ data: rows.slice(i, i + 2000) });
  const org = await db().organizerUnit.create({ data: { name: "Penyelenggara Beban M5", nameKey: "penyelenggara beban m5" } });
  const { id } = await createDraft({ createKey: randomUUID(), categoryCode: "PELATIHAN" }, actor);
  activityId = id;
  await updateInfo(id, (await getActivity(id)).version, { name: "Pelatihan Beban M5 (Sintetis)", organizerId: org.id, startDate: "2026-12-07", endDate: "2026-12-16", location: "Ruang" }, null, actor);
  await addUnit(id, "PESERTA", unit, 3_174, actor);
  for (let d = 0; d < 10; d++) for (let k = 0; k < 3; k++) {
    const r = await createSession(id, { input: { date: `2026-12-${String(7 + d).padStart(2, "0")}`, start: `${String(8 + k * 2).padStart(2, "0")}:00`, end: `${String(9 + k * 2).padStart(2, "0")}:30`, title: `Mapel ${d}-${k}` }, confirmWarnings: true }, actor);
    sessions.push(r.id);
  }
  await publishActivity(id);
  const f = await db().attendanceForm.findFirstOrThrow({ where: { activityId: id, formType: "PESERTA" } });
  token = f.token;
  formId = f.id;
  for (const s of sessions.slice(0, 3)) await setGatePolicy(id, s, formId, { mode: "PAKSA_BUKA", reason: "Uji beban" }, actor);
  entries = (await db().rosterEntry.findMany({ where: { activityId: id }, select: { id: true }, orderBy: { sortKey: "asc" } })).map((e) => e.id);
  // 1.500 catatan pada sesi 1 (bertahap, 25 paralel).
  for (let i = 0; i < 1_500; i += 25) await Promise.all(entries.slice(i, i + 25).map((e, j) => submitAttendance({ token, sessionId: sessions[0]!, entryId: e, idempotencyKey: randomUUID(), signature: signatureDataUrl(i + j + 1) })));
}, 600_000);

afterAll(async () => {
  mkdirSync(path.join(process.cwd(), "var", "test-artifacts", "perf"), { recursive: true });
  writeFileSync(path.join(process.cwd(), "var", "test-artifacts", "perf", "m5-load.json"), JSON.stringify(metrics, null, 2));
  await wipeAll();
  await db().$disconnect();
});

describe("kinerja monitoring M5 (lokal)", () => {
  it("per sesi (3.174 roster, filter/cari/paging) p95 < 500 ms; matriks paged p95 < 1 s; center; salin daftar", async () => {
    const per: number[] = [];
    let bytes = 0;
    for (let i = 0; i < 30; i++) {
      const [r, ms] = await timed(() => activityMonitoring(activityId, { formType: "PESERTA", sessionId: sessions[0], filter: (["ALL", "SUDAH", "BELUM"] as const)[i % 3], q: i % 5 === 0 ? "Beban 01" : null, page: 1 + (i % 7), pageSize: 50 }));
      per.push(ms);
      bytes = Math.max(bytes, JSON.stringify(r).length);
      expect(r.list!.counts.ALL).toBe(3_174);
      expect(r.sessions[0]!.metrics).toMatchObject({ R: 3_174, H: 1_500, B: 1_674 });
    }
    const mx: number[] = [];
    let mxBytes = 0;
    for (let i = 0; i < 20; i++) {
      const [r, ms] = await timed(() => activityMonitoring(activityId, { formType: "PESERTA", view: "matrix", page: 1 + i, pageSize: 50, colPage: 1 + (i % 5) }));
      mx.push(ms);
      mxBytes = Math.max(mxBytes, JSON.stringify(r).length);
      expect(r.matrix!.rows).toHaveLength(50);
    }
    const ce: number[] = [];
    for (let i = 0; i < 20; i++) ce.push((await timed(() => monitoringCenter({})))[1]);
    const [miss, missMs] = await timed(() => missingNames(activityId, "PESERTA", sessions[0]!));
    expect(miss.names).toHaveLength(1_674);
    metrics.perSession = { calls: 30, p50Ms: pct(per, 50), p95Ms: pct(per, 95), maxResponseBytes: bytes, roster: 3_174, sessions: 30, records: 1_500 };
    metrics.matrix = { calls: 20, rowsPerPage: 50, colsPerPage: 6, p50Ms: pct(mx, 50), p95Ms: pct(mx, 95), maxResponseBytes: mxBytes };
    metrics.center = { calls: 20, p50Ms: pct(ce, 50), p95Ms: pct(ce, 95) };
    metrics.missingNames = { names: miss.names.length, ms: Math.round(missMs) };
    expect(pct(per, 95)).toBeLessThan(500);
    expect(pct(mx, 95)).toBeLessThan(1_000);
  }, 300_000);

  it("polling admin serentak dengan 300 submit M4: tanpa lost update, H konsisten dengan query independen", async () => {
    const start = 1_500;
    const targets = entries.slice(start, start + 300);
    let polling = true;
    const pollLat: number[] = [];
    const pollers = Array.from({ length: 10 }, async () => {
      while (polling) {
        const [r, ms] = await timed(() => activityMonitoring(activityId, { formType: "PESERTA", sessionId: sessions[0] }));
        pollLat.push(ms);
        const s = r.sessions[0]!.metrics;
        expect(s.H + (s.B ?? 0)).toBe(s.R);
      }
    });
    const t0 = performance.now();
    const results = await Promise.allSettled(targets.map((e, i) => submitAttendance({ token, sessionId: sessions[0]!, entryId: e, idempotencyKey: randomUUID(), signature: signatureDataUrl(5_000 + i) })));
    const wall = performance.now() - t0;
    polling = false;
    await Promise.all(pollers);
    const ok = results.filter((r) => r.status === "fulfilled").length;
    const independent = await db().attendanceRecord.count({ where: { sessionId: sessions[0], status: "ACTIVE" } });
    const final = await activityMonitoring(activityId, { formType: "PESERTA", sessionId: sessions[0] });
    expect(ok).toBe(300);
    expect(independent).toBe(1_800);
    expect(final.sessions[0]!.metrics.H).toBe(1_800);
    expect(final.sessions[0]!.metrics.T).toBe(independent);
    const conns = await db().$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database()`;
    metrics.concurrent = { submits: 300, ok, submitWallMs: Math.round(wall), submitThroughputPerSec: Math.round((300 / wall) * 1000), pollers: 10, pollCalls: pollLat.length, pollP50Ms: pct(pollLat, 50), pollP95Ms: pct(pollLat, 95), finalH: final.sessions[0]!.metrics.H, independent, dbConnections: Number(conns[0]!.n), rssMb: Math.round(process.memoryUsage().rss / 1e6) };
  }, 300_000);

  it("EXPLAIN: agregasi catatan & daftar per sesi memakai indeks", async () => {
    const plan1 = await db().$queryRawUnsafe<Array<{ "QUERY PLAN": string }>>(
      `EXPLAIN ANALYZE SELECT r.session_id, count(*) FROM attendance_record r WHERE r.status = 'ACTIVE' AND r.form_id = $1::uuid GROUP BY r.session_id`,
      formId,
    );
    const plan2 = await db().$queryRawUnsafe<Array<{ "QUERY PLAN": string }>>(
      `EXPLAIN ANALYZE SELECT e.id FROM roster_entry e LEFT JOIN LATERAL (SELECT r.recorded_at FROM attendance_record r WHERE r.form_id = $1::uuid AND r.session_id = $2::uuid AND r.roster_entry_id = e.id AND r.status = 'ACTIVE' LIMIT 1) rec ON true WHERE e.form_id = $1::uuid AND e.status = 'ACTIVE' AND e.origin <> 'LAINNYA' ORDER BY e.sort_key COLLATE "C", e.id LIMIT 50`,
      formId,
      sessions[0],
    );
    const t1 = plan1.map((p) => p["QUERY PLAN"]).join("\n");
    const t2 = plan2.map((p) => p["QUERY PLAN"]).join("\n");
    metrics.explain = { recordAggregate: t1, perSessionPage: t2 };
    expect(t2).toMatch(/Index/);
  });
});
