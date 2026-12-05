/**
 * Benchmark lokal & konkurensi M3 (data SINTETIS, DB uji). Bukan SLA — angka lokal untuk dokumentasi
 * (docs/milestones/M3/10). Keluaran: var/test-artifacts/perf/m3-benchmark.json.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addFromMaster, addUnit, createDraft, getActivity, listActivities, listRoster, listSessions, previewUnitAdd, setNonTrainingSchedule, updateInfo } from "@/modules/activities";
import { createOrganizer, createWorkUnit } from "@/modules/master-data";
import { db } from "@/shared/db";
import { administrativeSortKey, nameSortKey } from "@/shared/domain/administrative-sort";
import { resetActivities } from "./activities-support";

const actor = { sessionId: null, requestId: "perf-m3" };
const metrics: Record<string, unknown> = { machine: { platform: os.platform(), cpus: os.cpus().length, cpu: os.cpus()[0]?.model, memGb: Math.round(os.totalmem() / 1e9), node: process.version } };

function pct(xs: number[], p: number) {
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]! * 10) / 10;
}
async function time<T>(fn: () => Promise<T>): Promise<[T, number]> {
  const t = performance.now();
  const r = await fn();
  return [r, performance.now() - t];
}

async function wipe() {
  await resetActivities();
  await db().importRow.deleteMany({});
  await db().importBatch.deleteMany({});
  await db().person.deleteMany({});
  await db().workUnit.deleteMany({});
  await db().organizerUnit.deleteMany({});
}

let unitBig: string;
let orgId: string;

beforeAll(async () => {
  await wipe();
  await createOrganizer({ name: "Penyelenggara Benchmark Sintetis" }, actor);
  orgId = (await db().organizerUnit.findFirstOrThrow()).id;
  unitBig = (await createWorkUnit("Unit Besar Sintetis", actor)).id;
  const unitOther = (await createWorkUnit("Unit Lain Sintetis", actor)).id;
  // 10.000 orang: 3.174 di satu unit (setara ukuran berkas sumber), sisanya unit lain + eksternal.
  const rows = Array.from({ length: 10_000 }, (_, i) => {
    const kind = i < 9_000 ? "INTERNAL" : "EXTERNAL";
    const name = `Pegawai Sintetis ${String(i).padStart(5, "0")}`;
    const rank = i % 3 === 0 ? "III/a" : i % 3 === 1 ? "IX" : null;
    return {
      id: randomUUID(),
      kind: kind as "INTERNAL" | "EXTERNAL",
      fullName: name,
      nip: String(100_000_000_000 + i),
      positionTitle: "Analis Sintetis",
      workUnitId: kind === "INTERNAL" ? (i < 3_174 ? unitBig : unitOther) : null,
      institution: kind === "EXTERNAL" ? "Lembaga Sintetis" : null,
      rankScheme: rank ? (rank.includes("/") ? ("PNS" as const) : ("PPPK" as const)) : null,
      rankGrade: rank,
      positionLevel: "NON_ESELON" as const,
      source: "IMPORT" as const,
      searchText: name.toLowerCase(),
      nameSortKey: nameSortKey(name),
      sortKey: "",
    };
  });
  for (const r of rows) r.sortKey = administrativeSortKey({ id: r.id, name: r.fullName, nip: r.nip, kind: r.kind, positionTitle: r.positionTitle, positionLevel: r.positionLevel, rankGrade: r.rankGrade });
  for (let i = 0; i < rows.length; i += 2000) await db().person.createMany({ data: rows.slice(i, i + 2000) });
}, 300_000);

afterAll(async () => {
  mkdirSync(path.join(process.cwd(), "var", "test-artifacts", "perf"), { recursive: true });
  writeFileSync(path.join(process.cwd(), "var", "test-artifacts", "perf", "m3-benchmark.json"), JSON.stringify(metrics, null, 2));
  await wipe();
  await db().$disconnect();
});

describe("benchmark lokal M3", () => {
  it("tambah per unit 3.174 pegawai aktif (transaksi tunggal) + daftar roster berpaginasi p50/p95", { timeout: 300_000 }, async () => {
    const { id } = await createDraft({ createKey: randomUUID(), categoryCode: "PELATIHAN" }, actor);
    await updateInfo(id, (await getActivity(id)).version, { name: "Benchmark", organizerId: orgId, startDate: "2026-12-07", endDate: "2026-12-08" }, null, actor);
    const [pv, tPreview] = await time(() => previewUnitAdd(id, "PESERTA", unitBig));
    expect(pv.netNew).toBe(3_174);
    const [r, tAdd] = await time(() => addUnit(id, "PESERTA", unitBig, 3_174, actor));
    expect(r.added).toBe(3_174);
    const lat: number[] = [];
    for (let i = 0; i < 30; i++) {
      const [res, t] = await time(() => listRoster(id, { formType: "PESERTA", page: 1 + (i % 50), sort: i % 2 ? "name" : "admin", ...(i % 5 === 0 ? { q: "0317" } : {}) }));
      expect(res.items.length).toBeGreaterThan(0);
      lat.push(t);
    }
    const all = await listRoster(id, { formType: "PESERTA", pageSize: 100 });
    expect(all.total).toBe(3_174);
    metrics.massAdd = { roster: 3_174, previewMs: Math.round(tPreview), addUnitMs: Math.round(tAdd) };
    metrics.rosterList = { calls: lat.length, pageSize: 25, p50Ms: pct(lat, 50), p95Ms: pct(lat, 95), maxMs: Math.round(Math.max(...lat)) };
  });

  it("nonpelatihan HARIAN 60 hari: pembentukan & daftar sesi + status gerbang", { timeout: 120_000 }, async () => {
    const { id } = await createDraft({ createKey: randomUUID(), categoryCode: "PRODUKSI_KONTEN" }, actor);
    await updateInfo(id, (await getActivity(id)).version, { name: "Pendampingan Panjang", organizerId: orgId, startDate: "2027-01-01", endDate: "2027-03-01" }, null, actor);
    const [res, tGen] = await time(async () => setNonTrainingSchedule(id, (await getActivity(id)).version, { mode: "HARIAN", start: "08:00", end: "16:00" }, actor));
    expect(res.sessions).toBe(60);
    const lat: number[] = [];
    for (let i = 0; i < 10; i++) lat.push((await time(() => listSessions(id)))[1]);
    metrics.harian60 = { generateMs: Math.round(tGen), listSessionsP50Ms: pct(lat, 50), listSessionsP95Ms: pct(lat, 95) };
  });

  it("konkurensi: 10 penambahan paralel orang yang sama → tanpa duplikasi; daftar kegiatan p50/p95", { timeout: 120_000 }, async () => {
    const { id } = await createDraft({ createKey: randomUUID(), categoryCode: "RAPAT_KOORDINASI" }, actor);
    const people = (await db().person.findMany({ where: { kind: "INTERNAL", workUnitId: { not: unitBig } }, take: 50, select: { id: true } })).map((p) => p.id);
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => addFromMaster(id, "UMUM", people, actor)));
    const added = results.filter((r) => r.status === "fulfilled").reduce((n, r) => n + (r as PromiseFulfilledResult<{ added: number }>).value.added, 0);
    expect(added).toBe(50);
    expect(await db().rosterEntry.count({ where: { activityId: id, status: "ACTIVE" } })).toBe(50);
    for (let i = 0; i < 40; i++) await createDraft({ createKey: randomUUID(), categoryCode: i % 2 ? "FGD" : "PELATIHAN" }, actor);
    const lat: number[] = [];
    for (let i = 0; i < 20; i++) lat.push((await time(() => listActivities({ page: 1 + (i % 3), ...(i % 4 === 0 ? { q: "bench" } : {}) })))[1]);
    metrics.concurrency = { parallelAdds: 10, uniqueAdded: added };
    metrics.activityList = { calls: lat.length, p50Ms: pct(lat, 50), p95Ms: pct(lat, 95) };
  });
});
