/**
 * Uji beban LOKAL terkendali M4 (§14): 100 lalu 300 akses + submit sintetis bertahap melalui route handler
 * publik (pipeline lengkap: Origin, batas badan, Zod, rate limit, transaksi). Bukan target produksi.
 * Keluaran: var/test-artifacts/perf/m4-load.json. Data SINTETIS; tidak menyentuh jaringan luar.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST } from "@/app/api/public/attendance/route";
import { db } from "@/shared/db";
import { buildTraining, signatureDataUrl, wipeAll } from "../support/attendance-fixtures";

const ORIGIN = "http://localhost:3100";
const metrics: Record<string, unknown> = {
  machine: { platform: os.platform(), cpus: os.cpus().length, cpu: os.cpus()[0]?.model, memGb: Math.round(os.totalmem() / 1e9), node: process.version, dbPoolMax: 10 },
  method: "Route handler POST /api/public/attendance dipanggil in-process (tanpa jaringan), DB uji lokal PostgreSQL 18; satu IP sintetis per tahap (simulasi NAT kelas).",
};

function pct(xs: number[], p: number) {
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]! * 10) / 10;
}

async function call(body: unknown, ip: string): Promise<{ status: number; ms: number; json: unknown }> {
  const t = performance.now();
  const res = await POST(new Request(`${ORIGIN}/api/public/attendance`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, "sec-fetch-site": "same-origin", "x-forwarded-for": ip }, body: JSON.stringify(body) }));
  const json = await res.json();
  return { status: res.status, ms: performance.now() - t, json };
}

async function stage(n: number) {
  const people = Array.from({ length: n }, (_, i) => ({ key: `p${i}`, name: `Peserta Beban ${String(i).padStart(4, "0")}` }));
  const b = await buildTraining({ name: `Pelatihan Beban ${n} (Sintetis)`, participants: people, teachers: [], sessions: [{ key: "s", date: "2026-12-07", start: "08:00", end: "10:00", title: "Mapel Beban" }], forceOpen: true });
  const ip = `203.0.113.${n % 250}`;
  const token = b.tokens.PESERTA!;
  const sigs = people.map((_, i) => signatureDataUrl(i + 1));
  const rssBefore = process.memoryUsage().rss;

  // Tahap akses: state → names (cari) → identity, serentak N pengguna.
  const t0 = performance.now();
  const access = await Promise.all(
    people.map(async (p) => {
      const s = await call({ action: "state", token }, ip);
      const nm = await call({ action: "names", token, q: p.name.slice(-4) }, ip);
      const id = await call({ action: "identity", token, entryId: b.entries[p.key] }, ip);
      return [s, nm, id];
    }),
  );
  const accessWall = performance.now() - t0;
  const accessLat = access.flat().map((r) => r.ms);
  const accessErr = access.flat().filter((r) => r.status !== 200).length;

  // Tahap submit: N submit serentak (kunci idempotensi unik) + 25 klik ganda (kunci sama) + 25 duplikat (kunci baru).
  const keys = people.map(() => randomUUID());
  const t1 = performance.now();
  const submits = await Promise.all(people.map((p, i) => call({ action: "submit", token, sessionId: b.sessions.s, entryId: b.entries[p.key], idempotencyKey: keys[i], signature: sigs[i] }, ip)));
  const submitWall = performance.now() - t1;
  const doubles = await Promise.all(people.slice(0, 25).map((p, i) => call({ action: "submit", token, sessionId: b.sessions.s, entryId: b.entries[p.key], idempotencyKey: keys[i], signature: sigs[i] }, ip)));
  const dups = await Promise.all(people.slice(25, 50).map((p, i) => call({ action: "submit", token, sessionId: b.sessions.s, entryId: b.entries[p.key], idempotencyKey: randomUUID(), signature: sigs[25 + i] }, ip)));
  const rssAfter = process.memoryUsage().rss;

  const [records, signatures, orphan, dupRows, conns, dbSize] = await Promise.all([
    db().attendanceRecord.count({ where: { activityId: b.id } }),
    db().$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM "attendance_signature" s JOIN "attendance_record" r ON r."signature_id" = s."id" WHERE r."activity_id" = ${b.id}::uuid`,
    db().$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM "attendance_signature" s LEFT JOIN "attendance_record" r ON r."signature_id" = s."id" WHERE r."id" IS NULL`,
    db().$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM (SELECT 1 FROM "attendance_record" WHERE "status" = 'ACTIVE' GROUP BY "form_id", "session_id", "roster_entry_id" HAVING count(*) > 1) d`,
    db().$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database()`,
    db().$queryRaw<Array<{ bytes: bigint }>>`SELECT pg_total_relation_size('"attendance_signature"') AS bytes`,
  ]);
  const sigBytes = await db().attendanceSignature.aggregate({ _avg: { byteSize: true }, _max: { byteSize: true } });
  const result = {
    users: n,
    access: { requests: accessLat.length, errors: accessErr, p50Ms: pct(accessLat, 50), p95Ms: pct(accessLat, 95), wallMs: Math.round(accessWall), throughputRps: Math.round((accessLat.length / accessWall) * 1000) },
    submit: {
      requests: n,
      created201: submits.filter((r) => r.status === 201).length,
      errors: submits.filter((r) => r.status !== 201).length,
      p50Ms: pct(submits.map((r) => r.ms), 50),
      p95Ms: pct(submits.map((r) => r.ms), 95),
      wallMs: Math.round(submitWall),
      throughputPerSec: Math.round((n / submitWall) * 1000 * 10) / 10,
    },
    doubleClickReplays200: doubles.filter((r) => r.status === 200).length,
    duplicateNewKey409: dups.filter((r) => r.status === 409).length,
    db: { records, signaturesLinked: Number(signatures[0]!.n), orphanSignatures: Number(orphan[0]!.n), duplicateActiveTuples: Number(dupRows[0]!.n), connections: Number(conns[0]!.n), signatureTableBytes: Number(dbSize[0]!.bytes), avgSignatureBytes: Math.round(sigBytes._avg.byteSize ?? 0), maxSignatureBytes: sigBytes._max.byteSize },
    memory: { rssBeforeMb: Math.round(rssBefore / 1e6), rssAfterMb: Math.round(rssAfter / 1e6) },
  };
  return result;
}

beforeAll(async () => {
  await wipeAll();
}, 120_000);

afterAll(async () => {
  mkdirSync(path.join(process.cwd(), "var", "test-artifacts", "perf"), { recursive: true });
  writeFileSync(path.join(process.cwd(), "var", "test-artifacts", "perf", "m4-load.json"), JSON.stringify(metrics, null, 2));
  await wipeAll();
  await db().$disconnect();
});

describe("uji beban lokal M4 (bertahap)", () => {
  for (const n of [100, 300]) {
    it(`${n} akses + ${n} submit serentak: tanpa ganda/yatim, semua sukses`, async () => {
      const r = await stage(n);
      metrics[`stage${n}`] = r;
      expect(r.access.errors).toBe(0);
      expect(r.submit.created201).toBe(n);
      expect(r.doubleClickReplays200).toBe(25);
      expect(r.duplicateNewKey409).toBe(25);
      expect(r.db.records).toBe(n);
      expect(r.db.signaturesLinked).toBe(n);
      expect(r.db.orphanSignatures).toBe(0);
      expect(r.db.duplicateActiveTuples).toBe(0);
    }, 240_000);
  }
});
