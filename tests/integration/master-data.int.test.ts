/**
 * Integrasi M2 Master Database terhadap PostgreSQL uji (absen_test). Seluruh data SINTETIS.
 * Riwayat yang belum memiliki modul (roster M3, kehadiran M4) disimulasikan dengan tabel
 * fixture relasi sintetis ber-FK RESTRICT (bukan membangun M3 lebih awal).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  abandonImport,
  activeOrganizerOptions,
  commitImport,
  confirmNewUnits,
  createOrganizer,
  createPerson,
  createWorkUnit,
  deleteOrganizer,
  deletePerson,
  deleteWorkUnit,
  getImportPreview,
  listOrganizers,
  listPersons,
  personUsage,
  previewImport,
  purgeExpiredImports,
  resolveIdenticalMatches,
  resolveImportRow,
  searchWorkUnitOptions,
  setPersonStatus,
  updateOrganizer,
  updatePerson,
  updateWorkUnit,
} from "@/modules/master-data";
import { db } from "@/shared/db";
import { compareAdministrative } from "@/shared/domain/administrative-sort";
import { AppError } from "@/shared/errors";
import { excelJsWorkbook, prefixedWorkbook, synthNip, type PCell } from "../support/xlsx-fixtures";

const actor = { sessionId: null, requestId: "int-m2" };
const HEADER_INT = ["No.", "Nama", "NIP", "Golongan", "Jabatan", "Unit Kerja"];
const HEADER_EXT = ["Nama", "NIP", "Jabatan", "Instansi", "Golongan"];

async function expectAppError(p: Promise<unknown>, code: string, fields?: Record<string, RegExp>) {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe(code);
    for (const [k, re] of Object.entries(fields ?? {})) expect((err as AppError).fields?.[k]).toMatch(re);
    return err as AppError;
  }
  throw new Error(`diharapkan AppError ${code}`);
}

async function resetMaster() {
  await db().$executeRawUnsafe(`DROP TABLE IF EXISTS "test_person_ref", "test_organizer_ref"`);
  await db().$executeRawUnsafe(`DROP TRIGGER IF EXISTS test_fail_insert ON "person"`);
  await db().importRow.deleteMany({});
  await db().importBatch.deleteMany({});
  await db().person.deleteMany({});
  await db().workUnit.deleteMany({});
  await db().organizerUnit.deleteMany({});
}

const internalFile = (rows: PCell[][]) => prefixedWorkbook([HEADER_INT, ...rows]);

async function previewOk(kind: "INTERNAL" | "EXTERNAL", bytes: Buffer, fileName = "uji.xlsx", now?: Date) {
  const r = await previewImport({ kind, fileName, bytes }, actor, now);
  if (r.status !== "PREVIEW") throw new Error(`status ${r.status}`);
  return r.batchId;
}

beforeAll(async () => {
  await resetMaster();
});
beforeEach(async () => {
  await resetMaster();
});
afterAll(async () => {
  await resetMaster();
  await db().$disconnect();
});

describe("constraint basis data", () => {
  it("NIP CHECK 6–32 digit (DEC-106), unik lintas internal/eksternal, golongan & jenis konsisten", async () => {
    const u = await createWorkUnit("Biro Uji Sintetis", actor);
    const base = { positionTitle: "Analis", positionLevel: "NON_ESELON" as const, source: "MANUAL" as const, searchText: "x", sortKey: "x", nameSortKey: "x" };
    const nip = synthNip("1980-01-01", 1);
    await db().person.create({ data: { ...base, kind: "INTERNAL", fullName: "A", nip, workUnitId: u.id } });
    await expect(db().person.create({ data: { ...base, kind: "EXTERNAL", fullName: "B", nip, institution: "Lembaga" } })).rejects.toThrow();
    await expect(db().person.create({ data: { ...base, kind: "INTERNAL", fullName: "C", nip: nip.slice(0, 5), workUnitId: u.id } })).rejects.toThrow();
    await expect(db().person.create({ data: { ...base, kind: "INTERNAL", fullName: "D", workUnitId: u.id, rankScheme: "PPPK", rankGrade: "III/a" } })).rejects.toThrow();
    await expect(db().person.create({ data: { ...base, kind: "INTERNAL", fullName: "E", workUnitId: u.id, rankScheme: "PNS", rankGrade: "III/e" } })).rejects.toThrow();
    await expect(db().person.create({ data: { ...base, kind: "INTERNAL", fullName: "F", institution: "x" } })).rejects.toThrow();
    // Banyak orang tanpa NIP TIDAK dianggap satu identitas.
    await db().person.create({ data: { ...base, kind: "EXTERNAL", fullName: "G", institution: "Lembaga" } });
    await db().person.create({ data: { ...base, kind: "EXTERNAL", fullName: "G", institution: "Lembaga" } });
    expect(await db().person.count({ where: { nip: null } })).toBe(2);
  });
});

describe("input & penyuntingan manual", () => {
  it("NIP 18 digit tersimpan identik; tanggal lahir dari NIP; data turunan otomatis", async () => {
    const u = await createWorkUnit("Biro Uji", actor);
    const nip = synthNip("1983-11-30", 5);
    const p = await createPerson("INTERNAL", { name: "Dr. Contoh Satu, S.H., M.H.", nip, positionTitle: "Plt. Kepala Biro Uji", workUnitId: u.id, rank: "iv/b" }, actor);
    expect(p).toMatchObject({ nip, rankScheme: "PNS", rankGrade: "IV/b", positionLevel: "ESELON_II", positionLevelSource: "AUTO", workUnitName: "Biro Uji", status: "ACTIVE", version: 1 });
    const raw = await db().$queryRaw<Array<{ nip: string; birth_date: Date; t: string }>>`SELECT nip, birth_date, pg_typeof(nip)::text AS t FROM person WHERE id = ${p.id}::uuid`;
    expect(raw[0]).toMatchObject({ nip, t: "character varying" });
    expect(raw[0]!.birth_date.toISOString().slice(0, 10)).toBe("1983-11-30");
  });

  it("validasi per field (sama dengan impor) dan NIP ganda lintas jenis", async () => {
    const u = await createWorkUnit("Biro Uji", actor);
    await expectAppError(createPerson("INTERNAL", { name: "", nip: "123", positionTitle: "", workUnitId: u.id, rank: "III/z" }, actor), "VALIDATION_FAILED", {
      name: /wajib/,
      nip: /6–32 digit/,
      positionTitle: /wajib/,
      rank: /tidak dikenali/,
    });
    const nip = synthNip("1970-02-02", 2);
    await createPerson("EXTERNAL", { name: "Eksternal Satu", nip, positionTitle: "Dosen", institution: "Universitas Contoh", rank: "IV/a" }, actor);
    await expectAppError(createPerson("INTERNAL", { name: "Orang Lain", nip, positionTitle: "Analis", workUnitId: u.id, rank: null }, actor), "VALIDATION_FAILED", { nip: /Database Eksternal/ });
  });

  it("eksternal ASN & non-ASN; NIP '-'/'0' → NULL", async () => {
    const asn = await createPerson("EXTERNAL", { name: "ASN Daerah", nip: synthNip("1979-09-09", 3), positionTitle: "Kepala Bagian Umum", institution: "Pemerintah Kota Contoh", rank: "III/d" }, actor);
    const non = await createPerson("EXTERNAL", { name: "Narasumber Swasta", nip: "-", positionTitle: "Konsultan", institution: "PT Contoh", rank: "0" }, actor);
    expect(asn).toMatchObject({ rankScheme: "PNS", positionLevel: "ESELON_III" });
    expect(non).toMatchObject({ nip: null, rankScheme: null, institution: "PT Contoh" });
  });

  it("kemungkinan ganda tanpa NIP butuh konfirmasi eksplisit", async () => {
    const u = await createWorkUnit("Bagian Uji", actor);
    await createPerson("INTERNAL", { name: "Siti Contoh", nip: null, positionTitle: "Pramubakti", workUnitId: u.id, rank: null }, actor);
    await expectAppError(createPerson("INTERNAL", { name: "SITI  CONTOH.", nip: null, positionTitle: "Pramubakti", workUnitId: u.id, rank: null }, actor), "DUPLICATE");
    const second = await createPerson("INTERNAL", { name: "Siti Contoh", nip: null, positionTitle: "Pramubakti", workUnitId: u.id, rank: null, confirmPossibleDuplicate: true }, actor);
    expect(second.id).toBeTruthy();
  });

  it("konkurensi: penyimpanan dengan versi lama ditolak (optimistic locking)", async () => {
    const u = await createWorkUnit("Biro Uji", actor);
    const p = await createPerson("INTERNAL", { name: "Konkuren", nip: null, positionTitle: "Analis", workUnitId: u.id, rank: "III/a" }, actor);
    const input = { name: "Konkuren", nip: null, positionTitle: "Analis Ahli Pertama", workUnitId: u.id, rank: "III/a" };
    const [a, b] = await Promise.allSettled([updatePerson(p.id, 1, input, actor), updatePerson(p.id, 1, { ...input, rank: "III/b" }, actor)]);
    const outcomes = [a, b].map((r) => (r.status === "fulfilled" ? "ok" : ((r.reason as AppError).code ?? "x")));
    expect(outcomes.sort()).toEqual(["VERSION_CONFLICT", "ok"]);
    const now = await db().person.findUniqueOrThrow({ where: { id: p.id } });
    expect(now.version).toBe(2);
  });

  it("koreksi manual tingkat jabatan disimpan sebagai MANUAL", async () => {
    const u = await createWorkUnit("Badan Uji", actor);
    const p = await createPerson("INTERNAL", { name: "Kepala Uji", nip: null, positionTitle: "Kepala Badan Uji", workUnitId: u.id, rank: "IV/e" }, actor);
    expect(p.positionLevel).toBe("NON_ESELON");
    const q = await updatePerson(p.id, p.version, { name: "Kepala Uji", nip: null, positionTitle: "Kepala Badan Uji", workUnitId: u.id, rank: "IV/e", positionLevelOverride: "ESELON_I" }, actor);
    expect(q).toMatchObject({ positionLevel: "ESELON_I", positionLevelSource: "MANUAL", version: 2 });
  });
});

describe("aktif/nonaktif, hapus, perlindungan riwayat, audit", () => {
  it("nonaktif → aktif dengan audit; NIP di audit dimasking", async () => {
    const u = await createWorkUnit("Biro Uji", actor);
    const nip = synthNip("1966-06-16", 6);
    const p = await createPerson("INTERNAL", { name: "Status Uji", nip, positionTitle: "Analis", workUnitId: u.id, rank: "III/c" }, actor);
    const off = await setPersonStatus(p.id, p.version, "INACTIVE", "Pensiun (uji)", actor);
    expect(off.status).toBe("INACTIVE");
    const on = await setPersonStatus(p.id, off.version, "ACTIVE", null, actor);
    expect(on).toMatchObject({ status: "ACTIVE", version: 3 });
    const logs = await db().auditLog.findMany({ where: { entityId: p.id }, orderBy: { id: "asc" } });
    expect(logs.map((l) => l.action)).toEqual(["master.person.create", "master.person.deactivate", "master.person.activate"]);
    expect(JSON.stringify(logs.map((l) => ({ ...l, id: String(l.id) })))).not.toContain(nip);
    expect(JSON.stringify(logs[0]!.changes)).toContain(nip.slice(-4));
  });

  it("hapus permanen hanya bila belum dirujuk; dirujuk → ditolak, nonaktif tetap tersedia", async () => {
    const u = await createWorkUnit("Biro Uji", actor);
    const free = await createPerson("INTERNAL", { name: "Salah Input", nip: null, positionTitle: "Analis", workUnitId: u.id, rank: null }, actor);
    expect(await personUsage(free.id)).toEqual({ references: [], deletable: true });
    await deletePerson(free.id, free.version, actor);
    expect(await db().person.count({ where: { id: free.id } })).toBe(0);
    expect(await db().auditLog.count({ where: { entityId: free.id, action: "master.person.delete" } })).toBe(1);

    // Fixture relasi sintetis: meniru roster/kehadiran masa depan (FK RESTRICT).
    await db().$executeRawUnsafe(`CREATE TABLE "test_person_ref" (id serial primary key, person_id uuid NOT NULL REFERENCES "person"(id) ON DELETE RESTRICT)`);
    const used = await createPerson("INTERNAL", { name: "Pernah Hadir", nip: null, positionTitle: "Analis", workUnitId: u.id, rank: null }, actor);
    await db().$executeRawUnsafe(`INSERT INTO "test_person_ref"(person_id) VALUES ($1::uuid)`, used.id);
    const usage = await personUsage(used.id);
    expect(usage.deletable).toBe(false);
    expect(usage.references).toEqual([{ table: "test_person_ref", column: "person_id", count: 1 }]);
    await expectAppError(deletePerson(used.id, used.version, actor), "IN_USE");
    // Perubahan/penonaktifan master tidak menghapus riwayat.
    await setPersonStatus(used.id, used.version, "INACTIVE", null, actor);
    expect(await db().$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) n FROM "test_person_ref"`)).toEqual([{ n: 1n }]);
    // FK RESTRICT sebagai pengaman akhir walau pemeriksaan aplikasi dilewati.
    await expect(db().person.delete({ where: { id: used.id } })).rejects.toThrow();
    // Unit kerja yang dirujuk tidak dapat dihapus.
    const unit = await db().workUnit.findUniqueOrThrow({ where: { id: u.id } });
    await expectAppError(deleteWorkUnit(u.id, unit.version, actor), "IN_USE");
  });

  it("tidak ada NIP lengkap di audit_log sepanjang suite (pemindaian)", async () => {
    const rows = await db().$queryRaw<Array<{ n: bigint }>>`SELECT count(*) n FROM audit_log WHERE changes::text ~ '(^|[^0-9a-f])[0-9]{18}([^0-9a-f]|$)' OR coalesce(reason,'') ~ '[0-9]{18}'`;
    expect(rows[0]!.n).toBe(0n);
  });
});

describe("daftar: pencarian, filter, urutan, paginasi", () => {
  beforeEach(async () => {
    const biro = await createWorkUnit("Biro Perencanaan Sintetis", actor);
    const bag = await createWorkUnit("Bagian Tata Usaha Sintetis", actor);
    const mk = (name: string, nip: string | null, pos: string, unit: string, rank: string | null) =>
      createPerson("INTERNAL", { name, nip, positionTitle: pos, workUnitId: unit, rank, confirmPossibleDuplicate: true }, actor);
    await mk("Ádi Pratama", synthNip("1970-01-01", 1), "Kepala Biro Perencanaan", biro.id, "IV/c");
    await mk("Bayu Santoso", synthNip("1985-03-03", 2), "Analis Perencanaan", biro.id, "III/c");
    await mk("Citra Lestari", synthNip("1990-05-05", 3), "Kepala Subbagian Tata Usaha", bag.id, "III/d");
    await mk("Dewi Anggraini", synthNip("1995-07-07", 4), "Operator Layanan", bag.id, "V");
    await mk("Eka Putra", null, "Pramubakti", bag.id, null);
    const eka = await db().person.findFirstOrThrow({ where: { fullName: "Eka Putra" } });
    await setPersonStatus(eka.id, eka.version, "INACTIVE", null, actor);
  });

  it("urutan default = komparator administratif (sumber kebenaran tunggal)", async () => {
    const res = await listPersons({ kind: "INTERNAL", pageSize: 25 });
    const expected = [...res.items]
      .map((p) => ({ id: p.id, name: p.name, nip: p.nip, kind: p.kind, positionTitle: p.positionTitle, positionLevel: p.positionLevel, rankGrade: p.rankGrade }))
      .sort(compareAdministrative)
      .map((p) => p.id);
    expect(res.items.map((p) => p.id)).toEqual(expected);
    expect(res.items.map((p) => p.name)).toEqual(["Ádi Pratama", "Citra Lestari", "Bayu Santoso", "Dewi Anggraini", "Eka Putra"]);
    const byName = await listPersons({ kind: "INTERNAL", sort: "name" });
    expect(byName.items.map((p) => p.name)).toEqual(["Ádi Pratama", "Bayu Santoso", "Citra Lestari", "Dewi Anggraini", "Eka Putra"]);
  });

  it("pencarian nama (sebagian, tanpa kapitalisasi/diakritik), NIP, jabatan, unit kerja", async () => {
    const names = async (q: string) => (await listPersons({ kind: "INTERNAL", q })).items.map((p) => p.name);
    expect(await names("adi")).toEqual(["Ádi Pratama"]);
    expect(await names("SANTOS")).toEqual(["Bayu Santoso"]);
    expect(await names(synthNip("1990-05-05", 3).slice(4, 12))).toEqual(["Citra Lestari"]);
    expect(await names("operator layanan")).toEqual(["Dewi Anggraini"]);
    expect(await names("tata usaha")).toEqual(["Citra Lestari", "Dewi Anggraini", "Eka Putra"]);
    expect(await names("100%_")).toEqual([]);
  });

  it("filter status, tingkat, golongan, unit kerja; paginasi server-side", async () => {
    const f = async (q: Parameters<typeof listPersons>[0]) => (await listPersons(q)).items.map((p) => p.name);
    expect(await f({ kind: "INTERNAL", status: "INACTIVE" })).toEqual(["Eka Putra"]);
    expect(await f({ kind: "INTERNAL", level: "ESELON_IV" })).toEqual(["Citra Lestari"]);
    expect(await f({ kind: "INTERNAL", rank: "PPPK" })).toEqual(["Dewi Anggraini"]);
    expect(await f({ kind: "INTERNAL", rank: "PNS:III/c" })).toEqual(["Bayu Santoso"]);
    expect(await f({ kind: "INTERNAL", rank: "NONE" })).toEqual(["Eka Putra"]);
    const biro = await db().workUnit.findFirstOrThrow({ where: { name: "Biro Perencanaan Sintetis" } });
    expect(await f({ kind: "INTERNAL", workUnitId: biro.id })).toEqual(["Ádi Pratama", "Bayu Santoso"]);
    expect(await f({ kind: "EXTERNAL" })).toEqual([]);
    const all = await listPersons({ kind: "INTERNAL", pageSize: 25, page: 99 });
    expect(all).toMatchObject({ total: 5, page: 1, pageCount: 1 });
  });
});

describe("referensi unit kerja & unit penyelenggara", () => {
  it("unit kerja: unik tanpa kapitalisasi/spasi; ganti nama & nonaktif; nonaktif tidak dapat dipilih", async () => {
    const a = await createWorkUnit("Biro  Umum Sintetis", actor);
    expect(a.name).toBe("Biro Umum Sintetis");
    await expectAppError(createWorkUnit("biro umum   SINTETIS", actor), "VALIDATION_FAILED", { name: /sudah ada/ });
    await updateWorkUnit(a.id, a.version, { name: "Biro Umum dan Protokol Sintetis" }, actor);
    const renamed = await db().workUnit.findUniqueOrThrow({ where: { id: a.id } });
    expect(renamed).toMatchObject({ name: "Biro Umum dan Protokol Sintetis", version: 2 });
    await updateWorkUnit(a.id, renamed.version, { isActive: false }, actor);
    expect((await searchWorkUnitOptions("umum")).map((u) => u.id)).toEqual([]);
    await expectAppError(createPerson("INTERNAL", { name: "X", nip: null, positionTitle: "Analis", workUnitId: a.id, rank: null }, actor), "VALIDATION_FAILED", { unit: /nonaktif/ });
    const actions = (await db().auditLog.findMany({ where: { entityId: a.id }, orderBy: { id: "asc" } })).map((l) => l.action);
    expect(actions).toEqual(["master.work_unit.create", "master.work_unit.update", "master.work_unit.deactivate"]);
  });

  it("unit penyelenggara: tambah, unik case-insensitive, ubah nama, urutan, nonaktif, hapus bila belum dirujuk", async () => {
    await createOrganizer({ name: "Pusat Pengembangan Sintetis", shortName: "PPS", sortOrder: 2 }, actor);
    await createOrganizer({ name: "Biro Pelatihan Sintetis", sortOrder: 1 }, actor);
    await expectAppError(createOrganizer({ name: "pusat  pengembangan SINTETIS" }, actor), "VALIDATION_FAILED", { name: /sudah ada/ });
    let list = await listOrganizers();
    expect(list.map((o) => o.name)).toEqual(["Biro Pelatihan Sintetis", "Pusat Pengembangan Sintetis"]);
    const pps = list.find((o) => o.shortName === "PPS")!;
    await updateOrganizer(pps.id, pps.version, { name: "Pusat Pengembangan Kompetensi Sintetis", sortOrder: 0 }, actor);
    list = await listOrganizers({ q: "pps" });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ name: "Pusat Pengembangan Kompetensi Sintetis", version: 2 });
    await updateOrganizer(list[0]!.id, 2, { isActive: false }, actor);
    expect((await activeOrganizerOptions()).map((o) => o.name)).toEqual(["Biro Pelatihan Sintetis"]);
    // Dirujuk kegiatan (fixture sintetis) → tidak dapat dihapus.
    await db().$executeRawUnsafe(`CREATE TABLE "test_organizer_ref" (id serial primary key, organizer_id uuid NOT NULL REFERENCES "organizer_unit"(id) ON DELETE RESTRICT)`);
    await db().$executeRawUnsafe(`INSERT INTO "test_organizer_ref"(organizer_id) VALUES ($1::uuid)`, list[0]!.id);
    await expectAppError(deleteOrganizer(list[0]!.id, 3, actor), "IN_USE");
    const biro = (await listOrganizers({ q: "biro" }))[0]!;
    await deleteOrganizer(biro.id, biro.version, actor);
    expect((await listOrganizers()).map((o) => o.name)).toEqual(["Pusat Pengembangan Kompetensi Sintetis"]);
  });
});

describe("impor Excel (DEC-094, DEC-096)", () => {
  const nip = (i: number) => synthNip(`19${70 + (i % 25)}-0${1 + (i % 9)}-1${i % 9}`, i % 1000, 1 + (Math.floor(i / 1000) % 2));

  it("alur lengkap: pratinjau tanpa commit → konfirmasi unit → commit atomik → ringkasan; data tak tercantum tidak dinonaktifkan", async () => {
    const keep = await createWorkUnit("Unit Lama Sintetis", actor);
    const untouched = await createPerson("INTERNAL", { name: "Tidak Di Berkas", nip: null, positionTitle: "Analis", workUnitId: keep.id, rank: null }, actor);
    const bytes = internalFile([
      [{ n: "1" }, "Pegawai Satu", nip(1), "III/a", "Analis", "Unit Baru Sintetis"],
      [{ n: "2" }, "Pegawai Dua", nip(2), "IX", "Operator", "unit  baru sintetis"],
      [{ n: "3" }, "Pegawai Tiga", "-", "", "Pramubakti", "Unit Lama Sintetis"],
    ]);
    const id = await previewOk("INTERNAL", bytes);
    expect(await db().person.count()).toBe(1); // belum ada commit saat unggah
    const pv = await getImportPreview(id);
    expect(pv.summary.counts).toMatchObject({ NEW: 3, ERROR: 0 });
    expect(pv.summary.newUnits).toEqual([{ name: "Unit Baru Sintetis", key: "unit baru sintetis", rows: 2 }]);
    expect(pv.summary.canCommit).toBe(false);
    await expectAppError(commitImport(id, actor), "IMPORT_BLOCKED");
    await confirmNewUnits(id, true, actor);
    const res = await commitImport(id, actor);
    expect(res).toEqual({ created: 3, updated: 0, unchanged: 0, unitsCreated: 1 });
    expect(await db().workUnit.count({ where: { nameKey: "unit baru sintetis" } })).toBe(1);
    expect((await db().person.findUniqueOrThrow({ where: { id: untouched.id } })).status).toBe("ACTIVE");
    expect(await db().importRow.count({ where: { batchId: id } })).toBe(0); // staging pribadi dihapus
    const commitLog = await db().auditLog.findFirstOrThrow({ where: { entityId: id, action: "master.import.commit" } });
    expect(commitLog.changes).toMatchObject({ created: 3, unitsCreated: 1 });
    await expectAppError(commitImport(id, actor), "IMPORT_BLOCKED"); // tidak dapat di-commit dua kali
  });

  it("impor ulang berkas yang sama: tidak ada data ganda (NIP → SAMA; tanpa NIP → kemungkinan ganda, dicocokkan eksplisit)", async () => {
    const bytes = internalFile([
      [{ n: "1" }, "Ulang Satu", nip(11), "III/b", "Analis", "Unit Ulang"],
      [{ n: "2" }, "Ulang Tanpa NIP", "0", "", "Pramubakti", "Unit Ulang"],
    ]);
    const first = await previewOk("INTERNAL", bytes);
    await confirmNewUnits(first, true, actor);
    await commitImport(first, actor);
    const second = await previewOk("INTERNAL", bytes);
    const pv = await getImportPreview(second);
    expect(pv.summary.counts).toMatchObject({ SAME: 1, POSSIBLE_DUPLICATE: 1, NEW: 0 });
    expect(pv.summary.canCommit).toBe(false);
    expect(await resolveIdenticalMatches(second, actor)).toBe(1);
    const res = await commitImport(second, actor);
    expect(res).toEqual({ created: 0, updated: 0, unchanged: 2, unitsCreated: 0 });
    expect(await db().person.count()).toBe(2);
  });

  it("satu baris GALAT menahan seluruh impor; tidak ada yang tersimpan", async () => {
    const bytes = internalFile([
      [{ n: "1" }, "Valid Satu", nip(21), "III/a", "Analis", "Unit Galat"],
      [{ n: "2" }, "Valid Dua", nip(22), "III/a", "Analis", "Unit Galat"],
      [{ n: "3" }, "NIP Kurang", nip(23).slice(0, 5), "III/a", "Analis", "Unit Galat"],
    ]);
    const id = await previewOk("INTERNAL", bytes);
    await confirmNewUnits(id, true, actor);
    const pv = await getImportPreview(id, { outcome: "PROBLEMS" });
    expect(pv.rows.map((r) => [r.rowNumber, r.outcome])).toEqual([[4, "ERROR"]]);
    expect(pv.rows[0]!.messages[0]!.text).toMatch(/terbaca 5 digit/);
    const err = await expectAppError(commitImport(id, actor), "IMPORT_BLOCKED");
    expect(err.message).toMatch(/GALAT/);
    expect(await db().person.count()).toBe(0);
    expect(await db().workUnit.count()).toBe(0);
  });

  it("NIP numerik (presisi hilang) ditolak; rumus ditolak; NIP lintas jenis → KONFLIK", async () => {
    await createPerson("EXTERNAL", { name: "Sudah Eksternal", nip: nip(31), positionTitle: "Dosen", institution: "Universitas Contoh", rank: null }, actor);
    const bytes = await excelJsWorkbook(
      [
        ["Nama", "NIP", "Golongan", "Jabatan", "Unit Kerja"],
        ["Angka NIP", Number(nip(30)), "III/a", "Analis", "Unit X"],
        ["Rumus", { formula: '"1990"&"01"', result: "199001" }, "III/a", "Analis", "Unit X"],
        ["Sudah Eksternal", nip(31), "III/a", "Analis", "Unit X"],
      ],
      { textColumns: [2] },
    );
    const id = await previewOk("INTERNAL", bytes);
    const pv = await getImportPreview(id);
    expect(pv.rows.map((r) => r.outcome)).toEqual(["ERROR", "ERROR", "CONFLICT"]);
    expect(pv.rows[0]!.messages[0]!.text).toMatch(/angka/);
    expect(pv.rows[1]!.messages[0]!.text).toMatch(/rumus/);
    expect(pv.rows[2]!.conflictType).toBe("OTHER_KIND");
    await expectAppError(resolveImportRow(id, 4, "MATCH_EXISTING", null, actor), "VALIDATION_FAILED");
  });

  it("KONFLIK nama diselesaikan eksplisit (audit) → diperbarui saat commit", async () => {
    const u = await createWorkUnit("Unit Konflik", actor);
    const p = await createPerson("INTERNAL", { name: "Nama Lama", nip: nip(41), positionTitle: "Analis", workUnitId: u.id, rank: "III/a" }, actor);
    const id = await previewOk("INTERNAL", internalFile([[{ n: "1" }, "Nama Lama, S.Kom.", nip(41), "III/b", "Analis", "Unit Konflik"]]));
    let pv = await getImportPreview(id);
    expect(pv.rows[0]).toMatchObject({ outcome: "CONFLICT", conflictType: "NAME_MISMATCH" });
    await resolveImportRow(id, 2, "MATCH_EXISTING", null, actor);
    pv = await getImportPreview(id);
    expect(pv.summary.canCommit).toBe(true);
    expect(await commitImport(id, actor)).toMatchObject({ updated: 1 });
    expect(await db().person.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ fullName: "Nama Lama, S.Kom.", rankGrade: "III/b", version: 2 });
    expect(await db().auditLog.count({ where: { entityId: id, action: "master.import.resolve" } })).toBe(1);
  });

  it("kemungkinan ganda: buat baru setelah konfirmasi; batal impor menghapus staging", async () => {
    const u = await createWorkUnit("Unit Ganda", actor);
    await createPerson("INTERNAL", { name: "Rina Contoh", nip: null, positionTitle: "Pramubakti", workUnitId: u.id, rank: null }, actor);
    const id = await previewOk("INTERNAL", internalFile([[{ n: "1" }, "Rina Contoh", "", "", "Pengemudi", "Unit Ganda"]]));
    const pv = await getImportPreview(id);
    expect(pv.rows[0]!.candidates[0]).toMatchObject({ exact: false });
    await resolveImportRow(id, 2, "CREATE_NEW", null, actor);
    expect(await commitImport(id, actor)).toMatchObject({ created: 1 });
    expect(await db().person.count({ where: { fullName: "Rina Contoh" } })).toBe(2);
    const id2 = await previewOk("INTERNAL", internalFile([[{ n: "1" }, "Batal Satu", nip(51), "", "Analis", "Unit Ganda"]]));
    await abandonImport(id2, actor);
    expect(await db().importRow.count({ where: { batchId: id2 } })).toBe(0);
    expect((await db().importBatch.findUniqueOrThrow({ where: { id: id2 } })).status).toBe("ABANDONED");
    await expectAppError(commitImport(id2, actor), "IMPORT_BLOCKED");
  });

  it("rollback: kegagalan di tengah penyimpanan membatalkan seluruh batch (termasuk unit baru)", async () => {
    await db().$executeRawUnsafe(`CREATE OR REPLACE FUNCTION test_fail_insert_fn() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.full_name = 'Pemicu Gagal' THEN RAISE EXCEPTION 'kegagalan sintetis'; END IF; RETURN NEW; END $$`);
    await db().$executeRawUnsafe(`CREATE TRIGGER test_fail_insert BEFORE INSERT ON "person" FOR EACH ROW EXECUTE FUNCTION test_fail_insert_fn()`);
    const rows = Array.from({ length: 40 }, (_, i) => [{ n: String(i + 1) }, i === 30 ? "Pemicu Gagal" : `Rollback ${i}`, nip(100 + i), "II/c", "Operator", "Unit Rollback"] as PCell[]);
    const id = await previewOk("INTERNAL", internalFile(rows));
    await confirmNewUnits(id, true, actor);
    await expect(commitImport(id, actor)).rejects.toThrow();
    expect(await db().person.count()).toBe(0);
    expect(await db().workUnit.count()).toBe(0);
    expect((await db().importBatch.findUniqueOrThrow({ where: { id } })).status).toBe("PREVIEW");
    expect(await db().auditLog.count({ where: { entityId: id, action: "master.import.commit" } })).toBe(0);
  });

  it("pratinjau kedaluwarsa: commit ditolak; pembersihan menghapus staging", async () => {
    const t0 = new Date("2026-12-02T01:00:00Z");
    const id = await previewOk("EXTERNAL", prefixedWorkbook([HEADER_EXT, ["Kedaluwarsa", "", "Konsultan", "PT Contoh", ""]]), "eks.xlsx", t0);
    expect(await db().importRow.count({ where: { batchId: id } })).toBe(1);
    const later = new Date(t0.getTime() + 61 * 60_000);
    await expectAppError(commitImport(id, actor, later), "IMPORT_EXPIRED");
    expect(await purgeExpiredImports(later)).toBe(1);
    expect(await db().importRow.count({ where: { batchId: id } })).toBe(0);
    expect((await db().importBatch.findUniqueOrThrow({ where: { id } })).status).toBe("EXPIRED");
    await expectAppError(commitImport(id, actor, later), "IMPORT_EXPIRED");
  });

  it("konflik perubahan setelah pratinjau: data master diubah → commit ditahan", async () => {
    const u = await createWorkUnit("Unit Berubah", actor);
    const p = await createPerson("INTERNAL", { name: "Berubah Sesudah", nip: nip(61), positionTitle: "Analis", workUnitId: u.id, rank: "III/a" }, actor);
    const id = await previewOk("INTERNAL", internalFile([[{ n: "1" }, "Berubah Sesudah", nip(61), "III/b", "Analis", "Unit Berubah"], [{ n: "2" }, "Baru Saja", nip(62), "III/a", "Analis", "Unit Berubah"]]));
    expect((await getImportPreview(id)).summary.counts).toMatchObject({ CHANGED: 1, NEW: 1 });
    await updatePerson(p.id, p.version, { name: "Berubah Sesudah", nip: nip(61), positionTitle: "Analis Ahli Muda", workUnitId: u.id, rank: "III/a" }, actor);
    const err = await expectAppError(commitImport(id, actor), "IMPORT_BLOCKED");
    expect(err.message).toMatch(/berubah setelah pratinjau/);
    expect(await db().person.count({ where: { fullName: "Baru Saja" } })).toBe(0);
  });

  it("validasi berkas: ekstensi, format aktual, ukuran, header hilang/ambigu, multi-sheet", async () => {
    await expectAppError(previewImport({ kind: "INTERNAL", fileName: "a.csv", bytes: Buffer.from("a,b") }, actor), "UNSUPPORTED_FILE");
    await expectAppError(previewImport({ kind: "INTERNAL", fileName: "a.xlsx", bytes: Buffer.from("bukan zip") }, actor), "UNSUPPORTED_FILE");
    await expectAppError(previewImport({ kind: "INTERNAL", fileName: "a.xlsx", bytes: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 1, 2, 3]) }, actor), "UNSUPPORTED_FILE");
    await expectAppError(previewImport({ kind: "INTERNAL", fileName: "a.xlsx", bytes: Buffer.alloc(5 * 1024 * 1024 + 1, 0x50) }, actor), "PAYLOAD_TOO_LARGE");
    await expectAppError(previewImport({ kind: "INTERNAL", fileName: "a.xlsx", bytes: prefixedWorkbook([["Nama", "Jabatan", "Unit Kerja"], ["A", "B", "C"]]) }, actor), "VALIDATION_FAILED");
    const amb = await previewImport({ kind: "INTERNAL", fileName: "a.xlsx", bytes: prefixedWorkbook([["Nama", "NIP", "Golongan", "Jabatan", "Unit Kerja", "Satuan Kerja"], ["A", "", "", "B", "C", "D"]]) }, actor);
    expect(amb).toMatchObject({ status: "NEEDS_MAPPING", ambiguous: { unit: [5, 6] } });
    const chosen = await previewImport({ kind: "INTERNAL", fileName: "a.xlsx", bytes: prefixedWorkbook([["Nama", "NIP", "Golongan", "Jabatan", "Unit Kerja", "Satuan Kerja"], ["A", "", "", "B", "C", "D"]]), mapping: { unit: 6 } }, actor);
    expect(chosen.status).toBe("PREVIEW");
    const multi = await previewImport(
      { kind: "INTERNAL", fileName: "a.xlsx", bytes: prefixedWorkbook([HEADER_INT, [{ n: "1" }, "A", "", "", "B", "C"]], { extraSheets: [{ name: "Salinan", rows: [HEADER_INT] }] }) },
      actor,
    );
    expect(multi).toEqual({ status: "NEEDS_SHEET", sheets: ["Data Pegawai", "Salinan"] });
  });

  it("10.000 baris sintetis: pratinjau & commit berhasil; daftar < 1 detik (benchmark lokal)", { timeout: 300_000 }, async () => {
    const units = Array.from({ length: 90 }, (_, i) => `Unit Sintetis ${String(i + 1).padStart(2, "0")}`);
    const grades = ["IV/e", "IV/c", "IV/a", "III/d", "III/b", "III/a", "II/c", "V", "IX", "VII", ""];
    const titles = ["Kepala Biro Sintetis", "Kepala Bagian Sintetis", "Kepala Subbagian Sintetis", "Analis Kebijakan Ahli Muda", "Pranata Komputer Ahli Pertama", "Pengadministrasi Perkantoran", "Operator Layanan Operasional"];
    const rows: PCell[][] = Array.from({ length: 10_000 }, (_, i) => [
      { n: String(i + 1) },
      `Pegawai Sintetis ${String(i).padStart(5, "0")}`,
      i % 50 === 49 ? "" : `${String(1960 + (i % 40))}${String(1 + (i % 12)).padStart(2, "0")}${String(1 + (i % 28)).padStart(2, "0")}209901${1 + (i % 2)}${String(i % 1000).padStart(3, "0")}`.slice(0, 18),
      grades[i % grades.length]!,
      titles[i % titles.length]!,
      units[i % units.length]!,
    ]);
    // Pastikan NIP unik (kombinasi tanggal + urut berbeda untuk setiap i).
    const nips = rows.map((r) => r[2] as string).filter(Boolean);
    expect(new Set(nips).size).toBe(nips.length);
    const bytes = internalFile(rows);
    const t1 = Date.now();
    const id = await previewOk("INTERNAL", bytes, "sepuluh-ribu.xlsx");
    const previewMs = Date.now() - t1;
    const pv = await getImportPreview(id);
    expect(pv.summary.totalRows).toBe(10_000);
    expect(pv.summary.counts.NEW).toBe(10_000);
    await confirmNewUnits(id, true, actor);
    const t2 = Date.now();
    const res = await commitImport(id, actor);
    const commitMs = Date.now() - t2;
    expect(res).toMatchObject({ created: 10_000, unitsCreated: 90 });
    const timings: Record<string, number> = {};
    for (const [label, q] of [
      ["default p1", { kind: "INTERNAL" as const }],
      ["default p200", { kind: "INTERNAL" as const, page: 200, pageSize: 50 }],
      ["cari nama", { kind: "INTERNAL" as const, q: "sintetis 0999" }],
      ["cari unit", { kind: "INTERNAL" as const, q: "unit sintetis 45" }],
      ["filter gol+tingkat", { kind: "INTERNAL" as const, rank: "PNS:IV/e", level: "NON_ESELON" as const }],
      ["urut nama p100", { kind: "INTERNAL" as const, sort: "name" as const, page: 100, pageSize: 100 }],
    ] as const) {
      const t = Date.now();
      const r = await listPersons(q);
      timings[label] = Date.now() - t;
      expect(r.items.length).toBeGreaterThan(0);
      expect(timings[label]).toBeLessThan(1000);
    }
    // Paritas urutan halaman pertama dengan komparator.
    const first = await listPersons({ kind: "INTERNAL", pageSize: 100 });
    const sample = await db().person.findMany({ select: { id: true, fullName: true, nip: true, kind: true, positionTitle: true, positionLevel: true, rankGrade: true } });
    const expected = sample
      .map((p) => ({ id: p.id, name: p.fullName, nip: p.nip, kind: p.kind, positionTitle: p.positionTitle, positionLevel: p.positionLevel, rankGrade: p.rankGrade }))
      .sort(compareAdministrative)
      .slice(0, 100)
      .map((p) => p.id);
    expect(first.items.map((p) => p.id)).toEqual(expected);
    const dir = path.join(process.cwd(), "var", "test-artifacts", "benchmark");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      path.join(dir, "m2-master-10000.json"),
      JSON.stringify({ rows: 10_000, bytes: bytes.length, previewMs, commitMs, listMs: timings, node: process.version, platform: `${os.platform()} ${os.release()}`, cpu: os.cpus()[0]?.model, cpus: os.cpus().length, at: new Date().toISOString() }, null, 2),
    );
  });
});
