/**
 * Pembangkit berkas XLSX SINTETIS untuk pengujian (tanpa data pegawai asli).
 * - excelJsWorkbook(): berkas "normal" seperti hasil Excel/ExcelJS.
 * - prefixedWorkbook(): meniru STRUKTUR berkas sumber aktual (SpreadsheetML berawalan `x:`,
 *   sel teks `t="str"`, tabel, kolom NIP berformat "@") — isinya sintetis.
 * - makeZip(): penulis ZIP minimal untuk berkas berbahaya sintetis.
 */
import { crc32, deflateRawSync } from "node:zlib";
import ExcelJS from "exceljs";

export type ZipEntry = { name: string; data: Buffer | string; method?: 0 | 8; flags?: number; declaredSize?: number };

export function makeZip(entries: ZipEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const raw = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data, "utf8");
    const method = e.method ?? 8;
    const comp = method === 8 ? deflateRawSync(raw) : raw;
    const name = Buffer.from(e.name, "utf8");
    const crc = crc32(raw);
    const size = e.declaredSize ?? raw.length;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(e.flags ?? 0, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc >>> 0, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(size, 22);
    lh.writeUInt16LE(name.length, 26);
    locals.push(lh, name, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(e.flags ?? 0, 8);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(crc >>> 0, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(size, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name);
    offset += 30 + name.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Baris sel: string = teks (t="str"), {n} = angka, {f} = rumus. */
export type PCell = string | { n: string } | { f: string; v?: string };

export function prefixedWorkbook(rows: PCell[][], opts: { sheetName?: string; extraSheets?: Array<{ name: string; rows: PCell[][] }>; doctype?: boolean } = {}): Buffer {
  const sheets = [{ name: opts.sheetName ?? "Data Pegawai", rows }, ...(opts.extraSheets ?? [])];
  const col = (i: number) => String.fromCharCode(65 + i);
  const sheetXml = (rs: PCell[][]) =>
    `<?xml version="1.0" encoding="utf-8"?>${opts.doctype ? '<!DOCTYPE x [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;">]>' : ""}<x:worksheet xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><x:sheetData>` +
    rs
      .map(
        (r, ri) =>
          `<x:row r="${ri + 1}">` +
          r
            .map((c, ci) => {
              const ref = `${col(ci)}${ri + 1}`;
              if (typeof c === "string") return `<x:c r="${ref}" s="1" t="str"><x:v>${esc(c)}</x:v></x:c>`;
              if ("n" in c) return `<x:c r="${ref}" t="n"><x:v>${c.n}</x:v></x:c>`;
              return `<x:c r="${ref}" t="str"><x:f>${esc(c.f)}</x:f><x:v>${esc(c.v ?? "")}</x:v></x:c>`;
            })
            .join("") +
          `</x:row>`,
      )
      .join("") +
    `</x:sheetData></x:worksheet>`;
  const entries: ZipEntry[] = [
    {
      name: "[Content_Types].xml",
      data: `<?xml version="1.0" encoding="utf-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/></Types>`,
    },
    {
      name: "_rels/.rels",
      data: `﻿<?xml version="1.0" encoding="utf-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="/xl/workbook.xml" Id="R1" /></Relationships>`,
    },
    {
      name: "xl/workbook.xml",
      data:
        `<?xml version="1.0" encoding="utf-8"?><x:workbook xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><x:sheets>` +
        sheets.map((s, i) => `<x:sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="RS${i + 1}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" />`).join("") +
        `</x:sheets></x:workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      data:
        `﻿<?xml version="1.0" encoding="utf-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="/xl/styles.xml" Id="RST" /><Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="/xl/sharedStrings.xml" Id="RSS" />` +
        sheets.map((_, i) => `<Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/sheet${i + 1}.xml" Id="RS${i + 1}" />`).join("") +
        `</Relationships>`,
    },
    {
      name: "xl/styles.xml",
      data: `<?xml version="1.0" encoding="utf-8"?><x:styleSheet xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><x:numFmts count="1"><x:numFmt numFmtId="200" formatCode="@" /></x:numFmts><x:cellXfs count="2"><x:xf numFmtId="0" /><x:xf numFmtId="200" applyNumberFormat="1" /></x:cellXfs></x:styleSheet>`,
    },
    { name: "xl/sharedStrings.xml", data: `<?xml version="1.0" encoding="utf-8"?><x:sst xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main" />` },
    ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXml(s.rows) })),
  ];
  return makeZip(entries);
}

export type EjCell = string | number | { formula: string; result?: string } | null;

export async function excelJsWorkbook(rows: EjCell[][], opts: { sheetName?: string; textColumns?: number[] } = {}): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(opts.sheetName ?? "Data");
  rows.forEach((r, ri) =>
    r.forEach((v, ci) => {
      if (v === null) return;
      const cell = ws.getCell(ri + 1, ci + 1);
      if (opts.textColumns?.includes(ci + 1)) cell.numFmt = "@";
      cell.value = typeof v === "object" ? { formula: v.formula, result: v.result ?? "" } : v;
    }),
  );
  return Buffer.from((await wb.xlsx.writeBuffer()) as ArrayBuffer);
}

/** NIP sintetis 18 digit: lahir (YYYYMMDD) + TMT mustahil 2099 + urut. */
export function synthNip(birth: string, seq: number, gender = 1): string {
  return `${birth.replace(/-/g, "")}209901${gender}${String(seq).padStart(3, "0")}`;
}

/**
 * Workbook minimal dengan XML bagian yang ditentukan sendiri (untuk variasi namespace, shared/inline
 * string, dan berkas rusak). `sheets` = XML worksheet mentah; `sharedStrings` opsional.
 */
export function customWorkbook(opts: {
  sheets: Array<{ name: string; xml: string }>;
  sharedStrings?: string;
  workbookXml?: string;
  extra?: ZipEntry[];
  omit?: string[];
  /** Target relasi worksheet (bawaan `worksheets/sheetN.xml`). */
  sheetTargets?: string[];
}): Buffer {
  const rel = (type: string, target: string, id: string) =>
    `<Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}" Id="${id}"/>`;
  const entries: ZipEntry[] = [
    { name: "[Content_Types].xml", data: `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>` },
    { name: "_rels/.rels", data: `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rel("officeDocument", "xl/workbook.xml", "R1")}</Relationships>` },
    {
      name: "xl/workbook.xml",
      data:
        opts.workbookXml ??
        `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${opts.sheets
          .map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="S${i + 1}"/>`)
          .join("")}</sheets></workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      data: `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${opts.sheets.map((_, i) => rel("worksheet", opts.sheetTargets?.[i] ?? `worksheets/sheet${i + 1}.xml`, `S${i + 1}`)).join("")}${opts.sharedStrings !== undefined ? rel("sharedStrings", "sharedStrings.xml", "SS") : ""}</Relationships>`,
    },
    ...opts.sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: s.xml })),
    ...(opts.sharedStrings !== undefined ? [{ name: "xl/sharedStrings.xml", data: opts.sharedStrings }] : []),
    ...(opts.extra ?? []),
  ];
  return makeZip(entries.filter((e) => !opts.omit?.includes(e.name)));
}
