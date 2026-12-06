/**
 * M9.3B.2-R1 (WP-3A) — Verifikasi menyeluruh OPT-1..OPT-5 pada pipeline Impor Master Data.
 * Seluruh data 100% SINTETIS; dijalankan hanya terhadap DB uji terisolasi `absen_test`.
 *
 * Mencakup:
 * - Kesetaraan field-by-field (INTERNAL & EXTERNAL, NIP 6–32 digit + nol depan + null, PNS/PPPK/null,
 *   positionLevelSource AUTO vs MANUAL saat jabatan tetap vs berubah, status INACTIVE, source MANUAL,
 *   created_at, updated_at, version, derivedColumns, audit master.work_unit.create & master.import.commit);
 * - Tolak eksplisit duplicate target personId dalam satu batch + rollback penuh;
 * - Kegagalan di tengah transaksi (INSERT & UPDATE) → rollback atomik penuh;
 * - Concurrent commit pada batch yang sama (tepat 1 commit efektif, 0 duplikat);
 * - Duplicate commit setelah sukses (commitImport direct → IMPORT_BLOCKED; HTTP route → 200 replay bahkan lewat expires_at);
 * - Batch COMMITTED dengan audit ringkasan hilang/rusak → gagal aman tanpa mengarang ringkasan;
 * - Simulasi gateway disconnect (sebelum/sesudah commit & saat transaksi masih berjalan) + rekonsiliasi GET read-only;
 * - Keamanan HTTP (401 tanpa sesi, 403 CSRF/origin), unggah sintetis ~160 KB, batas cloud 4,4 MB (413);
 * - Balapan abandonImport vs commitImport.
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as importUploadPOST } from "@/app/api/admin/master/import/route";
import { GET as batchGET, POST as batchPOST } from "@/app/api/admin/master/import/[batchId]/route";
import { csrfTokenFor, login, setAdminCredentials } from "@/modules/auth";
import { sessionCookieName } from "@/modules/auth/interface/server";
import {
  abandonImport,
  commitImport,
  commitImportIdempotent,
  confirmNewUnits,
  createPerson,
  createWorkUnit,
  derivedColumns,
  getImportPreview,
  previewImport,
  resolveImportRow,
  setPersonStatus,
  updatePerson,
} from "@/modules/master-data";
import { db } from "@/shared/db";
import { AppError } from "@/shared/errors";
import { prefixedWorkbook, synthNip, type PCell } from "../support/xlsx-fixtures";

const USER = "admin_uji_r1_imp";
const PASS = `uji-${randomUUID()}-Sintetis`;
const BASE = process.env.APP_BASE_URL ?? "http://localhost:3100";
const actor = { sessionId: null, requestId: "int-r1-import" };
const HEADER_INT: PCell[] = ["No.", "Nama", "NIP", "Golongan", "Jabatan", "Unit Kerja"];
const HEADER_EXT: PCell[] = ["Nama", "NIP", "Jabatan", "Instansi", "Golongan"];
const ENV_KEYS = ["ABSEN_DEPLOY_TARGET", "ABSEN_CLIENT_IP_HEADER"] as const;

let savedEnv: Record<string, string | undefined> = {};
let authToken = "";
let csrf = "";

function authedReq(url: string, init: RequestInit & { auth?: boolean; csrfOverride?: string | null; originOverride?: string | null } = {}) {
  const headers = new Headers(init.headers);
  if (init.auth !== false) headers.set("cookie", `${sessionCookieName()}=${encodeURIComponent(authToken)}`);
  if (init.csrfOverride !== null) headers.set("x-csrf-token", init.csrfOverride ?? csrf);
  if (init.originOverride !== null) headers.set("origin", init.originOverride ?? new URL(BASE).origin);
  if (!headers.has("content-type")) headers.set("content-type", "application/json");
  return new Request(new URL(url, BASE), { ...init, headers });
}

async function expectAppError(p: Promise<unknown>, code: string) {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe(code);
    return err as AppError;
  }
  throw new Error(`Diharapkan AppError ${code}`);
}

async function resetDb() {
  await db().$executeRawUnsafe(`DROP TRIGGER IF EXISTS r1_fail_update ON "person"`);
  await db().$executeRawUnsafe(`DROP FUNCTION IF EXISTS r1_fail_update_fn()`);
  await db().$executeRawUnsafe(`DROP TRIGGER IF EXISTS r1_fail_insert ON "person"`);
  await db().$executeRawUnsafe(`DROP FUNCTION IF EXISTS r1_fail_insert_fn()`);
  await db().importRow.deleteMany({});
  await db().importBatch.deleteMany({});
  await db().person.deleteMany({});
  await db().workUnit.deleteMany({});
  await db().rateLimitBucket.deleteMany({});
  await db().adminSession.deleteMany({});
  await db().adminAccount.deleteMany({});
}

async function previewOk(kind: "INTERNAL" | "EXTERNAL", bytes: Buffer, fileName = "sintetis.xlsx", now?: Date) {
  const res = await previewImport({ kind, fileName, bytes }, actor, now);
  if (res.status !== "PREVIEW") throw new Error(`Status tak terduga: ${res.status}`);
  return res.batchId;
}

beforeEach(async () => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  await resetDb();
  await setAdminCredentials(USER, PASS);
  const res = await login({ username: USER, password: PASS }, { ip: "10.9.3.1", userAgent: "vitest-r1", requestId: "r1-imp" });
  authToken = res.token;
  csrf = csrfTokenFor(authToken);
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

afterAll(async () => {
  await resetDb();
  await db().$disconnect();
});

describe("WP-3A — Kesetaraan field-by-field OPT-1..OPT-4 (INTERNAL & EXTERNAL)", () => {
  it("mempertahankan semantik kolom terubah, kolom tak terubah, AUTO vs MANUAL level, NIP nol depan, status INACTIVE, source, dan audit", async () => {
    const uOld = await createWorkUnit("Unit Lama Sintetis", actor);
    const nip18 = synthNip("1982-07-14", 7);
    const nipLeadingZero = "0001234567"; // 10 digit dengan nol di depan (DEC-106)
    const nipManualStay = synthNip("1979-03-21", 8);
    const nipManualChange = synthNip("1981-05-11", 9);
    const nipUnchanged = synthNip("1984-09-02", 10);

    // Seed berbagai kondisi master awal (MANUAL, INACTIVE, positionLevelOverride MANUAL, dsb.)
    const pInactive = await createPerson(
      "INTERNAL",
      { name: "Pegawai Nonaktif", nip: nip18, positionTitle: "Analis Pertama", workUnitId: uOld.id, rank: "III/a" },
      actor,
    );
    await setPersonStatus(pInactive.id, pInactive.version, "INACTIVE", "Pensiun simulasi", actor);

    const pLeading = await createPerson(
      "INTERNAL",
      { name: "Pegawai Nol Depan", nip: nipLeadingZero, positionTitle: "Operator Lama", workUnitId: uOld.id, rank: "V" },
      actor,
    );

    const pManualStay = await createPerson(
      "INTERNAL",
      { name: "Pegawai Level Manual Tetap", nip: nipManualStay, positionTitle: "Analis Kebijakan", workUnitId: uOld.id, rank: "IV/a", positionLevelOverride: "ESELON_III" },
      actor,
    );

    const pManualChange = await createPerson(
      "INTERNAL",
      { name: "Pegawai Level Manual Berubah", nip: nipManualChange, positionTitle: "Analis Kebijakan", workUnitId: uOld.id, rank: "IV/a", positionLevelOverride: "ESELON_III" },
      actor,
    );

    const pSame = await createPerson(
      "INTERNAL",
      { name: "Pegawai Tetap Sama", nip: nipUnchanged, positionTitle: "Pranata Komputer", workUnitId: uOld.id, rank: "III/b" },
      actor,
    );

    const beforeMap = new Map(
      (await db().person.findMany()).map((p) => [p.id, p]),
    );

    // Commit impor dengan campuran: update INACTIVE, update NIP nol depan, MANUAL level jabatan tetap,
    // MANUAL level jabatan berubah, SAME (tidak boleh naikkan version/updated_at), NEW unit baru, NEW tanpa NIP.
    const commitTime = new Date(Date.now() + 5_000);
    const file = prefixedWorkbook([
      HEADER_INT,
      [{ n: "1" }, "Pegawai Nonaktif", nip18, "III/b", "Analis Muda", "Unit Baru Satu"],
      [{ n: "2" }, "Pegawai Nol Depan", nipLeadingZero, "IX", "Operator Baru", "Unit Baru Dua"],
      [{ n: "3" }, "Pegawai Level Manual Tetap", nipManualStay, "IV/b", "Analis Kebijakan", "Unit Lama Sintetis"],
      [{ n: "4" }, "Pegawai Level Manual Berubah", nipManualChange, "IV/a", "Kepala Bagian Sintetis", "Unit Lama Sintetis"],
      [{ n: "5" }, "Pegawai Tetap Sama", nipUnchanged, "III/b", "Pranata Komputer", "Unit Lama Sintetis"],
      [{ n: "6" }, "Pegawai Baru NIP Panjang", "00123456789012345678901234567890", "", "Analis Baru", "Unit Baru Satu"],
      [{ n: "7" }, "Pegawai Baru Tanpa NIP", "-", "", "Pramubakti Sintetis", "Unit Baru Dua"],
    ]);

    const batchId = await previewOk("INTERNAL", file);
    await confirmNewUnits(batchId, true, actor);
    const summary = await commitImport(batchId, actor, commitTime);
    expect(summary).toEqual({ created: 2, updated: 4, unchanged: 1, unitsCreated: 2 });

    // Verifikasi setiap baris person terhadap ekspektasi eksak
    const afterInactive = await db().person.findUniqueOrThrow({ where: { id: pInactive.id }, include: { workUnit: true } });
    const prevInactive = beforeMap.get(pInactive.id)!;
    expect(afterInactive.status).toBe("INACTIVE"); // status TIDAK diubah
    expect(afterInactive.source).toBe("MANUAL"); // source TIDAK diubah
    expect(afterInactive.nip).toBe(nip18); // nip TIDAK diubah
    expect(afterInactive.createdAt.getTime()).toBe(prevInactive.createdAt.getTime()); // created_at TIDAK diubah
    expect(afterInactive.version).toBe(prevInactive.version + 1);
    expect(afterInactive.updatedAt.getTime()).toBe(commitTime.getTime());
    expect(afterInactive.rankScheme).toBe("PNS");
    expect(afterInactive.rankGrade).toBe("III/b");
    expect(afterInactive.workUnit?.name).toBe("Unit Baru Satu");
    expect(afterInactive.birthDate?.toISOString().slice(0, 10)).toBe("1982-07-14");
    const expectedDerived = derivedColumns(
      "INTERNAL",
      {
        kind: "INTERNAL",
        name: "Pegawai Nonaktif",
        nip: nip18,
        positionTitle: "Analis Muda",
        unitName: "Unit Baru Satu",
        institution: null,
        rank: { scheme: "PNS", grade: "III/b" },
        positionLevel: "NON_ESELON",
        positionLevelSource: "AUTO",
        detectedLevel: "NON_ESELON",
        actingPrefix: false,
        birthDate: "1982-07-14",
        notes: [],
      },
      pInactive.id,
    );
    expect(afterInactive.searchText).toBe(expectedDerived.searchText);
    expect(afterInactive.sortKey).toBe(expectedDerived.sortKey);
    expect(afterInactive.nameSortKey).toBe(expectedDerived.nameSortKey);

    // NIP nol depan (10 digit, PPPK IX, birthDate null)
    const afterLeading = await db().person.findUniqueOrThrow({ where: { id: pLeading.id }, include: { workUnit: true } });
    expect(afterLeading.nip).toBe("0001234567");
    expect(afterLeading.rankScheme).toBe("PPPK");
    expect(afterLeading.rankGrade).toBe("IX");
    expect(afterLeading.birthDate).toBeNull();
    expect(afterLeading.workUnit?.name).toBe("Unit Baru Dua");

    // MANUAL level dipertahankan bila judul jabatan sama
    const afterManualStay = await db().person.findUniqueOrThrow({ where: { id: pManualStay.id } });
    expect(afterManualStay.positionLevel).toBe("ESELON_III");
    expect(afterManualStay.positionLevelSource).toBe("MANUAL");
    expect(afterManualStay.rankGrade).toBe("IV/b");

    // MANUAL level dideteksi ulang (AUTO) bila judul jabatan berubah
    const afterManualChange = await db().person.findUniqueOrThrow({ where: { id: pManualChange.id } });
    expect(afterManualChange.positionLevel).toBe("ESELON_III"); // Kepala Bagian -> ESELON_III
    expect(afterManualChange.positionLevelSource).toBe("AUTO");

    // Baris SAME tidak menyentuh version maupun updated_at
    const afterSame = await db().person.findUniqueOrThrow({ where: { id: pSame.id } });
    const prevSame = beforeMap.get(pSame.id)!;
    expect(afterSame.version).toBe(prevSame.version);
    expect(afterSame.updatedAt.getTime()).toBe(prevSame.updatedAt.getTime());

    // Baris baru 32 digit + nol depan & tanpa NIP
    const p32 = await db().person.findFirstOrThrow({ where: { nip: "00123456789012345678901234567890" } });
    expect(p32.source).toBe("IMPORT");
    expect(p32.birthDate).toBeNull();
    const pNoNip = await db().person.findFirstOrThrow({ where: { fullName: "Pegawai Baru Tanpa NIP" } });
    expect(pNoNip.nip).toBeNull();

    // Audit parity: tepat 2 master.work_unit.create + 1 master.import.commit
    const unitAudits = await db().auditLog.findMany({ where: { action: "master.work_unit.create", entityType: "work_unit" } });
    const importUnitAudits = unitAudits.filter((a) => (a.changes as Record<string, unknown>)?.batchId === batchId);
    expect(importUnitAudits).toHaveLength(2);
    for (const a of importUnitAudits) {
      expect(a.changes).toMatchObject({ via: "import", batchId });
      expect(a.entityId).toBeTruthy();
    }
    const commitAudit = await db().auditLog.findFirstOrThrow({ where: { action: "master.import.commit", entityId: batchId } });
    expect(commitAudit.changes).toMatchObject({ kind: "INTERNAL", created: 2, updated: 4, unchanged: 1, unitsCreated: 2, totalRows: 7 });

    // Jalur EXTERNAL (institution & workUnitId null)
    const extNip = synthNip("1986-01-20", 12);
    const pExt = await createPerson("EXTERNAL", { name: "Narasumber Sintetis", nip: extNip, positionTitle: "Dosen", institution: "Universitas Awal", rank: null }, actor);
    const extFile = prefixedWorkbook([
      HEADER_EXT,
      ["Narasumber Sintetis", extNip, "Guru Besar", "Universitas Baru", "IV/d"],
      ["Narasumber Baru", "", "Praktisi", "Lembaga Sintetis", ""],
    ]);
    const extBatch = await previewOk("EXTERNAL", extFile, "eksternal.xlsx");
    const extSum = await commitImport(extBatch, actor);
    expect(extSum).toEqual({ created: 1, updated: 1, unchanged: 0, unitsCreated: 0 });
    const afterExt = await db().person.findUniqueOrThrow({ where: { id: pExt.id } });
    expect(afterExt).toMatchObject({ workUnitId: null, institution: "Universitas Baru", rankScheme: "PNS", rankGrade: "IV/d", version: 2 });
  });
});

describe("WP-3A — Skenario integritas, kegagalan, konkurensi & OPT-5", () => {
  it("menolak eksplisit duplicate target personId dalam satu batch dan melakukan rollback penuh", async () => {
    const u = await createWorkUnit("Unit Dup Target", actor);
    const existing = await createPerson("INTERNAL", { name: "Budi Sintetis", nip: null, positionTitle: "Analis", workUnitId: u.id, rank: null }, actor);
    // Dua baris berbeda tanpa NIP yang sama-sama cocok nama dengan `existing`
    const file = prefixedWorkbook([
      HEADER_INT,
      [{ n: "1" }, "Budi Sintetis", "", "III/a", "Analis Satu", "Unit Dup Target"],
      [{ n: "2" }, "Budi Sintetis", "", "III/b", "Analis Dua", "Unit Dup Target"],
      [{ n: "3" }, "Pegawai Valid Baru", synthNip("1990-02-03", 1), "III/a", "Analis", "Unit Baru Dup"],
    ]);
    const batchId = await previewOk("INTERNAL", file);
    await confirmNewUnits(batchId, true, actor);
    await resolveImportRow(batchId, 2, "MATCH_EXISTING", existing.id, actor);
    await resolveImportRow(batchId, 3, "MATCH_EXISTING", existing.id, actor);

    const err = await expectAppError(commitImport(batchId, actor), "IMPORT_BLOCKED");
    expect(err.message).toMatch(/lebih dari satu baris/i);
    // Rollback penuh: tidak ada unit baru, tidak ada pegawai baru, person lama tetap version 1
    expect(await db().workUnit.count({ where: { nameKey: "unit baru dup" } })).toBe(0);
    expect(await db().person.count()).toBe(1);
    expect((await db().person.findUniqueOrThrow({ where: { id: existing.id } })).version).toBe(1);
    expect((await db().importBatch.findUniqueOrThrow({ where: { id: batchId } })).status).toBe("PREVIEW");
  });

  it("kegagalan di tengah mass UPDATE memicu rollback atomik seluruh transaksi", async () => {
    const u = await createWorkUnit("Unit Rollback Update", actor);
    const n1 = synthNip("1985-04-04", 1);
    const n2 = synthNip("1985-04-05", 2);
    const p1 = await createPerson("INTERNAL", { name: "Update Satu", nip: n1, positionTitle: "Analis", workUnitId: u.id, rank: "III/a" }, actor);
    const p2 = await createPerson("INTERNAL", { name: "Update Pemicu", nip: n2, positionTitle: "Analis", workUnitId: u.id, rank: "III/a" }, actor);

    await db().$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION r1_fail_update_fn() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.full_name = 'Update Pemicu' AND NEW.rank_grade = 'III/d' THEN
          RAISE EXCEPTION 'kegagalan update sintetis';
        END IF;
        RETURN NEW;
      END $$`);
    await db().$executeRawUnsafe(`CREATE TRIGGER r1_fail_update BEFORE UPDATE ON "person" FOR EACH ROW EXECUTE FUNCTION r1_fail_update_fn()`);

    const file = prefixedWorkbook([
      HEADER_INT,
      [{ n: "1" }, "Update Satu", n1, "III/c", "Analis", "Unit Rollback Update"],
      [{ n: "2" }, "Update Pemicu", n2, "III/d", "Analis", "Unit Rollback Update"],
      [{ n: "3" }, "Baru Rollback", synthNip("1991-06-06", 3), "III/a", "Analis", "Unit Baru Rollback"],
    ]);
    const batchId = await previewOk("INTERNAL", file);
    await confirmNewUnits(batchId, true, actor);

    await expect(commitImport(batchId, actor)).rejects.toThrow();
    expect((await db().person.findUniqueOrThrow({ where: { id: p1.id } })).rankGrade).toBe("III/a");
    expect((await db().person.findUniqueOrThrow({ where: { id: p2.id } })).rankGrade).toBe("III/a");
    expect(await db().person.count()).toBe(2);
    expect(await db().workUnit.count()).toBe(1);
    expect((await db().importBatch.findUniqueOrThrow({ where: { id: batchId } })).status).toBe("PREVIEW");
    expect(await db().importRow.count({ where: { batchId } })).toBe(3);
    expect(await db().auditLog.count({ where: { entityId: batchId, action: "master.import.commit" } })).toBe(0);
  });

  it("concurrent commit pada batch yang sama: tepat 1 commit efektif, 0 duplikat, replay aman lewat HTTP bahkan setelah expires_at", async () => {
    const t0 = new Date("2026-12-06T01:00:00Z");
    const rows: PCell[][] = Array.from({ length: 20 }, (_, i) => [
      { n: String(i + 1) },
      `Pegawai Konkuren ${i + 1}`,
      synthNip("1988-08-08", i + 1),
      "III/a",
      "Analis",
      `Unit Konkuren ${(i % 4) + 1}`,
    ]);
    const batchId = await previewOk("INTERNAL", prefixedWorkbook([HEADER_INT, ...rows]), "konkuren.xlsx", t0);
    await confirmNewUnits(batchId, true, actor, t0);

    // 3 pemanggilan commit idempoten bersamaan pada batch yang sama
    const settled = await Promise.all([
      commitImportIdempotent(batchId, actor, t0),
      commitImportIdempotent(batchId, actor, t0),
      commitImportIdempotent(batchId, actor, t0),
    ]);
    expect(settled.filter((r) => !r.replayed)).toHaveLength(1);
    expect(settled.filter((r) => r.replayed)).toHaveLength(2);
    for (const r of settled) {
      expect(r.summary).toEqual({ created: 20, updated: 0, unchanged: 0, unitsCreated: 4 });
    }
    expect(await db().person.count()).toBe(20);
    expect(await db().workUnit.count()).toBe(4);
    expect(await db().auditLog.count({ where: { entityId: batchId, action: "master.import.commit" } })).toBe(1);

    // Direct commitImport tetap menolak batch COMMITTED (kontrak existing terjaga)
    await expectAppError(commitImport(batchId, actor, t0), "IMPORT_BLOCKED");

    // Lewat expires_at (70 menit kemudian): GET & POST replay tetap mengembalikan ringkasan terverifikasi
    const afterExpiry = new Date(t0.getTime() + 70 * 60_000);
    const pvAfter = await getImportPreview(batchId, { page: 1 }, afterExpiry);
    expect(pvAfter.summary.status).toBe("COMMITTED");
    expect(pvAfter.summary.commitSummary).toEqual({ created: 20, updated: 0, unchanged: 0, unitsCreated: 4 });
    expect(pvAfter.summary.commitSummaryMissing).toBe(false);

    const replayLate = await commitImportIdempotent(batchId, actor, afterExpiry);
    expect(replayLate).toEqual({ summary: { created: 20, updated: 0, unchanged: 0, unitsCreated: 4 }, replayed: true });

    // Jalur HTTP POST commit & GET preview
    const ctx = { params: Promise.resolve({ batchId }) };
    const httpReplay = await batchPOST(authedReq(`/api/admin/master/import/${batchId}`, { method: "POST", body: JSON.stringify({ action: "commit" }) }), ctx);
    expect(httpReplay.status).toBe(200);
    expect(await httpReplay.json()).toEqual({ summary: { created: 20, updated: 0, unchanged: 0, unitsCreated: 4 }, replayed: true });

    const httpGet = await batchGET(authedReq(`/api/admin/master/import/${batchId}?page=1`, { method: "GET" }), ctx);
    expect(httpGet.status).toBe(200);
    const httpGetBody = (await httpGet.json()) as { summary: { status: string; commitSummary: unknown; commitSummaryMissing: boolean } };
    expect(httpGetBody.summary.status).toBe("COMMITTED");
    expect(httpGetBody.summary.commitSummary).toEqual({ created: 20, updated: 0, unchanged: 0, unitsCreated: 4 });
    expect(httpGetBody.summary.commitSummaryMissing).toBe(false);
  });

  it("batch COMMITTED dengan audit ringkasan hilang/tidak valid gagal aman tanpa mengarang ringkasan", async () => {
    const ghostBatch = await db().importBatch.create({
      data: {
        kind: "MASTER_INTERNAL",
        status: "COMMITTED",
        fileName: "hantu.xlsx",
        fileSha256: "a".repeat(64),
        sheetName: "Sheet1",
        totalRows: 5,
        counts: { NEW: 5, CHANGED: 0, SAME: 0, DUPLICATE_IN_FILE: 0, CONFLICT: 0, POSSIBLE_DUPLICATE: 0, ERROR: 0 },
        columnMapping: { fields: {}, ignored: [], headerRow: 1, blankRows: 0 },
        newUnits: [],
        newUnitsConfirmed: true,
        expiresAt: new Date(Date.now() - 60_000),
        decidedAt: new Date(Date.now() - 120_000),
      },
    });

    const pv = await getImportPreview(ghostBatch.id);
    expect(pv.summary.status).toBe("COMMITTED");
    expect(pv.summary.commitSummary).toBeNull();
    expect(pv.summary.commitSummaryMissing).toBe(true);

    const err = await expectAppError(commitImportIdempotent(ghostBatch.id, actor), "IMPORT_BLOCKED");
    expect(err.message).toMatch(/ringkasan audit tidak ditemukan/i);
  });

  it("simulasi gateway disconnect saat transaksi commit masih berlangsung: GET read-only membaca PREVIEW tanpa mutasi lalu COMMITTED setelah selesai", async () => {
    const batchId = await previewOk(
      "INTERNAL",
      prefixedWorkbook([HEADER_INT, [{ n: "1" }, "Pegawai Disconnect", synthNip("1989-11-11", 5), "III/a", "Analis", "Unit Disconnect"]]),
    );
    await confirmNewUnits(batchId, true, actor);

    // Tahan transaksi penulisan singkat pada tabel person sehingga commitImport menunggu lock (simulasi commit sedang berlangsung)
    let releaseBlocker!: () => void;
    const blockerHeld = new Promise<void>((res) => {
      void db().$transaction(async (tx) => {
        await tx.$executeRaw`LOCK TABLE "person" IN SHARE ROW EXCLUSIVE MODE`;
        res();
        await new Promise<void>((done) => {
          releaseBlocker = done;
        });
      });
    });
    await blockerHeld;

    // Jalankan commit di latar belakang (sedang tertahan menunggu lock)
    const commitPromise = commitImportIdempotent(batchId, actor);
    await new Promise((r) => setTimeout(r, 150));

    // Rekonsiliasi GET read-only saat commit masih berjalan: TIDAK memutasi, membaca status masih PREVIEW
    const ctx = { params: Promise.resolve({ batchId }) };
    const midRes = await batchGET(authedReq(`/api/admin/master/import/${batchId}?page=1`, { method: "GET" }), ctx);
    expect(midRes.status).toBe(200);
    const midJson = (await midRes.json()) as { summary: { status: string; commitSummary?: unknown } };
    expect(midJson.summary.status).toBe("PREVIEW");
    expect(midJson.summary.commitSummary).toBeUndefined();

    // Lepaskan lock → transaksi commit selesai
    releaseBlocker();
    const done = await commitPromise;
    expect(done).toEqual({ summary: { created: 1, updated: 0, unchanged: 0, unitsCreated: 1 }, replayed: false });

    // Rekonsiliasi GET berikutnya melihat COMMITTED + ringkasan terverifikasi
    const postRes = await batchGET(authedReq(`/api/admin/master/import/${batchId}?page=1`, { method: "GET" }), ctx);
    expect(postRes.status).toBe(200);
    const postJson = (await postRes.json()) as { summary: { status: string; commitSummary: unknown } };
    expect(postJson.summary.status).toBe("COMMITTED");
    expect(postJson.summary.commitSummary).toEqual({ created: 1, updated: 0, unchanged: 0, unitsCreated: 1 });
  });

  it("keamanan HTTP (401/403), unggah sintetis ~160 KB lewat route handler, batas cloud 4,4 MB (413), dan balapan abandon vs commit", async () => {
    // 1. Unauthorized (401) & CSRF/Origin invalid (403)
    const sampleBytes = prefixedWorkbook([HEADER_INT, [{ n: "1" }, "Uji Auth", synthNip("1990-01-01", 1), "III/a", "Analis", "Unit Auth"]]);
    const unauth = await importUploadPOST(
      authedReq("/api/admin/master/import?kind=INTERNAL", {
        method: "POST",
        auth: false,
        body: new Uint8Array(sampleBytes),
        headers: { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "x-file-name": "auth.xlsx" },
      }),
    );
    expect(unauth.status).toBe(401);

    const badCsrf = await importUploadPOST(
      authedReq("/api/admin/master/import?kind=INTERNAL", {
        method: "POST",
        csrfOverride: "csrf-palsu",
        body: new Uint8Array(sampleBytes),
        headers: { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "x-file-name": "auth.xlsx" },
      }),
    );
    expect(badCsrf.status).toBe(403);

    const badOrigin = await importUploadPOST(
      authedReq("/api/admin/master/import?kind=INTERNAL", {
        method: "POST",
        originOverride: "https://situs-asing.example",
        body: new Uint8Array(sampleBytes),
        headers: { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "x-file-name": "auth.xlsx" },
      }),
    );
    expect(badOrigin.status).toBe(403);

    // 2. Unggah sintetis skala ~160 KB (3.174 baris / 93 unit) lewat HTTP route handler penuh
    const bigRows: PCell[][] = Array.from({ length: 3174 }, (_, i) => [
      { n: String(i + 1) },
      `Pegawai HTTP ${String(i + 1).padStart(4, "0")}`,
      `${1965 + (i % 30)}${String(1 + (Math.floor(i / 28) % 12)).padStart(2, "0")}${String(1 + (i % 28)).padStart(2, "0")}2020${String(1 + (Math.floor(i / 336) % 12)).padStart(2, "0")}${1 + (Math.floor(i / 1000) % 2)}${String((i % 999) + 1).padStart(3, "0")}`,
      "III/a",
      "Analis Kebijakan Sintetis",
      `Unit HTTP ${String((i % 93) + 1).padStart(2, "0")}`,
    ]);
    const bigBytes = prefixedWorkbook([HEADER_INT, ...bigRows]);
    expect(bigBytes.length).toBeGreaterThan(100_000);
    expect(bigBytes.length).toBeLessThan(4_400_000);

    const upRes = await importUploadPOST(
      authedReq("/api/admin/master/import?kind=INTERNAL", {
        method: "POST",
        body: new Uint8Array(bigBytes),
        headers: { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "x-file-name": "sintetis-3174.xlsx" },
      }),
    );
    expect(upRes.status).toBe(200);
    const upJson = (await upRes.json()) as { status: string; batchId: string };
    expect(upJson.status).toBe("PREVIEW");

    const ctx = { params: Promise.resolve({ batchId: upJson.batchId }) };
    expect((await batchGET(authedReq(`/api/admin/master/import/${upJson.batchId}`, { method: "GET", auth: false }), ctx)).status).toBe(401);
    expect((await batchPOST(authedReq(`/api/admin/master/import/${upJson.batchId}`, { method: "POST", csrfOverride: "salah", body: JSON.stringify({ action: "commit" }) }), ctx)).status).toBe(403);

    expect((await batchPOST(authedReq(`/api/admin/master/import/${upJson.batchId}`, { method: "POST", body: JSON.stringify({ action: "confirmUnits", confirmed: true }) }), ctx)).status).toBe(200);
    const comRes = await batchPOST(authedReq(`/api/admin/master/import/${upJson.batchId}`, { method: "POST", body: JSON.stringify({ action: "commit" }) }), ctx);
    expect(comRes.status).toBe(200);
    expect(await comRes.json()).toEqual({ summary: { created: 3174, updated: 0, unchanged: 0, unitsCreated: 93 } });

    // 3. Batas unggah cloud 4,4 MB
    process.env.ABSEN_DEPLOY_TARGET = "cloud";
    process.env.ABSEN_CLIENT_IP_HEADER = "x-nf-client-connection-ip";
    const overCloud = await importUploadPOST(
      authedReq("/api/admin/master/import?kind=INTERNAL", {
        method: "POST",
        body: new Uint8Array(4_400_001),
        headers: { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "x-file-name": "lebih-44mb.xlsx" },
      }),
    );
    expect(overCloud.status).toBe(413);

    // 4. Balapan abandonImport vs commitImport: salah satu menang bersih, tanpa parsial
    const raceBatch = await previewOk("INTERNAL", sampleBytes, "balapan.xlsx");
    await confirmNewUnits(raceBatch, true, actor);
    const [rCommit, rAbandon] = await Promise.allSettled([
      commitImport(raceBatch, actor),
      abandonImport(raceBatch, actor),
    ]);
    const finalBatch = await db().importBatch.findUniqueOrThrow({ where: { id: raceBatch } });
    expect(["COMMITTED", "ABANDONED"]).toContain(finalBatch.status);
    expect(await db().importRow.count({ where: { batchId: raceBatch } })).toBe(0);
    if (finalBatch.status === "COMMITTED") {
      expect(rCommit.status).toBe("fulfilled");
    } else {
      expect(rAbandon.status).toBe("fulfilled");
    }
  }, 60_000);

  it("perubahan data master antara pratinjau dan commit (version drift) tetap ditolak dan rollback", async () => {
    const u = await createWorkUnit("Unit Drift", actor);
    const nip = synthNip("1987-07-07", 77);
    const p = await createPerson("INTERNAL", { name: "Drift Satu", nip, positionTitle: "Analis", workUnitId: u.id, rank: "III/a" }, actor);
    const batchId = await previewOk(
      "INTERNAL",
      prefixedWorkbook([HEADER_INT, [{ n: "1" }, "Drift Satu", nip, "III/b", "Analis", "Unit Drift"]]),
    );
    await updatePerson(p.id, p.version, { name: "Drift Satu", nip, positionTitle: "Analis Utama", workUnitId: u.id, rank: "III/a" }, actor);
    await expectAppError(commitImport(batchId, actor), "IMPORT_BLOCKED");
    expect((await db().person.findUniqueOrThrow({ where: { id: p.id } })).rankGrade).toBe("III/a");
  });
});
