/**
 * Tinjauan keamanan & kompatibilitas pembaca XLSX internal (closeout M2 §8, DEC-104 / OD-29).
 * Seluruh berkas SINTETIS dibuat di memori — tidak ada data pegawai, tidak ada layanan eksternal.
 * Laporan: docs/milestones/M2/16_XLSX_SECURITY_REVIEW.md.
 */
import { describe, expect, it } from "vitest";
import { cellToText, classifyRows, type RawRow } from "@/modules/master-data/domain/import";
import { parseNip } from "@/modules/master-data/domain/identity";
import { DEFAULT_XLSX_LIMITS, XlsxWorkbook, type SheetData } from "@/modules/master-data/infrastructure/xlsx/reader";
import { customWorkbook, makeZip, prefixedWorkbook, synthNip } from "../support/xlsx-fixtures";

const NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const HEADER = ["No.", "Nama", "NIP", "Golongan", "Jabatan", "Unit Kerja"];

function sheetXml(prefix: string, rowsXml: string): string {
  const p = prefix ? `${prefix}:` : "";
  const decl = prefix ? `xmlns:${prefix}="${NS}"` : `xmlns="${NS}"`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><${p}worksheet ${decl}><${p}sheetData>${rowsXml}</${p}sheetData></${p}worksheet>`;
}

function textOf(sheet: SheetData, row: number, col: number): string | undefined {
  return sheet.rows.get(row)?.get(col)?.raw;
}

function snapshot(sheet: SheetData) {
  return { name: sheet.name, maxRow: sheet.maxRow, maxCol: sheet.maxCol, rows: [...sheet.rows].map(([r, cells]) => [r, [...cells]]) };
}

describe("kompatibilitas format", () => {
  it.each([
    ["tanpa awalan (namespace default — Excel)", ""],
    ["awalan x: (berkas sumber aktual / OpenXML SDK)", "x"],
    ["awalan lain (ss:)", "ss"],
  ])("namespace %s", (_l, prefix) => {
    const p = prefix ? `${prefix}:` : "";
    const xml = sheetXml(prefix, `<${p}row r="1"><${p}c r="A1" t="inlineStr"><${p}is><${p}t>Nama</${p}t></${p}is></${p}c></${p}row><${p}row r="2"><${p}c r="A2" t="str"><${p}v>Contoh</${p}v></${p}c></${p}row>`);
    const s = new XlsxWorkbook(customWorkbook({ sheets: [{ name: "Data", xml }] })).readSheet("Data");
    expect(textOf(s, 1, 1)).toBe("Nama");
    expect(textOf(s, 2, 1)).toBe("Contoh");
  });

  it("shared strings: teks biasa, rich text (beberapa run), dan teks fonetik (rPh) diabaikan", () => {
    const sst = `<?xml version="1.0"?><sst xmlns="${NS}" count="3" uniqueCount="3"><si><t>Nama</t></si><si><r><t>Dr. Contoh </t></r><r><rPr><b/></rPr><t>Sintetis</t></r><rPh sb="0" eb="1"><t>FONETIK</t></rPh></si><si><t xml:space="preserve">  spasi  </t></si></sst>`;
    const xml = sheetXml("", `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>`);
    const s = new XlsxWorkbook(customWorkbook({ sheets: [{ name: "Data", xml }], sharedStrings: sst })).readSheet("Data");
    expect([textOf(s, 1, 1), textOf(s, 1, 2), textOf(s, 1, 3)]).toEqual(["Nama", "Dr. Contoh Sintetis", "  spasi  "]);
  });

  it("indeks shared string di luar rentang / bukan angka → galat terkontrol (tidak diam-diam kosong)", () => {
    const sst = `<sst xmlns="${NS}"><si><t>A</t></si></sst>`;
    for (const v of ["5", "-1", "x", ""]) {
      const xml = sheetXml("", `<row r="1"><c r="A1" t="s"><v>${v}</v></c></row>`);
      const wb = new XlsxWorkbook(customWorkbook({ sheets: [{ name: "Data", xml }], sharedStrings: sst }));
      if (v === "") expect(() => wb.readSheet("Data")).toThrow(/referensi teks bersama/);
      else expect(() => wb.readSheet("Data"), v).toThrow(/referensi teks bersama/);
    }
  });

  it("Unicode, gelar, nama sangat panjang, dan referensi karakter numerik dipertahankan apa adanya", () => {
    const long = `Prof. Dr. Ir. Raden Ayu ${"Sekarlangit ".repeat(14)}Kusumaningtyas, S.H., M.Kn., M.Si., M.A.P., Ph.D.`;
    const names = ["Ádì Sétiawan, S.Kom.", "Nguyễn Thị Hoa", "李小龍", "Ōmura Šárka", "Contoh 😀 Sintetis", long];
    const rows = [HEADER, ...names.map((n, i) => [String(i + 1), n, synthNip("1980-01-01", i + 1), "III/a", "Analis", "Biro Contoh"])];
    const s = new XlsxWorkbook(prefixedWorkbook(rows)).readSheet("Data Pegawai");
    names.forEach((n, i) => expect(textOf(s, i + 2, 2)).toBe(n));
    expect(long.length).toBeGreaterThan(190);
    const ref = new XlsxWorkbook(customWorkbook({ sheets: [{ name: "D", xml: sheetXml("", `<row r="1"><c r="A1" t="str"><v>&#x1F600;&#233;&amp;&lt;</v></c></row>`) }] })).readSheet("D");
    expect(textOf(ref, 1, 1)).toBe("😀é&<");
  });

  it("NIP berbagai panjang & nol di depan (sel teks) dibaca identik dan lolos validasi DEC-106", () => {
    const nips = ["012345", "00012345", "19800101200901", "1980010120090112", synthNip("1980-01-01", 1), "0".concat("1".repeat(31))];
    const rows = [HEADER, ...nips.map((n, i) => [String(i + 1), `Contoh ${i}`, n, "III/a", "Analis", "Biro Contoh"])];
    const s = new XlsxWorkbook(prefixedWorkbook(rows)).readSheet("Data Pegawai");
    nips.forEach((n, i) => {
      const cell = s.rows.get(i + 2)!.get(3)!;
      expect(cell).toMatchObject({ kind: "string", raw: n });
      const t = cellToText("nip", cell);
      expect(parseNip(t.text)).toEqual({ ok: true, nip: n, note: null });
    });
  });

  it("sel kosong, sel tanpa nilai, dan celah kolom/baris tidak menggeser data", () => {
    const xml = sheetXml("", `<row r="1"><c r="A1" t="str"><v>a</v></c><c r="B1"/><c r="C1" t="str"><v></v></c><c r="E1" t="str"><v>e</v></c></row><row r="5"><c r="B5" t="str"><v>b5</v></c></row>`);
    const s = new XlsxWorkbook(customWorkbook({ sheets: [{ name: "D", xml }] })).readSheet("D");
    expect(textOf(s, 1, 1)).toBe("a");
    expect(s.rows.get(1)!.has(2)).toBe(false);
    expect(s.rows.get(1)!.has(3)).toBe(false);
    expect(textOf(s, 1, 5)).toBe("e");
    expect(s.rows.has(2)).toBe(false);
    expect(textOf(s, 5, 2)).toBe("b5");
  });

  it("sel tanpa atribut r mengikuti urutan dokumen", () => {
    const xml = sheetXml("", `<row><c t="str"><v>a</v></c><c t="str"><v>b</v></c></row><row><c t="str"><v>c</v></c></row>`);
    const s = new XlsxWorkbook(customWorkbook({ sheets: [{ name: "D", xml }] })).readSheet("D");
    expect([textOf(s, 1, 1), textOf(s, 1, 2), textOf(s, 2, 1)]).toEqual(["a", "b", "c"]);
  });
});

describe("NIP: presisi & notasi ilmiah (tidak pernah ditebak)", () => {
  it("sel NIP numerik (presisi IEEE-754 hilang, nol di depan hilang) → galat", () => {
    const xml = sheetXml("", `<row r="1"><c r="A1"><v>1.9800101200901101E+17</v></c><c r="B1"><v>12345678</v></c></row>`);
    const s = new XlsxWorkbook(customWorkbook({ sheets: [{ name: "D", xml }] })).readSheet("D");
    for (const col of [1, 2]) {
      const t = cellToText("nip", s.rows.get(1)!.get(col));
      expect(t.text).toBe("");
      expect(t.issue).toMatch(/tersimpan sebagai angka/);
    }
  });
  it("teks bernotasi ilmiah → galat notasi ilmiah", () => {
    for (const v of ["1.98E+17", "1,98E+17", "1.98e17", "2E+5"]) expect((parseNip(v) as { reason?: string }).reason, v).toMatch(/notasi ilmiah/);
  });
  it("rumus tidak dievaluasi (termasuk rumus dengan nilai tersimpan) → galat per field", () => {
    const buf = prefixedWorkbook([HEADER, ["1", "Contoh", { f: "TEXT(198001012099011001,\"0\")", v: "198001012099011001" }, "III/a", "Analis", "Biro"]]);
    const s = new XlsxWorkbook(buf).readSheet("Data Pegawai");
    const t = cellToText("nip", s.rows.get(2)!.get(3));
    expect(t).toEqual({ text: "", issue: expect.stringMatching(/rumus/) });
  });
});

describe("berkas rusak & struktur ZIP tidak valid → galat terkontrol", () => {
  const good = prefixedWorkbook([HEADER]);
  it.each([
    ["bukan ZIP", () => Buffer.from("PK\u0003\u0004 bukan zip")],
    ["terpotong", () => good.subarray(0, good.length - 30)],
    ["EOCD menunjuk central directory di luar berkas", () => {
      const b = Buffer.from(good);
      b.writeUInt32LE(b.length + 1000, b.length - 22 + 16);
      return b;
    }],
    ["signature header lokal bagian sheet rusak", () => {
      const b = Buffer.from(good);
      const local = b.indexOf("xl/worksheets/sheet1.xml") - 30; // kemunculan pertama = header lokal
      expect(b.readUInt32LE(local)).toBe(0x04034b50);
      b.writeUInt32LE(0xdeadbeef, local);
      return b;
    }],
  ])("%s", (_l, make) => {
    expect(() => new XlsxWorkbook(make()).readSheet("Data Pegawai")).toThrow();
  });
  it("workbook tanpa sheet / tanpa workbook.xml / XML tidak lengkap", () => {
    expect(() => new XlsxWorkbook(customWorkbook({ sheets: [] }))).toThrow(/tidak memiliki sheet/);
    expect(() => new XlsxWorkbook(customWorkbook({ sheets: [{ name: "D", xml: "<worksheet/>" }], omit: ["xl/workbook.xml"] }))).toThrow();
    const broken = new XlsxWorkbook(customWorkbook({ sheets: [{ name: "D", xml: `<worksheet><sheetData><row r="1"><c r="A1" t="str"><v>a</v` }] }));
    expect(() => broken.readSheet("D")).toThrow(/XML tidak lengkap/);
  });
  it("bagian ganda (nama sama setelah normalisasi) ditolak — mencegah kerancuan isi yang dibaca", () => {
    const xml = sheetXml("", "");
    const buf = customWorkbook({ sheets: [{ name: "D", xml }], extra: [{ name: "XL/Worksheets/Sheet1.xml", data: xml }] });
    expect(() => new XlsxWorkbook(buf)).toThrow(/bagian ganda/);
  });
  it("nama header lokal berbeda dari central directory ditolak", () => {
    const buf = customWorkbook({ sheets: [{ name: "D", xml: sheetXml("", "") }] });
    const idx = buf.indexOf("xl/worksheets/sheet1.xml");
    const b = Buffer.from(buf);
    b.write("X", idx); // ubah nama di header LOKAL saja (kemunculan pertama)
    expect(() => new XlsxWorkbook(b).readSheet("D")).toThrow(/rusak/);
  });
  it("metode kompresi selain stored/deflate ditolak", () => {
    const buf = customWorkbook({ sheets: [{ name: "D", xml: sheetXml("", "") }] });
    const b = Buffer.from(buf);
    // ubah metode di central directory entri sheet menjadi 12 (bzip2)
    const cen = b.lastIndexOf("xl/worksheets/sheet1.xml") - 46;
    expect(b.readUInt32LE(cen)).toBe(0x02014b50);
    b.writeUInt16LE(12, cen + 10);
    expect(() => new XlsxWorkbook(b).readSheet("D")).toThrow(/tidak didukung/);
  });
});

describe("serangan", () => {
  it("path traversal: nama entri '..'/drive/NUL ditolak; relasi '..' tidak pernah keluar dari arsip", () => {
    for (const name of ["../../evil.xml", "xl/../../evil.xml", "C:/Windows/evil.xml", "xl\\..\\..\\evil.xml", "xl/a\u0000.xml"]) {
      const buf = customWorkbook({ sheets: [{ name: "D", xml: sheetXml("", "") }], extra: [{ name, data: "<x/>" }] });
      expect(() => new XlsxWorkbook(buf), name).toThrow(/nama bagian tidak valid/);
    }
    // Relasi workbook menunjuk ke luar: dinormalkan di dalam arsip → tidak ditemukan (tanpa akses berkas sistem).
    for (const target of ["../../../../etc/passwd", "/../../Windows/win.ini", "..\..\secret.xml"]) {
      const wb = new XlsxWorkbook(customWorkbook({ sheets: [{ name: "D", xml: sheetXml("", "") }], sheetTargets: [target] }));
      expect(() => wb.readSheet("D"), target).toThrow(/tidak ditemukan|rusak/);
    }
  });

  it("XXE (entitas eksternal SYSTEM) dan billion laughs ditolak sebelum diproses", () => {
    const xxe = `<?xml version="1.0"?><!DOCTYPE r [<!ENTITY x SYSTEM "file:///etc/passwd">]><worksheet xmlns="${NS}"><sheetData><row r="1"><c r="A1" t="str"><v>&x;</v></c></row></sheetData></worksheet>`;
    expect(() => new XlsxWorkbook(customWorkbook({ sheets: [{ name: "D", xml: xxe }] })).readSheet("D")).toThrow(/DOCTYPE/);
    const lol = `<!DOCTYPE l [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;"><!ENTITY c "&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;">]><worksheet><sheetData><row r="1"><c r="A1" t="str"><v>&c;</v></c></row></sheetData></worksheet>`;
    expect(() => new XlsxWorkbook(customWorkbook({ sheets: [{ name: "D", xml: lol }] })).readSheet("D")).toThrow(/DOCTYPE/);
    // Entitas tak dikenal tanpa DOCTYPE juga ditolak (tidak ada resolusi).
    const unk = sheetXml("", `<row r="1"><c r="A1" t="str"><v>&foo;</v></c></row>`);
    expect(() => new XlsxWorkbook(customWorkbook({ sheets: [{ name: "D", xml: unk }] })).readSheet("D")).toThrow(/tidak dikenal/);
    // DOCTYPE di bagian lain (shared strings / workbook) juga ditolak.
    expect(() => new XlsxWorkbook(customWorkbook({ sheets: [{ name: "D", xml: sheetXml("", "") }], sharedStrings: `<!DOCTYPE s [<!ENTITY e "x">]><sst/>` }))).toThrow(/DOCTYPE/);
  });

  it("ZIP bomb: batas ukuran hasil dekompresi per bagian DAN total ditegakkan pada keluaran inflate", () => {
    const filler = `<row/>`.repeat(200_000); // ±1,2 MB, terkompresi sangat kecil
    const xml = sheetXml("", filler);
    const limits = { ...DEFAULT_XLSX_LIMITS, maxEntryBytes: 512 * 1024, maxTotalBytes: 4 * 1024 * 1024 };
    const one = customWorkbook({ sheets: [{ name: "D", xml }] });
    expect(one.length).toBeLessThan(64 * 1024);
    expect(() => new XlsxWorkbook(one, limits).readSheet("D")).toThrow(/terlalu besar/);
    // Total: beberapa sheet masing-masing di bawah batas per bagian tetapi jumlahnya melebihi total.
    const mid = sheetXml("", `<row/>`.repeat(60_000)); // ±360 KB
    const many = customWorkbook({ sheets: Array.from({ length: 6 }, (_, i) => ({ name: `S${i}`, xml: mid })) });
    const wb = new XlsxWorkbook(many, { ...limits, maxTotalBytes: 1024 * 1024 });
    expect(() => ["S0", "S1", "S2", "S3", "S4", "S5"].forEach((n) => wb.readSheet(n))).toThrow(/terlalu besar/);
  });

  it("referensi baris/kolom raksasa (DoS perulangan) ditolak — temuan closeout M2", () => {
    for (const rowsXml of [
      `<row r="99999999999"><c t="str"><v>x</v></c></row>`,
      `<row r="1"><c r="A99999999999" t="str"><v>x</v></c></row>`,
      `<row r="1"><c r="A1048577" t="str"><v>x</v></c></row>`,
      `<row r="1"><c r="XFE1" t="str"><v>x</v></c></row>`,
      `<row r="0"><c t="str"><v>x</v></c></row>`,
      `<row r="abc"><c t="str"><v>x</v></c></row>`,
      `<row r="1"><c r="1A" t="str"><v>x</v></c></row>`,
    ]) {
      const wb = new XlsxWorkbook(customWorkbook({ sheets: [{ name: "D", xml: sheetXml("", rowsXml) }] }));
      expect(() => wb.readSheet("D"), rowsXml).toThrow(/Referensi|terlalu banyak kolom/);
    }
    // Batas Excel yang sah tetap diterima.
    const ok = new XlsxWorkbook(customWorkbook({ sheets: [{ name: "D", xml: sheetXml("", `<row r="1048576"><c r="A1048576" t="str"><v>x</v></c></row>`) }] })).readSheet("D");
    expect(ok.maxRow).toBe(1_048_576);
  });

  it("batas jumlah sheet, entri ZIP, baris, kolom, dan panjang sel", () => {
    const sheets = Array.from({ length: 21 }, (_, i) => ({ name: `S${i}`, xml: sheetXml("", "") }));
    expect(() => new XlsxWorkbook(customWorkbook({ sheets }))).toThrow(/terlalu banyak sheet/);
    const entries = Array.from({ length: 20 }, (_, i) => ({ name: `xl/extra${i}.xml`, data: "<x/>" }));
    expect(() => new XlsxWorkbook(customWorkbook({ sheets: [{ name: "D", xml: sheetXml("", "") }], extra: entries }), { ...DEFAULT_XLSX_LIMITS, maxEntries: 10 })).toThrow(/terlalu banyak entri/);
    const longCell = sheetXml("", `<row r="1"><c r="A1" t="str"><v>${"x".repeat(2001)}</v></c></row>`);
    expect(() => new XlsxWorkbook(customWorkbook({ sheets: [{ name: "D", xml: longCell }] })).readSheet("D")).toThrow(/terlalu panjang/);
    const rows = [HEADER, ...Array.from({ length: 30 }, (_, i) => ["", `Nama ${i}`, "", "", "Analis", "Biro"])];
    expect(() => new XlsxWorkbook(prefixedWorkbook(rows), { ...DEFAULT_XLSX_LIMITS, maxDataRows: 10 }).readSheet("Data Pegawai")).toThrow(/melebihi batas/);
    const wide = sheetXml("", `<row r="1"><c r="AZ1" t="str"><v>x</v></c></row>`);
    expect(() => new XlsxWorkbook(customWorkbook({ sheets: [{ name: "D", xml: wide }] })).readSheet("D")).toThrow(/terlalu banyak kolom/);
  });

  it("makro VBA & berkas terenkripsi ditolak", () => {
    expect(() => new XlsxWorkbook(customWorkbook({ sheets: [{ name: "D", xml: sheetXml("", "") }], extra: [{ name: "xl/vbaProject.bin", data: "x" }] }))).toThrow(/makro/);
    expect(() => new XlsxWorkbook(makeZip([{ name: "xl/workbook.xml", data: "<workbook/>", flags: 1 }]))).toThrow(/terenkripsi/);
  });
});

describe("konsistensi", () => {
  it("parsing berulang atas berkas yang sama menghasilkan struktur identik (deterministik, tanpa state bersama)", () => {
    const rows = [HEADER, ...Array.from({ length: 200 }, (_, i) => [String(i + 1), `Nama Sintetis ${i}`, i % 7 === 0 ? "-" : synthNip("1980-01-01", i), i % 2 ? "IX" : "III/a", "Analis", `Biro ${i % 5}`])];
    const buf = prefixedWorkbook(rows);
    const a = snapshot(new XlsxWorkbook(buf).readSheet("Data Pegawai"));
    for (let k = 0; k < 3; k++) expect(snapshot(new XlsxWorkbook(buf).readSheet("Data Pegawai"))).toEqual(a);
    const wb = new XlsxWorkbook(buf);
    expect(snapshot(wb.readSheet("Data Pegawai"))).toEqual(snapshot(wb.readSheet("Data Pegawai")));
  });

  it("klasifikasi end-to-end berkas sintetis berstruktur sumber: NIP 6/8/14/16/18 digit → BARU, tersimpan identik", () => {
    const nips = ["123456", "12345678", "19800101200901", "1980010120090112", synthNip("1980-01-01", 9)];
    const rows = [HEADER, ...nips.map((n, i) => [String(i + 1), `Contoh ${i}`, n, i % 2 ? "V" : "III/a", "Analis", "Biro Contoh"])];
    const s = new XlsxWorkbook(prefixedWorkbook(rows)).readSheet("Data Pegawai");
    const raw: RawRow[] = nips.map((_, i) => ({
      rowNumber: i + 2,
      values: Object.fromEntries((["name", "nip", "rank", "position", "unit"] as const).map((f, j) => [f, cellToText(f, s.rows.get(i + 2)!.get(j + 2))])),
    }));
    const out = classifyRows(raw, { kind: "INTERNAL", existingByNip: new Map(), existingByNameKey: new Map(), unitsByKey: new Map([["biro contoh", { id: "u", name: "Biro Contoh", key: "biro contoh", isActive: true }]]) });
    expect(out.map((r) => r.outcome)).toEqual(["NEW", "NEW", "NEW", "NEW", "NEW"]);
    expect(out.map((r) => r.data?.nip)).toEqual(nips);
  });
});
