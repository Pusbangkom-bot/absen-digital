/**
 * Integrasi closeout M2 (DEC-101–106) terhadap PostgreSQL uji (absen_test). Seluruh data SINTETIS.
 *  - Migrasi `20261203010000_m2_closeout_nip` non-destruktif (diuji pada skema terpisah dengan data M2).
 *  - NIP 6–32 digit di DB, keunikan lintas jenis, pencarian, impor ulang (lookup NIP non-18).
 *  - Klasifikasi golongan OD-30 & "Kepala Badan Keahlian" lewat jalur layanan nyata.
 *  - Hitung ulang kolom turunan (SORT_KEY_VERSION 2) tanpa menimpa koreksi manual.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  analyzeImport,
  commitImport,
  confirmNewUnits,
  createPerson,
  createWorkUnit,
  getImportPreview,
  listPersons,
  previewImport,
  recomputeDerivedColumns,
} from "@/modules/master-data";
import { db } from "@/shared/db";
import { administrativeSortKey } from "@/shared/domain/administrative-sort";
import { AppError } from "@/shared/errors";
import { customWorkbook, prefixedWorkbook, synthNip, type PCell } from "../support/xlsx-fixtures";

const actor = { sessionId: null, requestId: "int-m2-closeout" };
const HEADER_INT = ["No.", "Nama", "NIP", "Golongan", "Jabatan", "Unit Kerja"];
const file = (rows: PCell[][]) => prefixedWorkbook([HEADER_INT, ...rows]);

async function resetMaster() {
  await db().importRow.deleteMany({});
  await db().importBatch.deleteMany({});
  await db().person.deleteMany({});
  await db().workUnit.deleteMany({});
}

beforeEach(resetMaster);
afterAll(async () => {
  await resetMaster();
  await db().$executeRawUnsafe(`DROP SCHEMA IF EXISTS "mig_closeout_check" CASCADE`);
  await db().$disconnect();
});

describe("migrasi closeout NIP (non-destruktif)", () => {
  it("kolom varchar(32) + CHECK 6–32 digit terpasang di skema uji utama", async () => {
    const col = await db().$queryRaw<Array<{ len: number }>>`SELECT character_maximum_length AS len FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'person' AND column_name = 'nip'`;
    expect(col[0]!.len).toBe(32);
    const chk = await db().$queryRaw<Array<{ def: string }>>`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'person_nip_format'`;
    expect(chk[0]!.def).toContain("{6,32}");
    const uniq = await db().$queryRaw<Array<{ def: string }>>`SELECT indexdef AS def FROM pg_indexes WHERE indexname = 'person_nip_unique'`;
    expect(uniq[0]!.def).toMatch(/UNIQUE.*WHERE \(nip IS NOT NULL\)/);
  });

  it("data M2 yang sudah ada tetap utuh setelah migrasi diterapkan (skema terpisah m1 → m2 → data → closeout)", async () => {
    const dir = path.join(process.cwd(), "prisma", "migrations");
    const sql = (name: string) => readFileSync(path.join(dir, name, "migration.sql"), "utf8");
    const exec = async (text: string) => {
      // Satu koneksi & satu transaksi agar search_path berlaku untuk seluruh pernyataan.
      await db().$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL search_path TO "mig_closeout_check", public`);
        for (const stmt of splitSql(text)) await tx.$executeRawUnsafe(stmt);
      }, { timeout: 60_000 });
    };
    await db().$executeRawUnsafe(`DROP SCHEMA IF EXISTS "mig_closeout_check" CASCADE`);
    await db().$executeRawUnsafe(`CREATE SCHEMA "mig_closeout_check"`);
    await exec(sql("20261201122729_m1_init"));
    await exec(sql("20261202080000_m2_master_data"));
    // Data bergaya M2 (NIP 18 digit, tanpa NIP, eksternal) sebelum migrasi closeout.
    await exec(`
      INSERT INTO "work_unit" ("id","name","name_key","name_search","source","updated_at") VALUES ('00000000-0000-7000-8000-000000000001','Biro Sintetis','biro sintetis','biro sintetis','IMPORT',now());
      INSERT INTO "person" ("id","kind","full_name","nip","position_title","work_unit_id","institution","rank_scheme","rank_grade","position_level","birth_date","source","search_text","sort_key","name_sort_key","updated_at") VALUES
        ('00000000-0000-7000-8000-0000000000a1','INTERNAL','Contoh A','${synthNip("1980-01-01", 1)}','Analis','00000000-0000-7000-8000-000000000001',NULL,'PNS','III/a','NON_ESELON','1980-01-01','IMPORT','a','k1','n1',now()),
        ('00000000-0000-7000-8000-0000000000a2','INTERNAL','Contoh B',NULL,'Pramubakti','00000000-0000-7000-8000-000000000001',NULL,NULL,NULL,'NON_ESELON',NULL,'MANUAL','b','k2','n2',now()),
        ('00000000-0000-7000-8000-0000000000a3','EXTERNAL','Contoh C','${synthNip("1975-05-05", 3)}','Dosen',NULL,'Lembaga Sintetis','PPPK','IX','NON_ESELON','1975-05-05','MANUAL','c','k3','n3',now());
    `);
    const snap = () =>
      db().$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL search_path TO "mig_closeout_check", public`);
        return tx.$queryRawUnsafe<Array<Record<string, unknown>>>(`SELECT * FROM "person" ORDER BY id`);
      });
    const before = await snap();
    await exec(sql("20261203010000_m2_closeout_nip"));
    const after = await snap();
    expect(after).toEqual(before);
    expect(after).toHaveLength(3);
    // Aturan baru berlaku di skema yang dimigrasi: 8 digit diterima, 5 digit ditolak, unik tetap.
    await exec(`INSERT INTO "person" ("id","kind","full_name","nip","position_title","institution","position_level","source","search_text","sort_key","name_sort_key","updated_at") VALUES ('00000000-0000-7000-8000-0000000000b1','EXTERNAL','Contoh D','12345678','Dosen','Lembaga','NON_ESELON','MANUAL','d','k','n',now())`);
    await expect(exec(`INSERT INTO "person" ("id","kind","full_name","nip","position_title","institution","position_level","source","search_text","sort_key","name_sort_key","updated_at") VALUES ('00000000-0000-7000-8000-0000000000b2','EXTERNAL','Contoh E','12345','Dosen','Lembaga','NON_ESELON','MANUAL','e','k','n',now())`)).rejects.toThrow();
    await expect(exec(`INSERT INTO "person" ("id","kind","full_name","nip","position_title","institution","position_level","source","search_text","sort_key","name_sort_key","updated_at") VALUES ('00000000-0000-7000-8000-0000000000b3','EXTERNAL','Contoh F','12345678','Dosen','Lembaga','NON_ESELON','MANUAL','f','k','n',now())`)).rejects.toThrow();
  });
});

describe("NIP 6–32 digit di basis data & layanan (DEC-106)", () => {
  it("CHECK DB: 6/8/14/16/18/32 digit diterima; 5/33 digit, huruf, spasi ditolak; nol di depan utuh", async () => {
    const u = await createWorkUnit("Biro Uji Sintetis", actor);
    const base = { positionTitle: "Analis", positionLevel: "NON_ESELON" as const, source: "MANUAL" as const, searchText: "x", sortKey: "x", nameSortKey: "x", kind: "INTERNAL" as const, workUnitId: u.id };
    const ok = ["012345", "00123456", "19800101200901", "1980010120090112", synthNip("1980-01-01", 9), "0".repeat(31) + "1"];
    for (const [i, nip] of ok.entries()) await db().person.create({ data: { ...base, fullName: `OK ${i}`, nip } });
    const stored = await db().person.findMany({ where: { nip: { not: null } }, select: { nip: true } });
    expect(stored.map((s) => s.nip).sort()).toEqual([...ok].sort());
    for (const nip of ["12345", "1".repeat(33), "12345678a", "1234 5678", "1.98E+17"]) {
      await expect(db().person.create({ data: { ...base, fullName: `BAD ${nip}`, nip } }), nip).rejects.toThrow();
    }
  });

  it("formulir: NIP 8 digit tersimpan identik tanpa tanggal lahir; unik lintas internal/eksternal; audit dimasking", async () => {
    const u = await createWorkUnit("Biro Uji", actor);
    const p = await createPerson("INTERNAL", { name: "Contoh Delapan", nip: "19700101", positionTitle: "Analis", workUnitId: u.id, rank: "III/c" }, actor);
    expect(p.nip).toBe("19700101");
    const row = await db().person.findUniqueOrThrow({ where: { id: p.id }, select: { birthDate: true } });
    expect(row.birthDate).toBeNull(); // usia tidak dikarang dari NIP 8 digit walau berbentuk tanggal
    try {
      await createPerson("EXTERNAL", { name: "Orang Lain", nip: "19700101", positionTitle: "Dosen", institution: "Lembaga", rank: null }, actor);
      throw new Error("seharusnya ditolak");
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).fields?.nip).toMatch(/Database Pegawai/);
    }
    const audits = await db().auditLog.findMany({ where: { entityId: p.id }, select: { changes: true } });
    const text = JSON.stringify(audits);
    expect(text).not.toContain("19700101");
    expect(text).toContain("****0101");
    try {
      await createPerson("INTERNAL", { name: "Pendek", nip: "12345", positionTitle: "Analis", workUnitId: u.id, rank: null }, actor);
      throw new Error("seharusnya ditolak");
    } catch (err) {
      expect((err as AppError).fields?.nip).toMatch(/6–32 digit/);
    }
  });

  it("pencarian NIP non-18 digit (body POST) menemukan orangnya", async () => {
    const u = await createWorkUnit("Biro Cari", actor);
    await createPerson("INTERNAL", { name: "Cari Empat Belas", nip: "19800101200901", positionTitle: "Analis", workUnitId: u.id, rank: "III/a" }, actor);
    const r = await listPersons({ kind: "INTERNAL", q: "19800101200901", status: null, level: null, rank: null, workUnitId: null, sort: "admin", page: 1 });
    expect(r.items.map((i) => i.name)).toEqual(["Cari Empat Belas"]);
  });
});

describe("impor: NIP variabel, golongan OD-30, Kepala Badan Keahlian", () => {
  const rows: PCell[][] = [
    [{ n: "1" }, "Pimpinan Sintetis", synthNip("1970-01-01", 1), "IV/e", "Kepala Badan Keahlian", "Badan Keahlian Sintetis"],
    [{ n: "2" }, "Lama Delapan", "19650505", "IV/a", "Analis", "Biro Sintetis"],
    [{ n: "3" }, "Lama Enam", "012345", "III/b", "Analis", "Biro Sintetis"],
    [{ n: "4" }, "Lama Empat Belas", "19800101200901", "III/c", "Analis", "Biro Sintetis"],
    [{ n: "5" }, "Lama Enam Belas", "1980010120090112", "II/c", "Analis", "Biro Sintetis"],
    [{ n: "6" }, "PPPK Arab", synthNip("1990-01-01", 6), "9", "Operator", "Biro Sintetis"],
    [{ n: "7" }, "PPPK Romawi Satu", synthNip("1991-01-01", 7), "I", "Operator", "Biro Sintetis"],
    [{ n: "8" }, "PPPK Romawi Tiga", synthNip("1992-01-01", 8), "III", "Operator", "Biro Sintetis"],
    [{ n: "9" }, "Kepala Badan Lain", synthNip("1971-01-01", 9), "IV/d", "Kepala Badan Contoh", "Biro Sintetis"],
  ];

  it("analisis (uji kering) tidak menulis apa pun ke basis data", async () => {
    const before = await Promise.all([db().person.count(), db().workUnit.count(), db().importBatch.count(), db().auditLog.count()]);
    const a = await analyzeImport({ kind: "INTERNAL", fileName: "uji.xlsx", bytes: file(rows) });
    expect(a.status).toBe("ANALYZED");
    if (a.status !== "ANALYZED") return;
    expect(a.counts).toMatchObject({ NEW: 9, ERROR: 0, CONFLICT: 0 });
    expect(a.newUnits).toHaveLength(2);
    const after = await Promise.all([db().person.count(), db().workUnit.count(), db().importBatch.count(), db().auditLog.count()]);
    expect(after).toEqual(before);
  });

  it("commit → data identik; Kepala Badan Keahlian Eselon I, Kepala Badan lain Non-Eselon; golongan PNS/PPPK benar; impor ulang = SAMA", async () => {
    const bytes = file(rows);
    const first = await previewImport({ kind: "INTERNAL", fileName: "uji.xlsx", bytes }, actor);
    if (first.status !== "PREVIEW") throw new Error(first.status);
    await confirmNewUnits(first.batchId, true, actor);
    expect(await commitImport(first.batchId, actor)).toMatchObject({ created: 9, updated: 0 });
    const people = await db().person.findMany({ select: { fullName: true, nip: true, rankScheme: true, rankGrade: true, positionLevel: true, birthDate: true } });
    const by = (n: string) => people.find((p) => p.fullName === n)!;
    expect(by("Pimpinan Sintetis").positionLevel).toBe("ESELON_I");
    expect(by("Kepala Badan Lain").positionLevel).toBe("NON_ESELON");
    expect(by("Lama Enam").nip).toBe("012345");
    expect(by("Lama Delapan")).toMatchObject({ nip: "19650505", birthDate: null });
    expect(by("PPPK Arab")).toMatchObject({ rankScheme: "PPPK", rankGrade: "IX" });
    expect(by("PPPK Romawi Satu")).toMatchObject({ rankScheme: "PPPK", rankGrade: "I" });
    expect(by("PPPK Romawi Tiga")).toMatchObject({ rankScheme: "PPPK", rankGrade: "III" });
    expect(by("Lama Enam Belas")).toMatchObject({ rankScheme: "PNS", rankGrade: "II/c" });
    // Impor ulang: NIP non-18 HARUS ditemukan sebagai data yang sama (bukan BARU → pelanggaran unik).
    const second = await previewImport({ kind: "INTERNAL", fileName: "uji.xlsx", bytes }, actor);
    if (second.status !== "PREVIEW") throw new Error(second.status);
    const pv = await getImportPreview(second.batchId);
    expect(pv.summary.counts).toMatchObject({ SAME: 9, NEW: 0, ERROR: 0, CONFLICT: 0 });
    expect(await commitImport(second.batchId, actor)).toEqual({ created: 0, updated: 0, unchanged: 9, unitsCreated: 0 });
    expect(await db().person.count()).toBe(9);
    // Urutan administratif DB: Kepala Badan Keahlian (Eselon I) paling atas.
    const list = await listPersons({ kind: "INTERNAL", q: "", status: null, level: null, rank: null, workUnitId: null, sort: "admin", page: 1 });
    expect(list.items[0]!.name).toBe("Pimpinan Sintetis");
    const pnsIdx = list.items.findIndex((i) => i.name === "Lama Enam Belas");
    const pppkIdx = list.items.findIndex((i) => i.name === "PPPK Arab");
    expect(pnsIdx).toBeLessThan(pppkIdx);
  });

  it("golongan kosong/'-' TIDAK menjadi PPPK; golongan tak dikenal → GALAT menahan seluruh impor", async () => {
    const bytes = file([
      [{ n: "1" }, "Tanpa Gol", synthNip("1980-01-01", 21), "-", "Analis", "Biro Sintetis"],
      [{ n: "2" }, "Gol Aneh", synthNip("1980-01-01", 22), "IV/f", "Analis", "Biro Sintetis"],
    ]);
    const a = await analyzeImport({ kind: "INTERNAL", fileName: "uji.xlsx", bytes });
    if (a.status !== "ANALYZED") throw new Error(a.status);
    expect(a.classified.find((r) => r.rowNumber === 2)!.data?.rankScheme ?? null).toBeNull();
    expect(a.counts).toMatchObject({ NEW: 1, ERROR: 1 });
    const pv = await previewImport({ kind: "INTERNAL", fileName: "uji.xlsx", bytes }, actor);
    if (pv.status !== "PREVIEW") throw new Error(pv.status);
    await confirmNewUnits(pv.batchId, true, actor);
    await expect(commitImport(pv.batchId, actor)).rejects.toThrow();
    expect(await db().person.count()).toBe(0);
  });

  it("referensi baris raksasa ditolak sebelum diproses (tanpa perulangan panjang)", async () => {
    const t0 = Date.now();
    const bad = customWorkbook({
      sheets: [{ name: "Data Pegawai", xml: `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1">${HEADER_INT.map((h, i) => `<c r="${String.fromCharCode(65 + i)}1" t="str"><v>${h}</v></c>`).join("")}</row><row r="9999999999"><c r="B9999999999" t="str"><v>x</v></c></row></sheetData></worksheet>` }],
    });
    await expect(previewImport({ kind: "INTERNAL", fileName: "uji.xlsx", bytes: bad }, actor)).rejects.toThrow(/Referensi/);
    expect(Date.now() - t0).toBeLessThan(5_000);
  });
});

describe("hitung ulang kolom turunan (SORT_KEY_VERSION 2)", () => {
  it("memperbarui tingkat AUTO & sort_key lama; koreksi MANUAL dipertahankan; idempoten; identitas & versi tidak berubah", async () => {
    const u = await createWorkUnit("Badan Sintetis", actor);
    const auto = await createPerson("INTERNAL", { name: "Auto KBK", nip: synthNip("1970-01-01", 31), positionTitle: "Kepala Badan Keahlian", workUnitId: u.id, rank: "IV/e" }, actor);
    const manual = await createPerson("INTERNAL", { name: "Manual KBK", nip: synthNip("1971-01-01", 32), positionTitle: "Kepala Badan Keahlian", workUnitId: u.id, rank: "IV/d", positionLevelOverride: "ESELON_II" }, actor);
    // Simulasikan baris yang tersimpan dengan aturan v1 (sebelum DEC-102): Non-Eselon & sort_key lama.
    await db().person.update({ where: { id: auto.id }, data: { positionLevel: "NON_ESELON", sortKey: "0|5|055|19700101|lama" } });
    const before = await db().person.findMany({ orderBy: { id: "asc" }, select: { id: true, fullName: true, nip: true, positionTitle: true, rankGrade: true, version: true, positionLevel: true, positionLevelSource: true } });
    const s1 = await recomputeDerivedColumns({ sessionId: null, requestId: "recompute" });
    expect(s1).toMatchObject({ scanned: 2, updated: 1, levelChanged: 1, sortKeyChanged: 1 });
    const after = await db().person.findMany({ orderBy: { id: "asc" }, select: { id: true, fullName: true, nip: true, positionTitle: true, rankGrade: true, version: true, positionLevel: true, positionLevelSource: true, sortKey: true } });
    const a = after.find((p) => p.id === auto.id)!;
    const m = after.find((p) => p.id === manual.id)!;
    expect(a.positionLevel).toBe("ESELON_I");
    expect(m).toMatchObject({ positionLevel: "ESELON_II", positionLevelSource: "MANUAL" });
    expect(a.sortKey).toBe(administrativeSortKey({ id: a.id, name: a.fullName, nip: a.nip, kind: "INTERNAL", positionTitle: a.positionTitle, positionLevel: "ESELON_I", rankGrade: a.rankGrade, birthDate: "1970-01-01" }));
    // Identitas & versi tidak berubah.
    expect(after.map(({ id, fullName, nip, positionTitle, rankGrade, version }) => ({ id, fullName, nip, positionTitle, rankGrade, version }))).toEqual(
      before.map(({ id, fullName, nip, positionTitle, rankGrade, version }) => ({ id, fullName, nip, positionTitle, rankGrade, version })),
    );
    expect(await recomputeDerivedColumns({ sessionId: null })).toMatchObject({ updated: 0 });
    const audit = await db().auditLog.findFirst({ where: { action: "master.person.recompute_derived" }, orderBy: { occurredAt: "desc" } });
    expect(audit?.actorKind).toBe("SYSTEM");
  });
});

/** Memecah SQL migrasi menjadi pernyataan (tanpa fungsi ber-$$ di migrasi M1/M2 kecuali blok $$ utuh). */
function splitSql(text: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inDollar = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*--/.test(line) && !inDollar) continue;
    cur += `${line}\n`;
    const dollars = (line.match(/\$\$/g) ?? []).length;
    if (dollars % 2 === 1) inDollar = !inDollar;
    if (!inDollar && /;\s*$/.test(line)) {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
