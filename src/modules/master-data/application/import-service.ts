import { createHash } from "node:crypto";
import { recordAudit, recordAuditMany } from "@/modules/audit";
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

const PERSON_SCALAR_SELECT = {
  id: true,
  kind: true,
  fullName: true,
  nip: true,
  positionTitle: true,
  workUnitId: true,
  institution: true,
  rankScheme: true,
  rankGrade: true,
  positionLevel: true,
  positionLevelSource: true,
  status: true,
  version: true,
} as const;

type PersonScalar = {
  id: string;
  kind: PersonKind;
  fullName: string;
  nip: string | null;
  positionTitle: string;
  workUnitId: string | null;
  institution: string | null;
  rankScheme: "PNS" | "PPPK" | null;
  rankGrade: string | null;
  positionLevel: ExistingPerson["positionLevel"];
  positionLevelSource: "AUTO" | "MANUAL";
  status: "ACTIVE" | "INACTIVE";
  version: number;
};

type PersonScalarDbRow = {
  id: string;
  kind: PersonKind;
  full_name: string;
  nip: string | null;
  position_title: string;
  work_unit_id: string | null;
  institution: string | null;
  rank_scheme: "PNS" | "PPPK" | null;
  rank_grade: string | null;
  position_level: ExistingPerson["positionLevel"];
  position_level_source: "AUTO" | "MANUAL";
  status: "ACTIVE" | "INACTIVE";
  version: number;
};

function scalarToExisting(p: PersonScalar, unitNameById: Map<string, string>): ExistingPerson {
  return {
    id: p.id,
    kind: p.kind,
    name: p.fullName,
    nip: p.nip,
    positionTitle: p.positionTitle,
    unitName: p.workUnitId ? (unitNameById.get(p.workUnitId) ?? null) : null,
    institution: p.institution,
    rankScheme: p.rankScheme,
    rankGrade: p.rankGrade,
    positionLevel: p.positionLevel,
    positionLevelSource: p.positionLevelSource,
    status: p.status,
    version: p.version,
  };
}

function rawToExisting(p: PersonScalarDbRow, unitNameById: Map<string, string>): ExistingPerson {
  return {
    id: p.id,
    kind: p.kind,
    name: p.full_name,
    nip: p.nip,
    positionTitle: p.position_title,
    unitName: p.work_unit_id ? (unitNameById.get(p.work_unit_id) ?? null) : null,
    institution: p.institution,
    rankScheme: p.rank_scheme,
    rankGrade: p.rank_grade,
    positionLevel: p.position_level,
    positionLevelSource: p.position_level_source,
    status: p.status,
    version: p.version,
  };
}

type Client = Prisma.TransactionClient | ReturnType<typeof db>;

/**
 * M9.3B.2-R1 (OPT-2): muat konteks referensi tanpa join relasi berulang.
 * - `work_unit` dimuat sekali dan dipakai sebagai peta `unitNameById`.
 * - Pencarian NIP menggunakan satu kueri terparameterisasi `ANY($1::varchar[])` (mempertahankan aturan parseNip 6–32 digit & nol depan).
 * - Pemindaian nama `person` hanya dijalankan bila ada baris tanpa NIP (klasifikasi baris ber-NIP tidak pernah memakai `existingByNameKey`).
 */
async function loadContext(client: Client, kind: PersonKind, rows: RawRow[]) {
  const units = await client.workUnit.findMany({ select: { id: true, name: true, nameKey: true, isActive: true } });
  const unitsByKey = new Map<string, ExistingUnit>(units.map((u) => [u.nameKey, { id: u.id, name: u.name, key: u.nameKey, isActive: u.isActive }]));
  const unitNameById = new Map<string, string>(units.map((u) => [u.id, u.name]));

  // NIP dicari dengan aturan parse yang SAMA dengan klasifikasi (6–32 digit, DEC-106) — bukan hanya 18 digit.
  const nipsSet = new Set<string>();
  const keysWithoutNip = new Set<string>();
  for (const r of rows) {
    const p = parseNip(r.values.nip?.text);
    if (p.ok && p.nip) {
      nipsSet.add(p.nip);
    } else if (p.ok && !p.nip) {
      const k = identityNameKey(tidyText(r.values.name?.text ?? ""));
      if (k) keysWithoutNip.add(k);
    }
  }
  const nips = [...nipsSet];
  const byNip = new Map<string, ExistingPerson>();
  const byId = new Map<string, ExistingPerson>();
  if (nips.length > 0) {
    const found = await client.$queryRaw<PersonScalarDbRow[]>`
      SELECT "id", "kind"::text AS "kind", "full_name", "nip", "position_title", "work_unit_id", "institution",
             "rank_scheme"::text AS "rank_scheme", "rank_grade", "position_level"::text AS "position_level",
             "position_level_source"::text AS "position_level_source", "status"::text AS "status", "version"
      FROM "person"
      WHERE "nip" = ANY(${nips}::varchar[])`;
    for (const r of found) {
      const ex = rawToExisting(r, unitNameById);
      if (ex.nip) byNip.set(ex.nip, ex);
      byId.set(ex.id, ex);
    }
  }
  const byName = new Map<string, ExistingPerson[]>();
  if (keysWithoutNip.size > 0) {
    const all = await client.person.findMany({ where: { kind }, select: PERSON_SCALAR_SELECT });
    for (const p of all) {
      const ex = scalarToExisting(p, unitNameById);
      byId.set(ex.id, ex);
      const k = identityNameKey(p.fullName);
      if (!keysWithoutNip.has(k)) continue;
      const list = byName.get(k);
      if (list) list.push(ex);
      else byName.set(k, [ex]);
    }
  }
  return { existingByNip: byNip, existingByNameKey: byName, existingById: byId, unitsByKey, unitNameById };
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
  /** M9.3B.2-R1 (OPT-5): ringkasan terverifikasi dari audit_log saat status COMMITTED (tidak pernah dikarang). */
  commitSummary?: CommitSummary | null;
  /** True bila batch berstatus COMMITTED tetapi catatan audit ringkasannya tidak ditemukan/tidak valid. */
  commitSummaryMissing?: boolean;
};

function computeBlockers(
  input: {
    status: BatchSummary["status"];
    expiresAt: Date;
    counts: OutcomeCounts;
    newUnits: BatchSummary["newUnits"];
    newUnitsConfirmed: boolean;
    unresolved: { possibleDuplicates: number; conflicts: number; resolvableConflicts: number };
  },
  now: Date,
): string[] {
  const { status, expiresAt, counts, newUnits, newUnitsConfirmed, unresolved } = input;
  const { possibleDuplicates: pd, conflicts: cf, resolvableConflicts: cfResolvable } = unresolved;
  const blockers: string[] = [];
  if (status !== "PREVIEW") blockers.push("Pratinjau ini tidak lagi aktif.");
  else if (expiresAt <= now) blockers.push("Pratinjau sudah kedaluwarsa. Unggah ulang berkas.");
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
  if (newUnits.length > 0 && !newUnitsConfirmed) blockers.push(`${newUnits.length} unit kerja baru belum dikonfirmasi.`);
  return blockers;
}

function isNonNegativeInt(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
}

async function readVerifiedCommitSummary(
  client: Client,
  batchId: string,
  expectedKind: PersonKind,
): Promise<{ ok: true; summary: CommitSummary } | { ok: false }> {
  const log = await client.auditLog.findFirst({
    where: { entityType: "import_batch", entityId: batchId, action: "master.import.commit" },
    orderBy: { id: "desc" },
    select: { changes: true },
  });
  if (!log || !log.changes || typeof log.changes !== "object" || Array.isArray(log.changes)) {
    return { ok: false };
  }
  const c = log.changes as Record<string, unknown>;
  if (
    c.kind !== expectedKind ||
    !isNonNegativeInt(c.created) ||
    !isNonNegativeInt(c.updated) ||
    !isNonNegativeInt(c.unchanged) ||
    !isNonNegativeInt(c.unitsCreated)
  ) {
    return { ok: false };
  }
  return {
    ok: true,
    summary: {
      created: c.created,
      updated: c.updated,
      unchanged: c.unchanged,
      unitsCreated: c.unitsCreated,
    },
  };
}

async function summarize(batchId: string, now: Date): Promise<BatchSummary> {
  const b = await db().importBatch.findFirst({ where: { id: batchId, kind: { in: MASTER_IMPORT_KINDS } } });
  if (!b) throw new AppError("NOT_FOUND");
  const [pd, cf, cfResolvable] = await Promise.all([
    db().importRow.count({ where: { batchId, outcome: "POSSIBLE_DUPLICATE", resolution: null } }),
    db().importRow.count({ where: { batchId, outcome: "CONFLICT", resolution: null } }),
    db().importRow.count({ where: { batchId, outcome: "CONFLICT", resolution: null, data: { path: ["conflictType"], equals: "NAME_MISMATCH" } } }),
  ]);
  const kind = IMPORT_TO_KIND[b.kind as "MASTER_INTERNAL" | "MASTER_EXTERNAL"];
  const counts = b.counts as OutcomeCounts;
  const newUnits = b.newUnits as BatchSummary["newUnits"];
  const blockers = computeBlockers(
    {
      status: b.status,
      expiresAt: b.expiresAt,
      counts,
      newUnits,
      newUnitsConfirmed: b.newUnitsConfirmed,
      unresolved: { possibleDuplicates: pd, conflicts: cf, resolvableConflicts: cfResolvable },
    },
    now,
  );
  let commitFields: { commitSummary?: CommitSummary | null; commitSummaryMissing?: boolean } = {};
  if (b.status === "COMMITTED") {
    const verified = await readVerifiedCommitSummary(db(), batchId, kind);
    commitFields = verified.ok ? { commitSummary: verified.summary, commitSummaryMissing: false } : { commitSummary: null, commitSummaryMissing: true };
  }
  return {
    id: b.id,
    kind,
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
    ...commitFields,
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
  await db().$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ status: string; total_rows: number }>>`
      SELECT "status"::text AS "status", "total_rows"
      FROM "import_batch"
      WHERE "id" = ${batchId}::uuid
        AND "kind" IN ('MASTER_INTERNAL', 'MASTER_EXTERNAL')
      FOR UPDATE`;
    const b = rows[0];
    if (!b) throw new AppError("NOT_FOUND");
    if (b.status !== "PREVIEW") return;
    await tx.importRow.deleteMany({ where: { batchId } });
    await tx.importBatch.update({ where: { id: batchId }, data: { status: "ABANDONED", decidedAt: now } });
    await recordAudit({ actorKind: "ADMIN", actorSessionId: actor.sessionId, action: "master.import.abandon", entityType: "import_batch", entityId: batchId, changes: { totalRows: b.total_rows }, requestId: actor.requestId ?? null }, tx);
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

type PersonBulkUpdateRow = {
  id: string;
  expected_version: number;
  full_name: string;
  position_title: string;
  work_unit_id: string | null;
  institution: string | null;
  rank_scheme: "PNS" | "PPPK" | null;
  rank_grade: string | null;
  position_level: ExistingPerson["positionLevel"];
  position_level_source: "AUTO" | "MANUAL";
  search_text: string;
  sort_key: string;
  name_sort_key: string;
  birth_date: string | null;
};

/**
 * Commit ATOMIK (DEC-096, M9.3B.2-R1 OPT-1..OPT-5): satu transaksi tanpa kueri pre-tx duplikat;
 * baris `import_batch` dikunci FOR UPDATE lebih dulu, lalu `person` & `work_unit` dikunci
 * SHARE ROW EXCLUSIVE; klasifikasi DIHITUNG ULANG terhadap data terkini dan dibandingkan dengan pratinjau;
 * unit kerja baru & audit dibuat massal (OPT-3); pembaruan person dijalankan set-based terparameterisasi
 * dengan pemeriksaan baris terdampak ketat dan tolak duplikat target ID (OPT-4).
 */
async function runCommitImport(
  batchId: string,
  actor: Actor,
  now: Date,
  opts: { replayIfCommitted: boolean },
): Promise<{ summary: CommitSummary; replayed: boolean }> {
  return db().$transaction(
    async (tx) => {
      // OPT-1: kunci & validasi batch di dalam satu transaksi (menghilangkan 5 kueri pre-tx).
      const lockedRows = await tx.$queryRaw<
        Array<{
          id: string;
          kind: string;
          status: string;
          expires_at: Date;
          total_rows: number;
          counts: unknown;
          new_units: unknown;
          new_units_confirmed: boolean;
        }>
      >`
        SELECT "id", "kind"::text AS "kind", "status"::text AS "status", "expires_at",
               "total_rows", "counts", "new_units", "new_units_confirmed"
        FROM "import_batch"
        WHERE "id" = ${batchId}::uuid
          AND "kind" IN ('MASTER_INTERNAL', 'MASTER_EXTERNAL')
        FOR UPDATE`;
      const locked = lockedRows[0];
      if (!locked) throw new AppError("NOT_FOUND");
      const kind = IMPORT_TO_KIND[locked.kind as "MASTER_INTERNAL" | "MASTER_EXTERNAL"];

      if (locked.status === "COMMITTED") {
        if (!opts.replayIfCommitted) {
          throw new AppError("IMPORT_BLOCKED", { message: "Pratinjau ini sudah diproses atau dibatalkan." });
        }
        const verified = await readVerifiedCommitSummary(tx, batchId, kind);
        if (!verified.ok) {
          throw new AppError("IMPORT_BLOCKED", {
            message: "Impor tercatat sudah tersimpan, tetapi ringkasan audit tidak ditemukan. Periksa daftar master secara langsung.",
          });
        }
        return { summary: verified.summary, replayed: true };
      }
      if (locked.status === "EXPIRED" || (locked.status === "PREVIEW" && locked.expires_at <= now)) {
        throw new AppError("IMPORT_EXPIRED");
      }
      if (locked.status !== "PREVIEW") {
        throw new AppError("IMPORT_BLOCKED", { message: "Pratinjau ini sudah diproses atau dibatalkan." });
      }

      await tx.$executeRaw`LOCK TABLE "person", "work_unit" IN SHARE ROW EXCLUSIVE MODE`;
      const stored = await tx.importRow.findMany({ where: { batchId }, orderBy: { rowNumber: "asc" } });
      if (stored.length !== locked.total_rows) {
        throw new AppError("IMPORT_BLOCKED", { message: "Data pratinjau tidak lengkap atau sudah dibersihkan. Unggah ulang berkas." });
      }

      // Hitung blokir secara identik dengan summarize() dari data staging yang sudah dimuat.
      let pd = 0;
      let cf = 0;
      let cfResolvable = 0;
      for (const r of stored) {
        if (r.resolution !== null) continue;
        if (r.outcome === "POSSIBLE_DUPLICATE") pd++;
        else if (r.outcome === "CONFLICT") {
          cf++;
          const d = r.data as { conflictType?: string | null };
          if (d.conflictType === "NAME_MISMATCH") cfResolvable++;
        }
      }
      const blockers = computeBlockers(
        {
          status: locked.status as BatchSummary["status"],
          expiresAt: locked.expires_at,
          counts: locked.counts as OutcomeCounts,
          newUnits: locked.new_units as BatchSummary["newUnits"],
          newUnitsConfirmed: locked.new_units_confirmed,
          unresolved: { possibleDuplicates: pd, conflicts: cf, resolvableConflicts: cfResolvable },
        },
        now,
      );
      if (blockers.length > 0) {
        throw new AppError("IMPORT_BLOCKED", { message: `Impor ditahan: ${blockers.join(" ")}` });
      }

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

      // OPT-3: buat seluruh unit kerja baru & audit dalam 2 kueri massal.
      let unitsCreated = 0;
      const unitIdByKey = new Map<string, string>([...ctx.unitsByKey.values()].map((u) => [u.key, u.id]));
      if (kind === "INTERNAL") {
        const toCreateUnits = newUnitsFrom(fresh, ctx.unitsByKey);
        if (toCreateUnits.length > 0) {
          if (!locked.new_units_confirmed) {
            throw new AppError("IMPORT_BLOCKED", { message: `Impor ditahan: ${toCreateUnits.length} unit kerja baru belum dikonfirmasi.` });
          }
          const createdUnits = await tx.workUnit.createManyAndReturn({
            data: toCreateUnits.map((u) => ({ name: u.name, nameKey: u.key, nameSearch: searchKey(u.name), source: "IMPORT" })),
            select: { id: true, name: true, nameKey: true },
          });
          for (const created of createdUnits) unitIdByKey.set(created.nameKey, created.id);
          unitsCreated = createdUnits.length;
          await recordAuditMany(
            createdUnits.map((created) => ({
              actorKind: "ADMIN" as const,
              actorSessionId: actor.sessionId,
              action: "master.work_unit.create",
              entityType: "work_unit",
              entityId: created.id,
              changes: { name: created.name, via: "import", batchId },
              requestId: actor.requestId ?? null,
            })),
            tx,
          );
        }
      }

      // Jaminan pelengkap untuk OPT-4: pastikan seluruh target ID pembaruan ada di `existingById`.
      const missingUpdateIds = new Set<string>();
      for (const s of stored) {
        const id =
          s.outcome === "CHANGED" || (s.outcome === "CONFLICT" && s.resolution === "MATCH_EXISTING")
            ? s.targetPersonId
            : s.outcome === "POSSIBLE_DUPLICATE" && s.resolution === "MATCH_EXISTING"
              ? s.resolutionPersonId
              : null;
        if (id && !ctx.existingById.has(id)) missingUpdateIds.add(id);
      }
      if (missingUpdateIds.size > 0) {
        const extra = await tx.$queryRaw<PersonScalarDbRow[]>`
          SELECT "id", "kind"::text AS "kind", "full_name", "nip", "position_title", "work_unit_id", "institution",
                 "rank_scheme"::text AS "rank_scheme", "rank_grade", "position_level"::text AS "position_level",
                 "position_level_source"::text AS "position_level_source", "status"::text AS "status", "version"
          FROM "person"
          WHERE "id" = ANY(${[...missingUpdateIds]}::uuid[])`;
        for (const r of extra) ctx.existingById.set(r.id, rawToExisting(r, ctx.unitNameById));
      }

      const creates: Prisma.PersonCreateManyInput[] = [];
      const updates: PersonBulkUpdateRow[] = [];
      const seenUpdateIds = new Set<string>();
      let unchanged = 0;

      const queueUpdate = (personId: string, expectedVersion: number | null, data: RowData) => {
        if (seenUpdateIds.has(personId)) {
          throw new AppError("IMPORT_BLOCKED", {
            message: "Lebih dari satu baris mengarah ke data master yang sama. Periksa keputusan duplikat lalu coba lagi.",
          });
        }
        seenUpdateIds.add(personId);
        const existing = ctx.existingById.get(personId);
        if (!existing || existing.kind !== kind) {
          throw new AppError("IMPORT_BLOCKED", { message: "Data master yang dicocokkan tidak lagi tersedia. Unggah ulang berkas." });
        }
        if (expectedVersion !== null && existing.version !== expectedVersion) {
          throw new AppError("IMPORT_BLOCKED", { message: "Data master berubah setelah pratinjau. Unggah ulang berkas." });
        }
        const finalData = applyLevelPolicy(existing, data);
        if (computeChanges(existing, finalData, kind).length === 0) {
          unchanged++;
          return;
        }
        const v = normalizedFromData(kind, finalData);
        const derived = derivedColumns(kind, { ...v, nip: existing.nip }, personId);
        const workUnitId = kind === "INTERNAL" ? (unitIdByKey.get(finalData.unitKey!) ?? null) : null;
        if (kind === "INTERNAL" && !workUnitId) {
          throw new AppError("IMPORT_BLOCKED", { message: "Unit kerja yang dicocokkan tidak tersedia saat penyimpanan. Unggah ulang berkas." });
        }
        updates.push({
          id: personId,
          expected_version: existing.version,
          full_name: v.name,
          position_title: v.positionTitle,
          work_unit_id: workUnitId,
          institution: kind === "EXTERNAL" ? v.institution : null,
          rank_scheme: v.rank?.scheme ?? null,
          rank_grade: v.rank?.grade ?? null,
          position_level: v.positionLevel,
          position_level_source: v.positionLevelSource,
          search_text: derived.searchText,
          sort_key: derived.sortKey,
          name_sort_key: derived.nameSortKey,
          birth_date: derived.birthDate ? derived.birthDate.toISOString().slice(0, 10) : null,
        });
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
            queueUpdate(s.targetPersonId!, s.targetVersion, d);
            break;
          case "CONFLICT":
            if (s.resolution !== "MATCH_EXISTING") throw new AppError("IMPORT_BLOCKED");
            queueUpdate(s.targetPersonId!, s.targetVersion, d);
            break;
          case "POSSIBLE_DUPLICATE":
            if (s.resolution === "MATCH_EXISTING") queueUpdate(s.resolutionPersonId!, null, d);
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

      // OPT-4: pembaruan massal terparameterisasi per 1.000 baris dengan pemeriksaan jumlah baris terdampak ketat.
      for (let i = 0; i < updates.length; i += 1000) {
        const chunk = updates.slice(i, i + 1000);
        const affected = await tx.$executeRaw`
          UPDATE "person" AS p
          SET
            "full_name" = v."full_name",
            "position_title" = v."position_title",
            "work_unit_id" = v."work_unit_id",
            "institution" = v."institution",
            "rank_scheme" = v."rank_scheme"::"rank_scheme",
            "rank_grade" = v."rank_grade",
            "position_level" = v."position_level"::"position_level",
            "position_level_source" = v."position_level_source"::"level_source",
            "search_text" = v."search_text",
            "sort_key" = v."sort_key",
            "name_sort_key" = v."name_sort_key",
            "birth_date" = v."birth_date",
            "updated_at" = ${now},
            "version" = p."version" + 1
          FROM jsonb_to_recordset(${JSON.stringify(chunk)}::jsonb) AS v(
            "id" uuid,
            "expected_version" int,
            "full_name" text,
            "position_title" text,
            "work_unit_id" uuid,
            "institution" text,
            "rank_scheme" text,
            "rank_grade" varchar(5),
            "position_level" text,
            "position_level_source" text,
            "search_text" text,
            "sort_key" text,
            "name_sort_key" text,
            "birth_date" date
          )
          WHERE p."id" = v."id"
            AND p."kind" = ${kind}::"person_kind"
            AND p."version" = v."expected_version"`;
        if (affected !== chunk.length) {
          throw new AppError("IMPORT_BLOCKED", { message: "Data master berubah selama impor. Unggah ulang berkas." });
        }
      }

      for (let i = 0; i < creates.length; i += 1000) await tx.person.createMany({ data: creates.slice(i, i + 1000) });

      const out: CommitSummary = { created: creates.length, updated: updates.length, unchanged, unitsCreated };
      await tx.importRow.deleteMany({ where: { batchId } });
      await tx.importBatch.update({ where: { id: batchId }, data: { status: "COMMITTED", decidedAt: now } });
      await recordAudit(
        { actorKind: "ADMIN", actorSessionId: actor.sessionId, action: "master.import.commit", entityType: "import_batch", entityId: batchId, changes: { kind, ...out, totalRows: stored.length }, requestId: actor.requestId ?? null },
        tx,
      );
      return { summary: out, replayed: false };
    },
    { timeout: 180_000, maxWait: 10_000 },
  );
}

export async function commitImport(batchId: string, actor: Actor, now: Date = new Date()): Promise<CommitSummary> {
  const { summary } = await runCommitImport(batchId, actor, now, { replayIfCommitted: false });
  return summary;
}

/**
 * M9.3B.2-R1 (OPT-5): commit dengan replay aman untuk jalur HTTP — bila batch sudah COMMITTED,
 * mengembalikan ringkasan terverifikasi dari audit_log (tanpa menulis ulang data atau mengarang ringkasan).
 */
export async function commitImportIdempotent(
  batchId: string,
  actor: Actor,
  now: Date = new Date(),
): Promise<{ summary: CommitSummary; replayed: boolean }> {
  return runCommitImport(batchId, actor, now, { replayIfCommitted: true });
}

