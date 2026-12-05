/**
 * Integrasi M4 §12 — Select/Select All & hapus massal Database Pegawai (data SINTETIS, 3.200+ pegawai).
 * Semua-atau-tidak, perlindungan riwayat, snapshot ID+versi, balapan, audit, eksternal tidak tersentuh.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { addFromMaster } from "@/modules/activities";
import { bulkAbandon, bulkCommit, bulkPreviewFilter, bulkPreviewIds, bulkReselectDeletable, createWorkUnit, updatePerson } from "@/modules/master-data";
import { db } from "@/shared/db";
import { administrativeSortKey, nameSortKey } from "@/shared/domain/administrative-sort";
import { AppError } from "@/shared/errors";
import { actor, buildTraining, wipeAll } from "../support/attendance-fixtures";

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    if (err instanceof AppError) return err.code;
    throw err;
  }
  return "OK";
}

let unitA: string;
let unitB: string;

async function seed(nInternal: number) {
  unitA = (await createWorkUnit("Biro Massal Alfa", actor)).id;
  unitB = (await createWorkUnit("Biro Massal Beta", actor)).id;
  const rows = Array.from({ length: nInternal + 20 }, (_, i) => {
    const kind = i < nInternal ? ("INTERNAL" as const) : ("EXTERNAL" as const);
    const name = `Pegawai Massal ${String(i).padStart(5, "0")}`;
    return {
      id: randomUUID(),
      kind,
      fullName: name,
      nip: String(300_000_000_000 + i),
      positionTitle: "Analis Sintetis",
      workUnitId: kind === "INTERNAL" ? (i % 2 === 0 ? unitA : unitB) : null,
      institution: kind === "EXTERNAL" ? "Lembaga Sintetis" : null,
      rankScheme: "PNS" as const,
      rankGrade: "III/a",
      positionLevel: "NON_ESELON" as const,
      source: "IMPORT" as const,
      status: i % 10 === 0 ? ("INACTIVE" as const) : ("ACTIVE" as const),
      searchText: name.toLowerCase(),
      nameSortKey: nameSortKey(name),
      sortKey: "",
    };
  });
  for (const r of rows) r.sortKey = administrativeSortKey({ id: r.id, name: r.fullName, nip: r.nip, kind: r.kind, positionTitle: r.positionTitle, positionLevel: r.positionLevel, rankGrade: r.rankGrade });
  for (let i = 0; i < rows.length; i += 2000) await db().person.createMany({ data: rows.slice(i, i + 2000) });
  return rows;
}

beforeEach(async () => {
  await wipeAll();
});
afterAll(async () => {
  await wipeAll();
  await db().$disconnect();
});

describe("hapus massal Database Pegawai", () => {
  it("pilih per halaman: campuran dilindungi → seluruh batch ditahan; pilih ulang subset layak → konfirmasi ulang → terhapus + audit", async () => {
    const rows = await seed(60);
    const pageIds = rows.slice(0, 25).map((r) => r.id);
    // Dua pegawai dipakai di roster kegiatan (dilindungi).
    const b = await buildTraining({ participants: [{ key: "x", name: "Peserta Manual" }], teachers: [], sessions: [{ key: "s", date: "2026-12-07", start: "08:00", end: "09:00", title: "Mapel" }] });
    await addFromMaster(b.id, "PESERTA", [pageIds[1]!, pageIds[3]!], actor);
    const pv = await bulkPreviewIds(pageIds, actor);
    expect([pv.total, pv.deletable, pv.protected]).toEqual([25, 23, 2]);
    expect(pv.reasons).toEqual([{ label: "Terdaftar pada kegiatan (peserta/pengajar)", count: 2 }]);
    expect(pv.protectedSample).toHaveLength(2);
    expect(await code(bulkCommit(pv.batchId, 23, null, actor))).toBe("IN_USE");
    expect(await db().person.count({ where: { id: { in: pageIds } } })).toBe(25);
    const re = await bulkReselectDeletable(pv.batchId, actor);
    expect([re.total, re.deletable, re.protected]).toEqual([23, 23, 0]);
    expect(re.requiresTypedConfirmation).toBe(false);
    expect(await code(bulkCommit(pv.batchId, 23, null, actor))).toBe("IMPORT_EXPIRED");
    expect(await code(bulkCommit(re.batchId, 22, null, actor))).toBe("VALIDATION_FAILED");
    const done = await bulkCommit(re.batchId, 23, null, actor);
    expect(done.deleted).toBe(23);
    expect(await db().person.count({ where: { id: { in: pageIds } } })).toBe(2);
    const audit = await db().auditLog.findFirstOrThrow({ where: { action: "master.person.bulk_delete" } });
    const ch = audit.changes as { count: number; personIds: string[] };
    expect(ch.count).toBe(23);
    expect(ch.personIds).toHaveLength(23);
    expect(JSON.stringify(audit.changes)).not.toMatch(/Pegawai Massal|3000000/);
    expect(await code(bulkCommit(re.batchId, 23, null, actor))).toBe("IMPORT_EXPIRED");
  });

  it("pilih semua hasil filter (3.200+), seluruh database → konfirmasi ketik; eksternal tidak tersentuh", async () => {
    await seed(3_200);
    const all = await bulkPreviewFilter({}, actor);
    expect(all.total).toBe(3_200);
    expect(all.wholeDatabase).toBe(true);
    expect(all.requiresTypedConfirmation).toBe(true);
    expect(all.confirmationText).toBe("HAPUS 3200");
    expect(await code(bulkCommit(all.batchId, 3_200, "hapus", actor))).toBe("VALIDATION_FAILED");
    expect(await db().person.count({ where: { kind: "INTERNAL" } })).toBe(3_200);
    await bulkAbandon(all.batchId, actor);
    expect(await code(bulkCommit(all.batchId, 3_200, "HAPUS 3200", actor))).toBe("IMPORT_EXPIRED");
    // Filter unit + status: cakupan = snapshot filter saat pratinjau.
    const f = await bulkPreviewFilter({ unit: unitA, status: "INACTIVE" }, actor);
    expect(f.wholeDatabase).toBe(false);
    expect(f.total).toBe(await db().person.count({ where: { workUnitId: unitA, status: "INACTIVE" } }));
    const t0 = Date.now();
    const done = await bulkCommit(f.batchId, f.deletable, `HAPUS ${f.deletable}`, actor);
    expect(done.deleted).toBe(f.total);
    // Seluruh sisa: 3.200 − f
    const rest = await bulkPreviewFilter({}, actor);
    const big = await bulkCommit(rest.batchId, rest.deletable, `HAPUS ${rest.deletable}`, actor);
    expect(big.deleted).toBe(3_200 - f.total);
    expect(Date.now() - t0).toBeLessThan(60_000);
    expect(await db().person.count({ where: { kind: "EXTERNAL" } })).toBe(20);
  });

  it("balapan: data berubah atau dipakai roster setelah pratinjau → seluruh batch dibatalkan, tidak ada yang terhapus", async () => {
    const rows = await seed(30);
    const ids = rows.slice(0, 10).map((r) => r.id);
    const pv = await bulkPreviewIds(ids, actor);
    const p = await db().person.findUniqueOrThrow({ where: { id: ids[4]! }, include: { workUnit: true } });
    await updatePerson(p.id, p.version, { name: p.fullName + " Ubah", nip: p.nip, positionTitle: p.positionTitle, workUnitId: p.workUnitId, institution: null, rank: "III/a", confirmPossibleDuplicate: true }, actor);
    expect(await code(bulkCommit(pv.batchId, 10, null, actor))).toBe("VERSION_CONFLICT");
    expect(await db().person.count({ where: { id: { in: ids } } })).toBe(10);
    const pv2 = await bulkPreviewIds(ids, actor);
    const b = await buildTraining({ participants: [{ key: "x", name: "Peserta Manual" }], teachers: [], sessions: [{ key: "s", date: "2026-12-07", start: "08:00", end: "09:00", title: "Mapel" }] });
    await addFromMaster(b.id, "PESERTA", [ids[7]!], actor);
    expect(await code(bulkCommit(pv2.batchId, 10, null, actor))).toBe("IN_USE");
    expect(await db().person.count({ where: { id: { in: ids } } })).toBe(10);
  });

  it("hanya internal: ID eksternal ditolak; batas 500; kosong ditolak; kedaluwarsa", async () => {
    const rows = await seed(5);
    const ext = rows.filter((r) => r.kind === "EXTERNAL").map((r) => r.id);
    expect(await code(bulkPreviewIds([ext[0]!], actor))).toBe("VERSION_CONFLICT");
    expect(await code(bulkPreviewIds([], actor))).toBe("VALIDATION_FAILED");
    expect(await code(bulkPreviewIds(Array.from({ length: 501 }, () => randomUUID()), actor))).toBe("VALIDATION_FAILED");
    const pv = await bulkPreviewIds(rows.slice(0, 2).map((r) => r.id), actor);
    await db().personBulkBatch.update({ where: { id: pv.batchId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await code(bulkCommit(pv.batchId, 2, null, actor))).toBe("IMPORT_EXPIRED");
    expect(await db().person.count({ where: { kind: "EXTERNAL" } })).toBe(20);
  });
});
