import { createHash } from "node:crypto";
import { recordAudit } from "@/modules/audit";
import { db, type Prisma } from "@/shared/db";
import type { PersonKind } from "@/shared/domain/administrative-sort";
import { AppError } from "@/shared/errors";
import { parseNip, searchKey, tidyText, type NormalizedPerson } from "../domain/identity";
import {
  cellToText,
  classifyRows,
  computeChanges,
  applyLevelPolicy,
  countOutcomes,
  detectHeaderRow,
  identityNameKey,
  mapColumns,
  TEMPLATE_COLUMNS,
  FIELD_LABEL,
  type CellText,
  type ClassifiedRow,
  type ExistingPerson,
  type ExistingUnit,
  type HeaderCell,
  type ImportField,
  type ImportOutcome,
  type OutcomeCounts,
  type RawRow,
  type RowData,
} from "../domain/import";
import { DEFAULT_XLSX_LIMITS, WorkbookError, XlsxWorkbook, columnLetter, type SheetData } from "../infrastructure/xlsx/reader";
import { derivedColumns, type Actor } from "./person-service";

export const IMPORT_LIMITS = {
  /** Batas awal Readiness Review §6.3; berkas aktual 0,16 MB / 3.174 baris (docs/milestones/M2/02). */
  maxFileBytes: 5 * 1024 * 1024,
  maxDataRows: 10_000,
  /** Masa berlaku pratinjau (data staging pribadi): 60 menit. */
  ttlMs: 60 * 60 * 1000,
  maxFileNameChars: 150,
} as const;

const KIND_TO_IMPORT: Record<PersonKind, "MASTER_INTERNAL" | "MASTER_EXTERNAL"> = { INTERNAL: "MASTER_INTERNAL", EXTERNAL: "MASTER_EXTERNAL" };
const IMPORT_TO_KIND: Record<"MASTER_INTERNAL" | "MASTER_EXTERNAL", PersonKind> = { MASTER_INTERNAL: "INTERNAL", MASTER_EXTERNAL: "EXTERNAL" };
/** Batch impor master saja — batch jadwal (SCHEDULE, M3) tidak dapat diakses lewat API impor master. */
const MASTER_IMPORT_KINDS: Array<"MASTER_INTERNAL" | "MASTER_EXTERNAL"> = ["MASTER_INTERNAL", "MASTER_EXTERNAL"];

export type PreviewRequest = {
  kind: PersonKind;
  fileName: string;
  bytes: Buffer;
  sheetName?: string | null;
  mapping?: Partial<Record<ImportField, number>> | null;
};

export type PreviewResponse =
  | { status: "PREVIEW"; batchId: string }
  | { status: "NEEDS_SHEET"; sheets: string[] }
  | {
      status: "NEEDS_MAPPING";
      sheetName: string;
      headerRow: number;
      headers: Array<{ col: number; letter: string; text: string }>;
      mapping: Partial<Record<ImportField, number>>;
      ambiguous: Partial<Record<ImportField, number[]>>;
      fields: ImportField[];
    };

export class ImportFileError extends AppError {
  constructor(message: string) {
    super("VALIDATION_FAILED", { message });
  }
}

/** Nama berkas hanya untuk tampilan ringkasan: tanpa path, karakter kontrol, dibatasi panjang. */
export function sanitizeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const clean = base.replace(/[\u0000-\u001f\u007f<>"]/g, "").trim();
  return clean.slice(0, IMPORT_LIMITS.maxFileNameChars) || "berkas.xlsx";
}

export function checkFileEnvelope(fileName: string, bytes: Buffer): void {
  if (!/\.xlsx$/i.test(fileName)) {
    if (/\.(xls|csv|xlsm|xlsb|ods)$/i.test(fileName)) throw new AppError("UNSUPPORTED_FILE", { message: "Hanya berkas Excel .xlsx yang diterima (bukan .xls, .xlsm, .xlsb, .csv, atau .ods)." });
    throw new AppError("UNSUPPORTED_FILE");
  }
  if (bytes.length === 0) throw new ImportFileError("Berkas kosong.");
  if (bytes.length > IMPORT_LIMITS.maxFileBytes) throw new AppError("PAYLOAD_TOO_LARGE", { message: "Ukuran berkas melebihi batas 5 MB." });
  // Format aktual: XLSX = arsip ZIP ("PK\x03\x04"). Berkas OLE (.xls lama) diberi pesan khusus.
  if (bytes.readUInt32BE(0) === 0xd0cf11e0) throw new AppError("UNSUPPORTED_FILE", { message: "Berkas adalah format Excel lama (.xls) atau terenkripsi. Simpan ulang sebagai .xlsx." });
  if (bytes.readUInt32LE(0) !== 0x04034b50) throw new AppError("UNSUPPORTED_FILE", { message: "Isi berkas bukan workbook Excel .xlsx yang valid." });
}

function headerCells(sheet: SheetData, row: number): HeaderCell[] {
  const r = sheet.rows.get(row);
  if (!r) return [];
  return [...r.entries()].sort((a, b) => a[0] - b[0]).map(([col, c]) => ({ col, text: c.kind === "string" || c.kind === "number" ? c.raw : "" }));
}

function topRows(sheet: SheetData) {
  const rows: Array<{ row: number; cells: HeaderCell[] }> = [];
  for (let r = 1; r <= Math.min(sheet.maxRow, 10); r++) rows.push({ row: r, cells: headerCells(sheet, r) });
  return rows;
}

export function extractRows(kind: PersonKind, sheet: SheetData, headerRow: number, mapping: Partial<Record<ImportField, number>>): { rows: RawRow[]; blankRows: number } {
  const rows: RawRow[] = [];
  // Hanya baris yang benar-benar ada (urut) — tidak pernah memindai rentang kosong hingga maxRow
  // (closeout M2: referensi baris raksasa tidak lagi memicu perulangan panjang).
  const present = [...sheet.rows.keys()].filter((r) => r > headerRow).sort((a, b) => a - b);
  const lastRow = present.length > 0 ? present[present.length - 1]! : headerRow;
  for (const r of present) {
    const cells = sheet.rows.get(r);
    if (!cells || [...cells.values()].every((c) => !c.formula && c.raw.trim() === "")) continue;
    const values: Partial<Record<ImportField, CellText>> = {};
    for (const f of TEMPLATE_COLUMNS[kind]) {
      const col = mapping[f];
      values[f] = col === undefined ? { text: "", issue: null } : cellToText(f, cells.get(col));
    }
    // Baris yang hanya berisi kolom diabaikan (mis. nomor urut) dianggap kosong.
    if (Object.values(values).every((v) => !v?.issue && !v?.text.trim())) continue;
    rows.push({ rowNumber: r, values });
  }
  // Baris kosong = seluruh baris antara header dan baris terakhir yang bukan baris data.
  return { rows, blankRows: lastRow - headerRow - rows.length };
}

function toExisting(p: {
  id: string; kind: PersonKind; fullName: string; nip: string | null; positionTitle: string; institution: string | null;
  rankScheme: "PNS" | "PPPK" | null; rankGrade: string | null; positionLevel: ExistingPerson["positionLevel"]; positionLevelSource: "AUTO" | "MANUAL";
  status: "ACTIVE" | "INACTIVE"; version: number; workUnit: { name: string } | null;
}): ExistingPerson {
  return {
    id: p.id, kind: p.kind, name: p.fullName, nip: p.nip, positionTitle: p.positionTitle, unitName: p.workUnit?.name ?? null, institution: p.institution,
    rankScheme: p.rankScheme, rankGrade: p.rankGrade, positionLevel: p.positionLevel, positionLevelSource: p.positionLevelSource, status: p.status, version: p.version,
  };
}

const PERSON_SELECT = {
  id: true, kind: true, fullName: true, nip: true, positionTitle: true, institution: true, rankScheme: true, rankGrade: true,
  positionLevel: true, positionLevelSource: true, status: true, version: true, workUnit: { select: { name: true } },
} as const;

type Client = Prisma.TransactionClient | ReturnType<typeof db>;

async function loadContext(client: Client, kind: PersonKind, rows: RawRow[]) {
  // NIP dicari dengan aturan parse yang SAMA dengan klasifikasi (6–32 digit, DEC-106) — bukan hanya 18 digit.
  const nips = [...new Set(rows.flatMap((r) => {
    const p = parseNip(r.values.nip?.text);
    return p.ok && p.nip ? [p.nip] : [];
  }))];
  const byNip = new Map<string, ExistingPerson>();
  for (let i = 0; i < nips.length; i += 2000) {
    const chunk = await client.person.findMany({ where: { nip: { in: nips.slice(i, i + 2000) } }, select: PERSON_SELECT });
    for (const p of chunk) byNip.set(p.nip!, toExisting(p));
  }
  const keys = new Set(rows.map((r) => identityNameKey(tidyText(r.values.name?.text ?? ""))).filter(Boolean));
  const byName = new Map<string, ExistingPerson[]>();
  if (keys.size > 0) {
    const all = await client.person.findMany({ where: { kind }, select: PERSON_SELECT });
    for (const p of all) {
      const k = identityNameKey(p.fullName);
      if (!keys.has(k)) continue;
      byName.set(k, [...(byName.get(k) ?? []), toExisting(p)]);
    }
  }
  const units = await client.workUnit.findMany({ select: { id: true, name: true, nameKey: true, isActive: true } });
  const unitsByKey = new Map<string, ExistingUnit>(units.map((u) => [u.nameKey, { id: u.id, name: u.name, key: u.nameKey, isActive: u.isActive }]));
  return { existingByNip: byNip, existingByNameKey: byName, unitsByKey };
}

export function newUnitsFrom(rows: ClassifiedRow[], unitsByKey: Map<string, ExistingUnit>): Array<{ name: string; key: string; rows: number }> {
  const m = new Map<string, { name: string; key: string; rows: number }>();
  for (const r of rows) {
    if (!r.data?.unitKey || unitsByKey.has(r.data.unitKey)) continue;
    const cur = m.get(r.data.unitKey);
    if (cur) cur.rows++;
    else m.set(r.data.unitKey, { name: r.data.unitName!, key: r.data.unitKey, rows: 1 });
  }
  return [...m.values()].sort((a, b) => a.key.localeCompare(b.key));
}

export async function purgeExpiredImports(now: Date = new Date()): Promise<number> {
  const expired = await db().importBatch.findMany({ where: { status: "PREVIEW", expiresAt: { lte: now } }, select: { id: true } });
  if (expired.length === 0) return 0;
  const ids = expired.map((b) => b.id);
  await db().$transaction([
    db().importRow.deleteMany({ where: { batchId: { in: ids } } }),
    db().importBatch.updateMany({ where: { id: { in: ids }, status: "PREVIEW" }, data: { status: "EXPIRED", decidedAt: now } }),
  ]);
  return ids.length;
}

export type ImportAnalysis = {
  status: "ANALYZED";
  kind: PersonKind;
  fileName: string;
  sha256: string;
  sheetName: string;
  classified: ClassifiedRow[];
  counts: OutcomeCounts;
  newUnits: Array<{ name: string; key: string; rows: number }>;
  columnMapping: {
    fields: Record<string, { col: number; letter: string; header: string }>;
    ignored: Array<{ col: number; letter: string; header: string }>;
    headerRow: number;
    blankRows: number;
  };
};

/**
 * Analisis impor TANPA menulis ke basis data (hanya membaca master untuk klasifikasi).
 * Dipakai pratinjau (yang kemudian menyimpan staging) dan uji kering `npm run master:dry-run`,
 * sehingga keduanya memakai aturan yang identik.
 */
export async function analyzeImport(req: PreviewRequest): Promise<ImportAnalysis | Exclude<PreviewResponse, { status: "PREVIEW" }>> {
  const fileName = sanitizeFileName(req.fileName);
  checkFileEnvelope(fileName, req.bytes);
  const sha256 = createHash("sha256").update(req.bytes).digest("hex");
  let wb: XlsxWorkbook;
  try {
    wb = new XlsxWorkbook(req.bytes, { ...DEFAULT_XLSX_LIMITS, maxDataRows: IMPORT_LIMITS.maxDataRows });
  } catch (err) {
    if (err instanceof WorkbookError) throw new ImportFileError(err.message);
    throw err;
  }
  const kind = req.kind;
  const visible = wb.sheets.filter((s) => !s.hidden);
  let sheet: SheetData | null = null;
  let headerRow: number | null = null;
  const readSheet = (name: string) => {
    try {
      return wb.readSheet(name);
    } catch (err) {
      if (err instanceof WorkbookError) throw new ImportFileError(err.message);
      throw err;
    }
  };
  if (req.sheetName) {
    const info = wb.sheets.find((s) => s.name === req.sheetName);
    if (!info) throw new ImportFileError("Sheet yang dipilih tidak ditemukan.");
    sheet = readSheet(info.name);
    headerRow = detectHeaderRow(kind, topRows(sheet));
  } else {
    const candidates: Array<{ sheet: SheetData; headerRow: number }> = [];
    for (const s of visible) {
      const data = readSheet(s.name);
      const h = detectHeaderRow(kind, topRows(data));
      if (h !== null) candidates.push({ sheet: data, headerRow: h });
    }
    if (candidates.length > 1) return { status: "NEEDS_SHEET", sheets: candidates.map((c) => c.sheet.name) };
    if (candidates.length === 1) ({ sheet, headerRow } = candidates[0]!);
  }
  const expected = TEMPLATE_COLUMNS[kind].map((f) => FIELD_LABEL[f]).join(", ");
  if (!sheet || headerRow === null) throw new ImportFileError(`Header kolom tidak ditemukan. Baris judul harus memuat kolom: ${expected}.`);
  const cells = headerCells(sheet, headerRow);
  const mapping = mapColumns(kind, headerRow, cells, req.mapping ?? undefined);
  if (mapping.missing.length > 0 && Object.keys(mapping.ambiguous).length === 0) {
    throw new ImportFileError(`Kolom wajib tidak ditemukan: ${mapping.missing.map((f) => FIELD_LABEL[f]).join(", ")}. Kolom yang diharapkan: ${expected}.`);
  }
  if (Object.keys(mapping.ambiguous).length > 0 || mapping.missing.length > 0) {
    return {
      status: "NEEDS_MAPPING",
      sheetName: sheet.name,
      headerRow,
      headers: cells.filter((c) => c.text.trim()).map((c) => ({ col: c.col, letter: columnLetter(c.col), text: c.text.trim().slice(0, 80) })),
      mapping: mapping.mapping,
      ambiguous: Object.fromEntries(Object.entries(mapping.ambiguous).map(([f, l]) => [f, l!.map((c) => c.col)])),
      fields: TEMPLATE_COLUMNS[kind],
    };
  }
  const { rows, blankRows } = extractRows(kind, sheet, headerRow, mapping.mapping);
  if (rows.length === 0) throw new ImportFileError("Berkas tidak berisi baris data.");
  if (rows.length > IMPORT_LIMITS.maxDataRows) throw new ImportFileError(`Jumlah baris data melebihi batas ${IMPORT_LIMITS.maxDataRows.toLocaleString("id-ID")} baris.`);

  const ctx = await loadContext(db(), kind, rows);
  const classified = classifyRows(rows, { kind, ...ctx });
  const counts = countOutcomes(classified);
  const newUnits = kind === "INTERNAL" ? newUnitsFrom(classified, ctx.unitsByKey) : [];
  const columnMapping = {
    fields: Object.fromEntries(Object.entries(mapping.mapping).map(([f, col]) => [f, { col, letter: columnLetter(col), header: cells.find((c) => c.col === col)?.text ?? "" }])),
    ignored: [...mapping.ignored, ...mapping.unknown].map((c) => ({ col: c.col, letter: columnLetter(c.col), header: c.text.slice(0, 80) })),
    headerRow,
    blankRows,
  };
  return { status: "ANALYZED", kind, fileName, sha256, sheetName: sheet.name, classified, counts, newUnits, columnMapping };
}

export async function previewImport(req: PreviewRequest, actor: Actor, now: Date = new Date()): Promise<PreviewResponse> {
  await purgeExpiredImports(now);
  const analysis = await analyzeImport(req);
  if (analysis.status !== "ANALYZED") return analysis;
  const { kind, fileName, sha256, classified, counts, newUnits, columnMapping } = analysis;
  const sheetName = analysis.sheetName;
  const batch = await db().$transaction(
    async (tx) => {
      const b = await tx.importBatch.create({
        data: {
          kind: KIND_TO_IMPORT[kind],
          fileName,
          fileSha256: sha256,
          sheetName: sheetName.slice(0, 100),
          totalRows: classified.length,
          counts,
          columnMapping,
          newUnits,
          createdBySession: actor.sessionId,
          expiresAt: new Date(now.getTime() + IMPORT_LIMITS.ttlMs),
        },
      });
      for (let i = 0; i < classified.length; i += 1000) {
        await tx.importRow.createMany({
          data: classified.slice(i, i + 1000).map((r) => ({
            batchId: b.id,
            rowNumber: r.rowNumber,
            outcome: r.outcome,
            data: { raw: r.raw, value: r.data, changes: r.changes, conflictType: r.conflictType } as Prisma.InputJsonValue,
            messages: r.messages,
            targetPersonId: r.targetPersonId,
            targetVersion: r.targetVersion,
            candidates: r.candidates.length ? r.candidates : undefined,
          })),
        });
      }
      await recordAudit(
        {
          actorKind: "ADMIN",
          actorSessionId: actor.sessionId,
          action: "master.import.preview",
          entityType: "import_batch",
          entityId: b.id,
          changes: { kind, fileSha256: sha256, totalRows: classified.length, counts, newUnits: newUnits.length },
          requestId: actor.requestId ?? null,
        },
        tx,
      );
      return b;
    },
    { timeout: 60_000, maxWait: 10_000 },
  );
  return { status: "PREVIEW", batchId: batch.id };
}

export type PreviewRowView = {
  rowNumber: number;
  outcome: ImportOutcome;
  raw: Partial<Record<ImportField, string>>;
  value: RowData | null;
  changes: ClassifiedRow["changes"];
  messages: ClassifiedRow["messages"];
  candidates: ClassifiedRow["candidates"];
  conflictType: ClassifiedRow["conflictType"];
  resolution: "MATCH_EXISTING" | "CREATE_NEW" | null;
  resolutionPersonId: string | null;
};

export type BatchSummary = {
  id: string;
  kind: PersonKind;
  status: "PREVIEW" | "COMMITTED" | "ABANDONED" | "EXPIRED";
  fileName: string;
  sheetName: string;
  totalRows: number;
  counts: OutcomeCounts;
  columnMapping: {
    fields: Record<string, { col: number; letter: string; header: string }>;
    ignored: Array<{ col: number; letter: string; header: string }>;
    headerRow: number;
    blankRows: number;
  };
  newUnits: Array<{ name: string; key: string; rows: number }>;
  newUnitsConfirmed: boolean;
  expiresAt: string;
  createdAt: string;
  unresolved: { possibleDuplicates: number; conflicts: number };
  blockers: string[];
  canCommit: boolean;
};

async function summarize(batchId: string, now: Date): Promise<BatchSummary> {
  const b = await db().importBatch.findFirst({ where: { id: batchId, kind: { in: MASTER_IMPORT_KINDS } } });
  if (!b) throw new AppError("NOT_FOUND");
  const [pd, cf, cfResolvable] = await Promise.all([
    db().importRow.count({ where: { batchId, outcome: "POSSIBLE_DUPLICATE", resolution: null } }),
    db().importRow.count({ where: { batchId, outcome: "CONFLICT", resolution: null } }),
    db().importRow.count({ where: { batchId, outcome: "CONFLICT", resolution: null, data: { path: ["conflictType"], equals: "NAME_MISMATCH" } } }),
  ]);
  const counts = b.counts as OutcomeCounts;
  const newUnits = b.newUnits as BatchSummary["newUnits"];
  const blockers: string[] = [];
  if (b.status !== "PREVIEW") blockers.push("Pratinjau ini tidak lagi aktif.");
  else if (b.expiresAt <= now) blockers.push("Pratinjau sudah kedaluwarsa. Unggah ulang berkas.");
  if (counts.ERROR > 0) blockers.push(`${counts.ERROR} baris GALAT harus diperbaiki di berkas sumber.`);
  if (counts.DUPLICATE_IN_FILE > 0) blockers.push(`${counts.DUPLICATE_IN_FILE} baris GANDA DALAM BERKAS harus diperbaiki di berkas sumber.`);
  if (cf > 0) {
    const unresolvable = cf - cfResolvable;
    blockers.push(
      unresolvable > 0
        ? `${cf} baris KONFLIK belum diselesaikan (${unresolvable} di antaranya NIP terdaftar di database lain dan harus diperbaiki di sumber).`
        : `${cf} baris KONFLIK belum diselesaikan.`,
    );
  }
  if (pd > 0) blockers.push(`${pd} baris KEMUNGKINAN GANDA belum diputuskan.`);
  if (newUnits.length > 0 && !b.newUnitsConfirmed) blockers.push(`${newUnits.length} unit kerja baru belum dikonfirmasi.`);
  return {
    id: b.id,
    kind: IMPORT_TO_KIND[b.kind as "MASTER_INTERNAL" | "MASTER_EXTERNAL"],
    status: b.status,
    fileName: b.fileName,
    sheetName: b.sheetName,
    totalRows: b.totalRows,
    counts,
    columnMapping: b.columnMapping as BatchSummary["columnMapping"],
    newUnits,
    newUnitsConfirmed: b.newUnitsConfirmed,
    expiresAt: b.expiresAt.toISOString(),
    createdAt: b.createdAt.toISOString(),
    unresolved: { possibleDuplicates: pd, conflicts: cf },
    blockers,
    canCommit: blockers.length === 0,
  };
}

export async function getImportPreview(
  batchId: string,
  opts: { outcome?: ImportOutcome | "PROBLEMS" | null; page?: number; pageSize?: number } = {},
  now: Date = new Date(),
): Promise<{ summary: BatchSummary; rows: PreviewRowView[]; total: number; page: number; pageCount: number }> {
  await purgeExpiredImports(now);
  const summary = await summarize(batchId, now);
  const pageSize = Math.min(Math.max(opts.pageSize ?? 50, 10), 200);
  const where: Prisma.ImportRowWhereInput = { batchId };
  if (opts.outcome === "PROBLEMS") where.outcome = { in: ["ERROR", "DUPLICATE_IN_FILE", "CONFLICT", "POSSIBLE_DUPLICATE"] };
  else if (opts.outcome) where.outcome = opts.outcome;
  const total = await db().importRow.count({ where });
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(1, opts.page ?? 1), pageCount);
  const rows = await db().importRow.findMany({ where, orderBy: { rowNumber: "asc" }, skip: (page - 1) * pageSize, take: pageSize });
  return {
    summary,
    total,
    page,
    pageCount,
    rows: rows.map((r) => {
      const d = r.data as { raw: PreviewRowView["raw"]; value: RowData | null; changes: PreviewRowView["changes"]; conflictType: PreviewRowView["conflictType"] };
      return {
        rowNumber: r.rowNumber,
        outcome: r.outcome,
        raw: d.raw,
        value: d.value,
        changes: d.changes ?? [],
        messages: r.messages as PreviewRowView["messages"],
        candidates: (r.candidates as PreviewRowView["candidates"] | null) ?? [],
        conflictType: d.conflictType ?? null,
        resolution: r.resolution,
        resolutionPersonId: r.resolutionPersonId,
      };
    }),
  };
}

async function activeBatch(batchId: string, now: Date) {
  const b = await db().importBatch.findFirst({ where: { id: batchId, kind: { in: MASTER_IMPORT_KINDS } } });
  if (!b) throw new AppError("NOT_FOUND");
  if (b.status === "EXPIRED" || (b.status === "PREVIEW" && b.expiresAt <= now)) throw new AppError("IMPORT_EXPIRED");
  if (b.status !== "PREVIEW") throw new AppError("IMPORT_BLOCKED", { message: "Pratinjau ini sudah diproses atau dibatalkan." });
  return b;
}

/** Keputusan admin atas KEMUNGKINAN GANDA atau KONFLIK nama (tidak pernah otomatis). */
export async function resolveImportRow(
  batchId: string,
  rowNumber: number,
  resolution: "MATCH_EXISTING" | "CREATE_NEW" | null,
  personId: string | null,
  actor: Actor,
  now: Date = new Date(),
): Promise<void> {
  await activeBatch(batchId, now);
  const row = await db().importRow.findUnique({ where: { batchId_rowNumber: { batchId, rowNumber } } });
  if (!row) throw new AppError("NOT_FOUND");
  const d = row.data as { conflictType?: string | null };
  if (row.outcome === "POSSIBLE_DUPLICATE") {
    if (resolution === "MATCH_EXISTING") {
      const cands = (row.candidates as Array<{ id: string }> | null) ?? [];
      if (!personId || !cands.some((c) => c.id === personId)) throw new AppError("VALIDATION_FAILED", { message: "Pilih salah satu data kandidat di master." });
    }
  } else if (row.outcome === "CONFLICT" && d.conflictType === "NAME_MISMATCH") {
    if (resolution === "CREATE_NEW") throw new AppError("VALIDATION_FAILED", { message: "NIP yang sama tidak dapat dibuat sebagai identitas baru." });
    personId = row.targetPersonId;
  } else {
    throw new AppError("VALIDATION_FAILED", { message: "Baris ini tidak memerlukan keputusan." });
  }
  await db().$transaction(async (tx) => {
    await tx.importRow.update({
      where: { id: row.id },
      data: { resolution, resolutionPersonId: resolution === "MATCH_EXISTING" ? personId : null },
    });
    await recordAudit(
      {
        actorKind: "ADMIN",
        actorSessionId: actor.sessionId,
        action: "master.import.resolve",
        entityType: "import_batch",
        entityId: batchId,
        changes: { rowNumber, outcome: row.outcome, resolution, personId: resolution === "MATCH_EXISTING" ? personId : null },
        requestId: actor.requestId ?? null,
      },
      tx,
    );
  });
}

/** Tindakan massal EKSPLISIT: cocokkan baris tanpa NIP yang identik (nama+jabatan+unit) dengan tepat satu kandidat. */
export async function resolveIdenticalMatches(batchId: string, actor: Actor, now: Date = new Date()): Promise<number> {
  await activeBatch(batchId, now);
  const rows = await db().importRow.findMany({ where: { batchId, outcome: "POSSIBLE_DUPLICATE", resolution: null } });
  const updates = rows
    .map((r) => ({ r, exact: ((r.candidates as Array<{ id: string; exact: boolean }> | null) ?? []).filter((c) => c.exact) }))
    .filter((x) => x.exact.length === 1);
  await db().$transaction(async (tx) => {
    for (const { r, exact } of updates) {
      await tx.importRow.update({ where: { id: r.id }, data: { resolution: "MATCH_EXISTING", resolutionPersonId: exact[0]!.id } });
    }
    await recordAudit(
      { actorKind: "ADMIN", actorSessionId: actor.sessionId, action: "master.import.resolve", entityType: "import_batch", entityId: batchId, changes: { bulk: "IDENTICAL_MATCH", rows: updates.length }, requestId: actor.requestId ?? null },
      tx,
    );
  });
  return updates.length;
}

export async function confirmNewUnits(batchId: string, confirmed: boolean, actor: Actor, now: Date = new Date()): Promise<void> {
  const b = await activeBatch(batchId, now);
  await db().$transaction(async (tx) => {
    await tx.importBatch.update({ where: { id: batchId }, data: { newUnitsConfirmed: confirmed } });
    await recordAudit(
      {
        actorKind: "ADMIN",
        actorSessionId: actor.sessionId,
        action: "master.import.confirm_units",
        entityType: "import_batch",
        entityId: batchId,
        changes: { confirmed, units: (b.newUnits as unknown[]).length },
        requestId: actor.requestId ?? null,
      },
      tx,
    );
  });
}

export async function abandonImport(batchId: string, actor: Actor, now: Date = new Date()): Promise<void> {
  const b = await db().importBatch.findFirst({ where: { id: batchId, kind: { in: MASTER_IMPORT_KINDS } } });
  if (!b) throw new AppError("NOT_FOUND");
  if (b.status !== "PREVIEW") return;
  await db().$transaction(async (tx) => {
    await tx.importRow.deleteMany({ where: { batchId } });
    await tx.importBatch.update({ where: { id: batchId }, data: { status: "ABANDONED", decidedAt: now } });
    await recordAudit({ actorKind: "ADMIN", actorSessionId: actor.sessionId, action: "master.import.abandon", entityType: "import_batch", entityId: batchId, changes: { totalRows: b.totalRows }, requestId: actor.requestId ?? null }, tx);
  });
}

export type CommitSummary = { created: number; updated: number; unchanged: number; unitsCreated: number };

function normalizedFromData(kind: PersonKind, d: RowData): NormalizedPerson {
  return {
    kind,
    name: d.name,
    nip: d.nip,
    positionTitle: d.positionTitle,
    unitName: d.unitName,
    institution: d.institution,
    rank: d.rankScheme && d.rankGrade ? { scheme: d.rankScheme, grade: d.rankGrade } : null,
    positionLevel: d.positionLevel,
    positionLevelSource: d.positionLevelSource,
    detectedLevel: d.detectedLevel,
    actingPrefix: false,
    birthDate: d.birthDate,
    notes: [],
  };
}

/**
 * Commit ATOMIK (DEC-096): satu transaksi; tabel person & work_unit dikunci terhadap penulisan lain;
 * klasifikasi DIHITUNG ULANG terhadap data terkini dan dibandingkan dengan pratinjau. Bila ada yang
 * berubah, ada blokir, atau penyimpanan gagal → rollback seluruh batch.
 */
export async function commitImport(batchId: string, actor: Actor, now: Date = new Date()): Promise<CommitSummary> {
  await activeBatch(batchId, now);
  const summary = await summarize(batchId, now);
  if (!summary.canCommit) throw new AppError("IMPORT_BLOCKED", { message: `Impor ditahan: ${summary.blockers.join(" ")}` });
  const kind = summary.kind;
  const result = await db().$transaction(
    async (tx) => {
      await tx.$executeRaw`LOCK TABLE "person", "work_unit" IN SHARE ROW EXCLUSIVE MODE`;
      const locked = await tx.$queryRaw<Array<{ status: string; expires_at: Date }>>`SELECT "status", "expires_at" FROM "import_batch" WHERE "id" = ${batchId}::uuid FOR UPDATE`;
      if (!locked[0] || locked[0].status !== "PREVIEW") throw new AppError("IMPORT_BLOCKED", { message: "Pratinjau ini sudah diproses atau dibatalkan." });
      if (locked[0].expires_at <= now) throw new AppError("IMPORT_EXPIRED");
      const stored = await tx.importRow.findMany({ where: { batchId }, orderBy: { rowNumber: "asc" } });

      // Validasi ulang terhadap kondisi database saat ini.
      const raws: RawRow[] = stored.map((r) => {
        const raw = (r.data as { raw: Partial<Record<ImportField, string>> }).raw;
        return { rowNumber: r.rowNumber, values: Object.fromEntries(Object.entries(raw).map(([f, t]) => [f, { text: t ?? "", issue: null }])) as RawRow["values"] };
      });
      const ctx = await loadContext(tx, kind, raws);
      const fresh = classifyRows(raws, { kind, ...ctx });
      const changed = stored.filter((s, i) => {
        const f = fresh[i]!;
        if (s.outcome === "ERROR") return false;
        return f.outcome !== s.outcome || f.targetPersonId !== s.targetPersonId || f.targetVersion !== s.targetVersion;
      });
      if (changed.length > 0) {
        throw new AppError("IMPORT_BLOCKED", {
          message: `Data master berubah setelah pratinjau dibuat (${changed.length} baris terdampak, mis. baris ${changed.slice(0, 5).map((c) => c.rowNumber).join(", ")}). Batalkan lalu unggah ulang berkas untuk pratinjau baru.`,
        });
      }

      // Unit kerja baru (sudah dikonfirmasi admin).
      let unitsCreated = 0;
      const unitIdByKey = new Map<string, string>([...ctx.unitsByKey.values()].map((u) => [u.key, u.id]));
      if (kind === "INTERNAL") {
        for (const u of newUnitsFrom(fresh, ctx.unitsByKey)) {
          const created = await tx.workUnit.create({ data: { name: u.name, nameKey: u.key, nameSearch: searchKey(u.name), source: "IMPORT" } });
          unitIdByKey.set(u.key, created.id);
          unitsCreated++;
          await recordAudit(
            { actorKind: "ADMIN", actorSessionId: actor.sessionId, action: "master.work_unit.create", entityType: "work_unit", entityId: created.id, changes: { name: u.name, via: "import", batchId }, requestId: actor.requestId ?? null },
            tx,
          );
        }
      }

      const creates: Prisma.PersonCreateManyInput[] = [];
      let updated = 0;
      let unchanged = 0;
      const applyUpdate = async (personId: string, expectedVersion: number | null, data: RowData) => {
        const current = await tx.person.findUnique({ where: { id: personId }, select: PERSON_SELECT });
        if (!current || current.kind !== kind) throw new AppError("IMPORT_BLOCKED", { message: "Data master yang dicocokkan tidak lagi tersedia. Unggah ulang berkas." });
        if (expectedVersion !== null && current.version !== expectedVersion) throw new AppError("IMPORT_BLOCKED", { message: "Data master berubah setelah pratinjau. Unggah ulang berkas." });
        const existing = toExisting(current);
        const finalData = applyLevelPolicy(existing, data);
        if (computeChanges(existing, finalData, kind).length === 0) {
          unchanged++;
          return;
        }
        const v = normalizedFromData(kind, finalData);
        const res = await tx.person.updateMany({
          where: { id: personId, version: current.version },
          data: {
            fullName: v.name,
            positionTitle: v.positionTitle,
            workUnitId: kind === "INTERNAL" ? unitIdByKey.get(finalData.unitKey!)! : null,
            institution: kind === "EXTERNAL" ? v.institution : null,
            rankScheme: v.rank?.scheme ?? null,
            rankGrade: v.rank?.grade ?? null,
            positionLevel: v.positionLevel,
            positionLevelSource: v.positionLevelSource,
            ...derivedColumns(kind, { ...v, nip: current.nip }, personId),
            version: { increment: 1 },
          },
        });
        if (res.count !== 1) throw new AppError("IMPORT_BLOCKED", { message: "Data master berubah selama impor. Unggah ulang berkas." });
        updated++;
      };

      const createFrom = (d: RowData) => {
        const id = crypto.randomUUID();
        const v = normalizedFromData(kind, d);
        creates.push({
          id,
          kind,
          fullName: v.name,
          nip: v.nip,
          positionTitle: v.positionTitle,
          workUnitId: kind === "INTERNAL" ? unitIdByKey.get(d.unitKey!)! : null,
          institution: kind === "EXTERNAL" ? v.institution : null,
          rankScheme: v.rank?.scheme ?? null,
          rankGrade: v.rank?.grade ?? null,
          positionLevel: v.positionLevel,
          positionLevelSource: "AUTO",
          status: "ACTIVE",
          source: "IMPORT",
          ...derivedColumns(kind, v, id),
        });
      };

      for (const s of stored) {
        const d = (s.data as { value: RowData | null }).value;
        if (!d) throw new AppError("IMPORT_BLOCKED");
        switch (s.outcome) {
          case "SAME":
            unchanged++;
            break;
          case "CHANGED":
            await applyUpdate(s.targetPersonId!, s.targetVersion, d);
            break;
          case "CONFLICT":
            if (s.resolution !== "MATCH_EXISTING") throw new AppError("IMPORT_BLOCKED");
            await applyUpdate(s.targetPersonId!, s.targetVersion, d);
            break;
          case "POSSIBLE_DUPLICATE":
            if (s.resolution === "MATCH_EXISTING") await applyUpdate(s.resolutionPersonId!, null, d);
            else if (s.resolution === "CREATE_NEW") createFrom(d);
            else throw new AppError("IMPORT_BLOCKED");
            break;
          case "NEW":
            createFrom(d);
            break;
          default:
            throw new AppError("IMPORT_BLOCKED");
        }
      }
      for (let i = 0; i < creates.length; i += 1000) await tx.person.createMany({ data: creates.slice(i, i + 1000) });

      const out: CommitSummary = { created: creates.length, updated, unchanged, unitsCreated };
      await tx.importRow.deleteMany({ where: { batchId } });
      await tx.importBatch.update({ where: { id: batchId }, data: { status: "COMMITTED", decidedAt: now } });
      await recordAudit(
        { actorKind: "ADMIN", actorSessionId: actor.sessionId, action: "master.import.commit", entityType: "import_batch", entityId: batchId, changes: { kind, ...out, totalRows: stored.length }, requestId: actor.requestId ?? null },
        tx,
      );
      return out;
    },
    { timeout: 180_000, maxWait: 10_000 },
  );
  return result;
}

