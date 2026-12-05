import { parseXml, XmlError } from "./xml";
import { ZipError, ZipReader } from "./zip";

/**
 * Pembaca XLSX terbatas (hanya NILAI sel; rumus tidak pernah dievaluasi).
 * Dibuat karena ExcelJS 4.4.0 gagal membaca SpreadsheetML berawalan namespace (`<x:workbook>`)
 * yang dipakai berkas database pegawai aktual (docs/milestones/M2/06 §2). ExcelJS tetap dipakai
 * untuk MENULIS template.
 */
export class WorkbookError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkbookError";
  }
}

export type XlsxLimits = {
  maxSheets: number;
  maxDataRows: number;
  maxColumns: number;
  maxCellChars: number;
  maxParseMs: number;
  maxEntries: number;
  maxEntryBytes: number;
  maxTotalBytes: number;
};

/** Batas format Excel (XFD1048576). Referensi sel di luar batas ini = berkas tidak wajar. */
export const EXCEL_MAX_ROW = 1_048_576;
export const EXCEL_MAX_COL = 16_384;

export const DEFAULT_XLSX_LIMITS: XlsxLimits = {
  maxSheets: 20,
  maxDataRows: 10_000,
  maxColumns: 50,
  maxCellChars: 2_000,
  maxParseMs: 15_000,
  maxEntries: 500,
  maxEntryBytes: 64 * 1024 * 1024,
  maxTotalBytes: 128 * 1024 * 1024,
};

export type CellKind = "string" | "number" | "boolean" | "error" | "date";
export type Cell = {
  kind: CellKind;
  /** Nilai mentah sebagai teks (angka TIDAK dikonversi ke Number). */
  raw: string;
  formula: boolean;
  /** Kode format angka ("@" = Teks). */
  numFmt: string;
};
export type SheetData = { name: string; rows: Map<number, Map<number, Cell>>; maxRow: number; maxCol: number };
export type SheetInfo = { name: string; hidden: boolean; target: string };

const BUILTIN_FMT: Record<number, string> = {
  0: "General", 1: "0", 2: "0.00", 3: "#,##0", 4: "#,##0.00", 9: "0%", 10: "0.00%", 11: "0.00E+00", 12: "# ?/?", 13: "# ??/??",
  14: "mm-dd-yy", 15: "d-mmm-yy", 16: "d-mmm", 17: "mmm-yy", 18: "h:mm AM/PM", 19: "h:mm:ss AM/PM", 20: "h:mm", 21: "h:mm:ss",
  22: "m/d/yy h:mm", 45: "mm:ss", 46: "[h]:mm:ss", 47: "mmss.0", 48: "##0.0E+0", 49: "@",
};

export function isDateFormat(code: string): boolean {
  const stripped = code.replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "").replace(/\\./g, "");
  return /[ymdhs]/i.test(stripped) && !/^general$/i.test(stripped);
}

export function columnIndex(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

export function columnLetter(index: number): string {
  let s = "";
  let n = index;
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function resolveTarget(base: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = base.split("/").slice(0, -1);
  for (const seg of target.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg !== ".") parts.push(seg);
  }
  return parts.join("/");
}

export class XlsxWorkbook {
  readonly sheets: SheetInfo[];
  /** Sistem tanggal 1904 (workbookPr date1904) — dipakai konversi serial tanggal (impor jadwal M3). */
  readonly date1904: boolean = false;
  private readonly zip: ZipReader;
  private sharedStrings: string[] | null = null;
  private numFmtByStyle: string[] = [];
  private readonly started = Date.now();

  constructor(
    buf: Buffer,
    private readonly limits: XlsxLimits = DEFAULT_XLSX_LIMITS,
  ) {
    try {
      this.zip = new ZipReader(buf, { maxEntries: limits.maxEntries, maxEntryBytes: limits.maxEntryBytes, maxTotalBytes: limits.maxTotalBytes });
      if (this.zip.names().some((n) => n.endsWith("vbaproject.bin"))) throw new WorkbookError("Berkas berisi makro (VBA) dan tidak diterima.");
      const workbookPath = this.findWorkbookPath();
      if (!/\.xml$/i.test(workbookPath)) throw new WorkbookError("Format workbook tidak didukung.");
      const rels = this.readRels(workbookPath);
      const sheets: SheetInfo[] = [];
      let date1904 = false;
      parseXml(this.text(workbookPath), {
        open: (name, a) => {
          if (name === "workbookPr" && (a.date1904 === "1" || a.date1904 === "true")) date1904 = true;
          if (name === "sheet") {
            const target = a.id ? rels.get(a.id) : undefined;
            if (target) sheets.push({ name: a.name ?? "", hidden: a.state === "hidden" || a.state === "veryHidden", target: resolveTarget(workbookPath, target) });
          }
        },
      });
      if (sheets.length === 0) throw new WorkbookError("Workbook tidak memiliki sheet.");
      if (sheets.length > limits.maxSheets) throw new WorkbookError(`Workbook memiliki terlalu banyak sheet (maksimal ${limits.maxSheets}).`);
      this.sheets = sheets;
      this.date1904 = date1904;
      this.loadStyles(workbookPath, rels);
      this.loadSharedStrings(workbookPath, rels);
    } catch (err) {
      throw toWorkbookError(err);
    }
  }

  private checkTime() {
    if (Date.now() - this.started > this.limits.maxParseMs) throw new WorkbookError("Pembacaan berkas melebihi batas waktu.");
  }

  private text(path: string): string {
    return this.zip.read(path).toString("utf8");
  }

  private findWorkbookPath(): string {
    if (!this.zip.has("_rels/.rels")) {
      if (this.zip.has("xl/workbook.xml")) return "xl/workbook.xml";
      throw new WorkbookError("Berkas bukan workbook Excel (.xlsx) yang valid.");
    }
    let target: string | null = null;
    parseXml(this.text("_rels/.rels"), {
      open: (name, a) => {
        if (name === "Relationship" && a.Type?.endsWith("/officeDocument") && a.Target) target = a.Target;
      },
    });
    if (!target) throw new WorkbookError("Berkas bukan workbook Excel (.xlsx) yang valid.");
    return resolveTarget("", target);
  }

  private readRels(partPath: string): Map<string, string> {
    const slash = partPath.lastIndexOf("/");
    const relsPath = `${partPath.slice(0, slash + 1)}_rels/${partPath.slice(slash + 1)}.rels`;
    const map = new Map<string, string>();
    if (!this.zip.has(relsPath)) return map;
    parseXml(this.text(relsPath), {
      open: (name, a) => {
        if (name === "Relationship" && a.Id && a.Target && a.TargetMode !== "External") map.set(a.Id, a.Target);
      },
    });
    return map;
  }

  private relTargetByType(workbookPath: string, rels: Map<string, string>, suffix: string): string | null {
    const relsPath = `${workbookPath.slice(0, workbookPath.lastIndexOf("/") + 1)}_rels/${workbookPath.slice(workbookPath.lastIndexOf("/") + 1)}.rels`;
    if (!this.zip.has(relsPath)) return null;
    let found: string | null = null;
    parseXml(this.text(relsPath), {
      open: (name, a) => {
        if (name === "Relationship" && a.Type?.endsWith(suffix) && a.Target) found = a.Target;
      },
    });
    void rels;
    return found ? resolveTarget(workbookPath, found) : null;
  }

  private loadStyles(workbookPath: string, rels: Map<string, string>) {
    const path = this.relTargetByType(workbookPath, rels, "/styles");
    if (!path || !this.zip.has(path)) return;
    const custom = new Map<number, string>();
    const xfs: string[] = [];
    let inCellXfs = false;
    parseXml(this.text(path), {
      open: (name, a) => {
        if (name === "numFmt" && a.numFmtId) custom.set(Number(a.numFmtId), a.formatCode ?? "");
        else if (name === "cellXfs") inCellXfs = true;
        else if (name === "xf" && inCellXfs) {
          const id = Number(a.numFmtId ?? 0);
          xfs.push(custom.get(id) ?? BUILTIN_FMT[id] ?? "General");
        }
      },
      close: (name) => {
        if (name === "cellXfs") inCellXfs = false;
      },
    });
    this.numFmtByStyle = xfs;
  }

  private loadSharedStrings(workbookPath: string, rels: Map<string, string>) {
    const path = this.relTargetByType(workbookPath, rels, "/sharedStrings");
    if (!path || !this.zip.has(path)) {
      this.sharedStrings = [];
      return;
    }
    const out: string[] = [];
    let cur: string[] | null = null;
    let inT = false;
    let skipDepth = 0;
    parseXml(
      this.text(path),
      {
        open: (name, _a, selfClosing) => {
          if (name === "si") cur = [];
          else if (name === "rPh" || name === "phoneticPr") {
            if (!selfClosing) skipDepth++;
          } else if (name === "t" && !selfClosing) inT = true;
        },
        close: (name) => {
          if (name === "si") {
            out.push((cur ?? []).join(""));
            cur = null;
          } else if (name === "rPh") skipDepth = Math.max(0, skipDepth - 1);
          else if (name === "t") inT = false;
        },
        text: (t) => {
          if (inT && cur && skipDepth === 0) cur.push(t);
        },
      },
      () => this.checkTime(),
    );
    this.sharedStrings = out;
  }

  readSheet(name: string): SheetData {
    const info = this.sheets.find((s) => s.name === name);
    if (!info) throw new WorkbookError("Sheet tidak ditemukan.");
    try {
      const rows = new Map<number, Map<number, Cell>>();
      let maxRow = 0;
      let maxCol = 0;
      let rowNum = 0;
      let cellRef: { col: number; type: string; style: number } | null = null;
      // Kolom sel terakhir pada baris berjalan — untuk sel tanpa atribut `r` (diizinkan spesifikasi).
      let lastCol = 0;
      let value: string[] = [];
      let inV = false;
      let inIsT = false;
      let hasFormula = false;
      let dataRowCount = 0;
      const limits = this.limits;
      parseXml(
        this.text(info.target),
        {
          open: (tag, a, selfClosing) => {
            if (tag === "row") {
              rowNum = a.r !== undefined ? checkedRow(a.r) : rowNum + 1;
              lastCol = 0;
              if (rowNum > EXCEL_MAX_ROW) throw new WorkbookError("Referensi baris di luar batas Excel.");
            } else if (tag === "c") {
              const m = /^([A-Z]{1,3})(\d{1,7})$/i.exec(a.r ?? "");
              if (a.r !== undefined && !m) throw new WorkbookError("Referensi sel tidak valid.");
              const col = m ? columnIndex(m[1]!) : lastCol + 1;
              lastCol = col;
              if (col > EXCEL_MAX_COL) throw new WorkbookError("Referensi kolom di luar batas Excel.");
              if (m) rowNum = checkedRow(m[2]!);
              cellRef = { col, type: a.t ?? "n", style: Number(a.s ?? 0) };
              value = [];
              hasFormula = false;
              if (selfClosing) cellRef = null;
            } else if (tag === "f") hasFormula = true;
            else if (tag === "v" && !selfClosing) inV = true;
            else if (tag === "t" && cellRef?.type === "inlineStr" && !selfClosing) inIsT = true;
          },
          close: (tag) => {
            if (tag === "v") inV = false;
            else if (tag === "t") inIsT = false;
            else if (tag === "c" && cellRef) {
              const raw0 = value.join("");
              const numFmt = this.numFmtByStyle[cellRef.style] ?? "General";
              let kind: CellKind;
              let raw = raw0;
              switch (cellRef.type) {
                case "s": {
                  const idx = Number(raw0);
                  const list = this.sharedStrings ?? [];
                  if (!/^\d+$/.test(raw0) || idx >= list.length) throw new WorkbookError("Berkas Excel rusak (referensi teks bersama tidak valid).");
                  raw = list[idx]!;
                  kind = "string";
                  break;
                }
                case "str":
                case "inlineStr":
                  kind = "string";
                  break;
                case "b":
                  kind = "boolean";
                  break;
                case "e":
                  kind = "error";
                  break;
                case "d":
                  kind = "date";
                  break;
                default:
                  kind = isDateFormat(numFmt) && raw0 !== "" ? "date" : "number";
              }
              if (raw !== "" || hasFormula) {
                if (cellRef.col > limits.maxColumns) throw new WorkbookError(`Sheet memiliki terlalu banyak kolom (maksimal ${limits.maxColumns}).`);
                if (raw.length > limits.maxCellChars) throw new WorkbookError(`Sel ${columnLetter(cellRef.col)}${rowNum} terlalu panjang (maksimal ${limits.maxCellChars} karakter).`);
                let row = rows.get(rowNum);
                if (!row) {
                  row = new Map();
                  rows.set(rowNum, row);
                  dataRowCount++;
                  // +5 baris toleransi untuk header & judul di atas header.
                  if (dataRowCount > limits.maxDataRows + 5) throw new WorkbookError(`Jumlah baris melebihi batas ${limits.maxDataRows.toLocaleString("id-ID")} baris data.`);
                }
                row.set(cellRef.col, { kind, raw, formula: hasFormula, numFmt });
                if (rowNum > maxRow) maxRow = rowNum;
                if (cellRef.col > maxCol) maxCol = cellRef.col;
              }
              cellRef = null;
            }
          },
          text: (t) => {
            if (cellRef && (inV || inIsT)) value.push(t);
          },
        },
        () => this.checkTime(),
      );
      this.checkTime();
      return { name, rows, maxRow, maxCol };
    } catch (err) {
      throw toWorkbookError(err);
    }
  }
}

function checkedRow(value: string): number {
  if (!/^\d{1,7}$/.test(value)) throw new WorkbookError("Referensi baris tidak valid.");
  const n = Number(value);
  if (n < 1 || n > EXCEL_MAX_ROW) throw new WorkbookError("Referensi baris di luar batas Excel.");
  return n;
}

function toWorkbookError(err: unknown): WorkbookError {
  if (err instanceof WorkbookError) return err;
  if (err instanceof ZipError || err instanceof XmlError) return new WorkbookError(err.message);
  return new WorkbookError("Berkas Excel rusak atau tidak dapat dibaca.");
}
