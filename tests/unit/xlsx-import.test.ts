/** Pembaca XLSX & domain impor (T-IMPORT-01, AC-02) — berkas SINTETIS. */
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import {
  cellToText,
  classifyRows,
  detectHeaderRow,
  mapColumns,
  type ExistingPerson,
  type ExistingUnit,
  type RawRow,
} from "@/modules/master-data/domain/import";
import { buildImportTemplate } from "@/modules/master-data/infrastructure/template";
import { DEFAULT_XLSX_LIMITS, XlsxWorkbook } from "@/modules/master-data/infrastructure/xlsx/reader";
import { ZipReader } from "@/modules/master-data/infrastructure/xlsx/zip";
import { excelJsWorkbook, makeZip, prefixedWorkbook, synthNip } from "../support/xlsx-fixtures";

const HEADER = ["No.", "Nama", "NIP", "Golongan", "Jabatan", "Unit Kerja"];

describe("pembaca XLSX", () => {
  it("membaca SpreadsheetML berawalan namespace (struktur berkas sumber aktual)", () => {
    const nip = synthNip("1980-01-02", 1);
    const buf = prefixedWorkbook([HEADER, [{ n: "1" }, "Contoh Satu, S.H.", nip, "III/a", "Analis", "Biro Contoh"]]);
    const wb = new XlsxWorkbook(buf);
    expect(wb.sheets.map((s) => s.name)).toEqual(["Data Pegawai"]);
    const sheet = wb.readSheet("Data Pegawai");
    expect(sheet.rows.get(1)!.get(2)!.raw).toBe("Nama");
    expect(sheet.rows.get(2)!.get(3)).toMatchObject({ kind: "string", raw: nip, formula: false });
    expect(sheet.rows.get(2)!.get(1)).toMatchObject({ kind: "number", raw: "1" });
  });

  it("temuan kompatibilitas: ExcelJS 4.4.0 gagal membaca struktur berawalan tersebut", async () => {
    const buf = prefixedWorkbook([HEADER]);
    await expect(new ExcelJS.Workbook().xlsx.load(buf as unknown as ArrayBuffer)).rejects.toThrow();
  });

  it("membaca berkas ExcelJS: shared strings, angka, dan rumus (tanpa evaluasi)", async () => {
    const buf = await excelJsWorkbook([["Nama", "NIP"], ["Contoh", 198001022099011001], ["Rumus", { formula: "A1&A2", result: "x" }]]);
    const s = new XlsxWorkbook(buf).readSheet("Data");
    expect(s.rows.get(2)!.get(1)).toMatchObject({ kind: "string", raw: "Contoh" });
    const numericNip = s.rows.get(2)!.get(2)!;
    expect(numericNip.kind).toBe("number");
    expect(numericNip.raw).not.toBe("198001022099011001"); // presisi hilang di Excel/IEEE-754
    expect(s.rows.get(3)!.get(2)).toMatchObject({ formula: true });
  });

  it("template unduhan dapat dibaca kembali; NIP berformat Teks tersimpan identik", async () => {
    const tpl = await buildImportTemplate("INTERNAL", ["Biro Contoh Sintetis"]);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(tpl as unknown as ArrayBuffer);
    const ws = wb.getWorksheet("Data")!;
    expect(ws.getRow(1).values).toEqual([undefined, "Nama", "NIP", "Golongan", "Jabatan", "Unit Kerja"]);
    expect(ws.getCell("B2").numFmt).toBe("@");
    expect(wb.getWorksheet("Petunjuk")).toBeTruthy();
    expect(wb.getWorksheet("Referensi")!.state).toBe("hidden");
    // Daftar pilihan Golongan & Unit Kerja tersimpan sebagai validasi rentang (bukan 10.000 entri per sel).
    const sheetXml = new ZipReader(tpl, { maxEntries: 100, maxEntryBytes: 8e6, maxTotalBytes: 16e6 }).read("xl/worksheets/sheet1.xml").toString("utf8");
    expect(sheetXml).toMatch(/<dataValidation[^>]*sqref="C2:C10001"/);
    expect(sheetXml).toMatch(/<dataValidation[^>]*sqref="E2:E10001"/);
    expect((sheetXml.match(/<dataValidation /g) ?? []).length).toBe(2);
    // Simulasi admin mengetik NIP pada kolom Teks.
    ws.getCell("A2").value = "Contoh Sintetis";
    ws.getCell("B2").value = "199001012099011001";
    ws.getCell("C2").value = "III/a";
    ws.getCell("D2").value = "Analis";
    ws.getCell("E2").value = "Biro Contoh Sintetis";
    const filled = Buffer.from((await wb.xlsx.writeBuffer()) as ArrayBuffer);
    const sheet = new XlsxWorkbook(filled).readSheet("Data");
    expect(sheet.rows.get(2)!.get(2)).toMatchObject({ kind: "string", raw: "199001012099011001", numFmt: "@" });
    const ext = await buildImportTemplate("EXTERNAL");
    const ew = new ExcelJS.Workbook();
    await ew.xlsx.load(ext as unknown as ArrayBuffer);
    expect(ew.getWorksheet("Data")!.getRow(1).values).toEqual([undefined, "Nama", "NIP", "Jabatan", "Instansi", "Golongan"]);
  });

  it("zip bomb sintetis ditolak oleh batas dekompresi aktual", () => {
    const big = `<x:worksheet xmlns:x="m"><x:sheetData>${"<x:row/>".repeat(400_000)}</x:sheetData></x:worksheet>`;
    const base = prefixedWorkbook([HEADER]);
    void base;
    const buf = makeZip([
      { name: "_rels/.rels", data: `<Relationships><Relationship Type="x/officeDocument" Target="xl/workbook.xml" Id="R1"/></Relationships>` },
      { name: "xl/workbook.xml", data: `<workbook><sheets><sheet name="S" r:id="R1"/></sheets></workbook>` },
      { name: "xl/_rels/workbook.xml.rels", data: `<Relationships><Relationship Type="x/worksheet" Target="worksheets/s.xml" Id="R1"/></Relationships>` },
      // Ukuran yang DIKLAIM header kecil (100 byte) — batas tetap ditegakkan pada keluaran inflate.
      { name: "xl/worksheets/s.xml", data: big, declaredSize: 100 },
    ]);
    expect(buf.length).toBeLessThan(100_000);
    const wb = new XlsxWorkbook(buf, { ...DEFAULT_XLSX_LIMITS, maxEntryBytes: 1024 * 1024, maxTotalBytes: 2 * 1024 * 1024 });
    expect(() => wb.readSheet("S")).toThrow(/terlalu besar/);
  });

  it("DOCTYPE/ENTITY (billion laughs) ditolak", () => {
    const buf = prefixedWorkbook([HEADER], { doctype: true });
    expect(() => new XlsxWorkbook(buf).readSheet("Data Pegawai")).toThrow(/DOCTYPE/);
  });

  it("berkas rusak, bukan ZIP, terenkripsi, dan makro ditolak dengan pesan terkontrol", () => {
    expect(() => new XlsxWorkbook(Buffer.from("bukan excel sama sekali"))).toThrow(/bukan arsip XLSX/);
    const good = prefixedWorkbook([HEADER]);
    expect(() => new XlsxWorkbook(good.subarray(0, good.length - 30))).toThrow();
    expect(() => new XlsxWorkbook(makeZip([{ name: "xl/workbook.xml", data: "<workbook/>", flags: 1 }]))).toThrow(/terenkripsi/);
    expect(() => new XlsxWorkbook(makeZip([{ name: "_rels/.rels", data: "<Relationships/>" }, { name: "xl/vbaProject.bin", data: "x" }]))).toThrow(/makro/);
  });

  it("batas jumlah baris dan kolom", () => {
    const rows = [HEADER, ...Array.from({ length: 30 }, (_, i) => ["", `Nama ${i}`, "", "", "Analis", "Biro"])];
    const wb = new XlsxWorkbook(prefixedWorkbook(rows), { ...DEFAULT_XLSX_LIMITS, maxDataRows: 10 });
    expect(() => wb.readSheet("Data Pegawai")).toThrow(/melebihi batas/);
    const wide = new XlsxWorkbook(prefixedWorkbook([Array.from({ length: 26 }, () => "x")]), { ...DEFAULT_XLSX_LIMITS, maxColumns: 20 });
    expect(() => wide.readSheet("Data Pegawai")).toThrow(/terlalu banyak kolom/);
  });
});

describe("pemetaan kolom (DEC-094)", () => {
  const cells = (h: string[]) => h.map((text, i) => ({ col: i + 1, text }));
  it("urutan kolom bebas; 'No.' diabaikan secara eksplisit", () => {
    const m = mapColumns("INTERNAL", 1, cells(["Unit Kerja", "Golongan", "No.", "Jabatan", "NIP", "Nama"]));
    expect(m.mapping).toEqual({ unit: 1, rank: 2, position: 4, nip: 5, name: 6 });
    expect(m.ignored.map((c) => c.text)).toEqual(["No."]);
    expect(m.missing).toEqual([]);
  });
  it("header sumber aktual dipetakan tanpa penyusunan ulang", () => {
    const m = mapColumns("INTERNAL", 1, cells(HEADER));
    expect(m.mapping).toEqual({ name: 2, nip: 3, rank: 4, position: 5, unit: 6 });
  });
  it("kandidat ganda → ambigu (admin memilih); kolom hilang dilaporkan", () => {
    const m = mapColumns("INTERNAL", 1, cells(["Nama", "NIP", "Golongan", "Jabatan", "Unit Kerja", "Satuan Kerja"]));
    expect(m.ambiguous.unit?.map((c) => c.col)).toEqual([5, 6]);
    const chosen = mapColumns("INTERNAL", 1, cells(["Nama", "NIP", "Golongan", "Jabatan", "Unit Kerja", "Satuan Kerja"]), { unit: 6 });
    expect(chosen.mapping.unit).toBe(6);
    expect(mapColumns("EXTERNAL", 1, cells(["Nama", "Jabatan", "Instansi"])).missing).toEqual(["nip", "rank"]);
  });
  it("kolom tak dikenal dilaporkan sebagai diabaikan", () => {
    const m = mapColumns("EXTERNAL", 1, cells(["Nama", "NIP", "Jabatan", "Instansi", "Golongan", "Keterangan"]));
    expect(m.unknown.map((c) => c.text)).toEqual(["Keterangan"]);
  });
  it("baris header dideteksi meski ada judul di atasnya", () => {
    expect(detectHeaderRow("INTERNAL", [{ row: 1, cells: cells(["DAFTAR PEGAWAI"]) }, { row: 2, cells: cells(HEADER) }])).toBe(2);
  });
  it("sel NIP numerik, rumus, tanggal → galat tanpa menebak", () => {
    expect(cellToText("nip", { kind: "number", raw: "1.9800102209901101E+17", formula: false }).issue).toMatch(/angka/);
    expect(cellToText("name", { kind: "string", raw: "x", formula: true }).issue).toMatch(/rumus/);
    expect(cellToText("rank", { kind: "date", raw: "45000", formula: false }).issue).toMatch(/tanggal/);
  });
});

describe("klasifikasi pratinjau", () => {
  const unit: ExistingUnit = { id: "u1", name: "Biro Contoh", key: "biro contoh", isActive: true };
  const inactiveUnit: ExistingUnit = { id: "u2", name: "Bagian Lama", key: "bagian lama", isActive: false };
  const nipA = synthNip("1975-04-04", 1);
  const nipB = synthNip("1982-08-08", 2);
  const nipC = synthNip("1991-12-12", 3);
  const nipS = synthNip("1979-06-06", 4);
  const existing: ExistingPerson[] = [
    { id: "pA", kind: "INTERNAL", name: "Ahmad Contoh, S.H.", nip: nipA, positionTitle: "Analis", unitName: "Biro Contoh", institution: null, rankScheme: "PNS", rankGrade: "III/c", positionLevel: "NON_ESELON", positionLevelSource: "AUTO", status: "ACTIVE", version: 3 },
    { id: "pB", kind: "INTERNAL", name: "Bunga Contoh", nip: nipB, positionTitle: "Kepala Badan Contoh", unitName: "Biro Contoh", institution: null, rankScheme: "PNS", rankGrade: "IV/c", positionLevel: "ESELON_I", positionLevelSource: "MANUAL", status: "INACTIVE", version: 1 },
    { id: "pX", kind: "EXTERNAL", name: "Citra Eksternal", nip: nipC, positionTitle: "Dosen", unitName: null, institution: "Universitas Contoh", rankScheme: null, rankGrade: null, positionLevel: "NON_ESELON", positionLevelSource: "AUTO", status: "ACTIVE", version: 1 },
    { id: "pS", kind: "INTERNAL", name: "Sari Sama", nip: nipS, positionTitle: "Analis", unitName: "Biro Contoh", institution: null, rankScheme: "PPPK", rankGrade: "V", positionLevel: "NON_ESELON", positionLevelSource: "AUTO", status: "ACTIVE", version: 2 },
    { id: "pN", kind: "INTERNAL", name: "Dodi Contoh", nip: null, positionTitle: "Pramubakti", unitName: "Biro Contoh", institution: null, rankScheme: null, rankGrade: null, positionLevel: "NON_ESELON", positionLevelSource: "AUTO", status: "ACTIVE", version: 1 },
  ];
  const ctx = {
    kind: "INTERNAL" as const,
    existingByNip: new Map(existing.filter((p) => p.nip).map((p) => [p.nip!, p])),
    existingByNameKey: new Map([["dodicontoh", [existing.find((p) => p.id === "pN")!]]]),
    unitsByKey: new Map([[unit.key, unit], [inactiveUnit.key, inactiveUnit]]),
  };
  const row = (n: number, name: string, nip: string, rank: string, position: string, unitName: string): RawRow => ({
    rowNumber: n,
    values: { name: { text: name, issue: null }, nip: { text: nip, issue: null }, rank: { text: rank, issue: null }, position: { text: position, issue: null }, unit: { text: unitName, issue: null } },
  });
  const rows = [
    row(2, " Sari  Sama ", nipS, "v", "Analis", "Biro Contoh"), // SAMA (spasi nama & kapitalisasi golongan dinormalkan)
    row(3, "Bunga Contoh", nipB, "IV/d", "Kepala Badan Contoh", "biro  contoh"), // BERUBAH (golongan), koreksi manual dipertahankan
    row(4, "Nama Lain", nipA, "III/c", "Analis", "Biro Contoh"), // KONFLIK nama (NIP pA)
    row(5, "Citra Eksternal", nipC, "", "Dosen", "Biro Contoh"), // KONFLIK lintas jenis
    row(6, "Dodi Contoh", "-", "", "Pramubakti", "Biro Contoh"), // KEMUNGKINAN GANDA (identik)
    row(7, "Eko Baru", synthNip("1999-01-01", 7), "IX", "Operator", "Unit Baru Contoh"), // BARU + unit baru
    row(8, "Fani Ganda", synthNip("1988-02-02", 8), "II/a", "Operator", "Biro Contoh"),
    row(9, "Fani Ganda Juga", synthNip("1988-02-02", 8), "II/a", "Operator", "Biro Contoh"), // GANDA DALAM BERKAS
    row(10, "", "12345", "III/z", "", "Biro Contoh"), // GALAT
    row(11, "Gita", "", "", "Staf", "Bagian Lama"), // GALAT unit nonaktif
  ];
  const out = classifyRows(rows, ctx);
  const at = (n: number) => out.find((r) => r.rowNumber === n)!;

  it("kategori sesuai aturan", () => {
    expect(out.map((r) => [r.rowNumber, r.outcome])).toEqual([
      [2, "SAME"],
      [3, "CHANGED"],
      [4, "CONFLICT"],
      [5, "CONFLICT"],
      [6, "POSSIBLE_DUPLICATE"],
      [7, "NEW"],
      [8, "DUPLICATE_IN_FILE"],
      [9, "DUPLICATE_IN_FILE"],
      [10, "ERROR"],
      [11, "ERROR"],
    ]);
  });
  it("BERUBAH menampilkan diff; koreksi manual tingkat jabatan dipertahankan; status nonaktif tidak diubah", () => {
    expect(at(3).changes).toEqual([{ field: "rank", before: "IV/c", after: "IV/d" }]);
    expect(at(3).data).toMatchObject({ positionLevel: "ESELON_I", positionLevelSource: "MANUAL", unitName: "Biro Contoh" });
    expect(at(3).messages.map((m) => m.text).join(" ")).toMatch(/Nonaktif/);
    expect(at(3).targetVersion).toBe(1);
  });
  it("KONFLIK: nama berbeda dapat diselesaikan admin; lintas jenis tidak", () => {
    expect(at(4).conflictType).toBe("NAME_MISMATCH");
    expect(at(5).conflictType).toBe("OTHER_KIND");
    expect(at(5).messages[0]!.text).toMatch(/Database Eksternal/);
  });
  it("KEMUNGKINAN GANDA tanpa merge otomatis; kandidat identik ditandai", () => {
    expect(at(6).candidates).toEqual([{ id: "pN", name: "Dodi Contoh", nip: null, positionTitle: "Pramubakti", unitOrInstitution: "Biro Contoh", exact: true }]);
    expect(at(6).targetPersonId).toBeNull();
  });
  it("PPPK dan unit baru terdeteksi; GANDA DALAM BERKAS menandai semua baris terkait", () => {
    expect(at(7).data).toMatchObject({ rankScheme: "PPPK", rankGrade: "IX", unitKey: "unit baru contoh" });
    expect(at(7).messages.some((m) => m.level === "warning" && /belum ada di referensi/.test(m.text))).toBe(true);
    expect(at(8).messages[0]!.text).toContain("baris 9");
    expect(at(9).messages[0]!.text).toContain("baris 8");
  });
  it("GALAT memuat alasan per field", () => {
    const text = at(10).messages.map((m) => m.text).join(" | ");
    expect(text).toMatch(/Nama wajib/);
    expect(text).toMatch(/6–32 digit/);
    expect(text).toMatch(/Golongan/);
    expect(text).toMatch(/Jabatan wajib/);
    expect(at(11).messages[0]!.text).toMatch(/nonaktif/);
  });
});
