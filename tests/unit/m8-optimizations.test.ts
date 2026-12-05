/**
 * Unit M8 (RSK-71/76): U2a — DocumentModel bertahap identik dengan versi sinkron & titik jeda terbatas;
 * U3 — PNG sebagai view tanpa salinan kedua bila aman, salinan bila buffer induk jauh lebih besar.
 * Data sintetis besar (tanpa DB).
 */
import { describe, expect, it } from "vitest";
import { buildOperationalDocument, type DocumentSnapshot } from "@/modules/documents";
import { operationalDocumentSteps } from "@/modules/documents/domain/operational";
import { pngView } from "@/modules/attendance/application/admin-service";

const id = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, "0")}`;

function bigSnapshot(kind: "PESERTA" | "PENGAJAR" | "UMUM", people: number, sessions: number): DocumentSnapshot {
  const training = kind !== "UMUM";
  const ss = Array.from({ length: sessions }, (_, i) => ({ id: id(10_000 + i), date: `2026-12-${String(1 + (i % 28)).padStart(2, "0")}`, endDate: `2026-12-${String(1 + (i % 28)).padStart(2, "0")}`, start: `${String(7 + (i % 9)).padStart(2, "0")}:00`, end: `${String(8 + (i % 9)).padStart(2, "0")}:00`, title: `Mapel ${i}`, status: "ACTIVE" as const }));
  const entries = Array.from({ length: people }, (_, i) => ({ id: id(20_000 + i), origin: (i % 17 === 0 && !training ? "LAINNYA" : "MASTER") as "MASTER" | "LAINNYA", status: "ACTIVE" as const, identity: { name: `Orang ${i}`, nip: i % 3 ? null : `19870101209901${String(i).padStart(4, "0")}`, position: "Jabatan", unit: "Unit" }, adminOrder: people - i, nameOrder: i + 1 }));
  const assignments = kind === "PENGAJAR" ? ss.map((s, i) => ({ id: id(30_000 + i), sessionId: s.id, entryId: entries[i % entries.length]!.id, position: 1, status: "ACTIVE" as const })) : [];
  const records: DocumentSnapshot["records"] = [];
  let n = 0;
  if (kind === "PENGAJAR") {
    for (const a of assignments) {
      const s = ss.find((x) => x.id === a.sessionId)!;
      records.push({ id: id(100_000 + n), sessionId: s.id, entryId: a.entryId, assignmentId: a.id, identity: entries.find((e) => e.id === a.entryId)!.identity, session: { date: s.date, endDate: s.endDate, start: s.start, end: s.end, title: s.title }, signatureRef: `ttd/${++n}.png` });
    }
  } else {
    for (const s of ss) for (const e of entries) if ((Number(e.id.slice(-6)) + s.id.length) % 5 !== 0) records.push({ id: id(100_000 + n), sessionId: s.id, entryId: e.id, assignmentId: null, identity: e.identity, session: { date: s.date, endDate: s.endDate, start: s.start, end: s.end, title: s.title }, signatureRef: `ttd/${++n}.png` });
  }
  return { activity: { id: id(1), name: "Kegiatan Besar Sintetis", kind: training ? "PELATIHAN" : "NONPELATIHAN", organizer: "Unit Sintetis", mode: training ? null : "HARIAN" }, kind, sessions: ss, entries, assignments, records };
}

describe("U2a — DocumentModel bertahap", () => {
  for (const [kind, people, sessions] of [["PESERTA", 600, 12], ["PENGAJAR", 30, 20], ["UMUM", 400, 6]] as const) {
    for (const o of ["portrait", "landscape"] as const) {
      it(`${kind} ${o}: hasil generator = versi sinkron (deep-equal); jeda per 2.000 catatan & per bagian`, () => {
        const snap = bigSnapshot(kind, people, sessions);
        const sync = buildOperationalDocument(snap, o);
        const g = operationalDocumentSteps(snap, o);
        let yields = 0;
        let r = g.next();
        while (!r.done) {
          yields++;
          r = g.next();
        }
        expect(r.value).toEqual(sync);
        const sections = sync.model.sections.length;
        expect(yields).toBeGreaterThanOrEqual(sections);
        expect(yields).toBeLessThanOrEqual(Math.floor(snap.records.length / 2_000) + sections + 2);
      });
    }
  }
});

describe("U3 — PNG tanpa salinan kedua", () => {
  it("view bila buffer induk sepadan (tanpa salin); salinan bila induk jauh lebih besar; isi identik", () => {
    const own = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
    const v = pngView(own);
    expect(v.buffer).toBe(own.buffer);
    expect([...v]).toEqual([...own]);
    const slab = new Uint8Array(1024 * 1024);
    slab.set(own, 500_000);
    const sub = slab.subarray(500_000, 500_000 + own.length);
    const c = pngView(sub);
    expect(c.buffer).not.toBe(slab.buffer);
    expect([...c]).toEqual([...own]);
  });
});
