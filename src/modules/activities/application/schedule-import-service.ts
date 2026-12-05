/**
 * Impor jadwal Excel (Master Prompt M3 §12, default teknis TD-M3-02). Pola M2: pratinjau tanpa menulis sesi → staging privat
 * 60 menit → commit atomik dengan validasi ulang. Impor MENAMBAH sesi (tidak mengganti/menghapus jadwal lama).
 * Galat/konflik menahan seluruh impor; peringatan (mapel sama slot beda, tumpang tindih) boleh lanjut setelah diakui.
 */
import { createHash } from "node:crypto";
import { checkFileEnvelope, DEFAULT_XLSX_LIMITS, sanitizeFileName, WorkbookError, XlsxWorkbook, type SheetData } from "@/modules/master-data";
import { db, type Prisma } from "@/shared/db";
import { AppError } from "@/shared/errors";
import { analyzeSchedule, identityKey, validateSession, type ScheduleItem } from "../domain/schedule";
import { normalizeScheduleHeader, parseDateCell, parseTimeCell, parseTitleCell, SCHEDULE_COLUMNS, SCHEDULE_FIELD_LABEL, SCHEDULE_HEADER_ALIASES, type ScheduleField } from "../domain/schedule-import";
import { dateOnly, toDbDate } from "../domain/time";
import { audit, bumpActivity, dbNow, lockActivity, requireReason, TX_OPTS, type Actor, type Tx } from "./common";

export const SCHEDULE_IMPORT_LIMITS = { maxFileBytes: 5 * 1024 * 1024, maxDataRows: 2_000, ttlMs: 60 * 60 * 1000 } as const;

type Outcome = "NEW" | "DUPLICATE_IN_FILE" | "CONFLICT" | "ERROR";
export type ScheduleRowView = {
  rowNumber: number;
  outcome: Outcome;
  raw: Record<ScheduleField, string>;
  value: { date: string; start: string; end: string; title: string } | null;
  messages: Array<{ level: "error" | "warning" | "info"; text: string }>;
};
export type ScheduleImportSummary = {
  batchId: string;
  status: "PREVIEW" | "COMMITTED" | "ABANDONED" | "EXPIRED";
  fileName: string;
  sheetName: string;
  totalRows: number;
  counts: Record<Outcome, number>;
  warnings: number;
  mapping: Record<ScheduleField, string>;
  expiresAt: string;
  canCommit: boolean;
  blockers: string[];
  rows: ScheduleRowView[];
};

function cellText(sheet: SheetData, row: number, col: number | undefined): string {
  if (col === undefined) return "";
  return sheet.rows.get(row)?.get(col)?.raw ?? "";
}

function detectHeader(sheet: SheetData): { row: number; map: Partial<Record<ScheduleField, number>>; problems: string[] } | null {
  for (let r = 1; r <= Math.min(10, sheet.maxRow); r++) {
    const cells = sheet.rows.get(r);
    if (!cells) continue;
    const map: Partial<Record<ScheduleField, number>> = {};
    const problems: string[] = [];
    for (const f of SCHEDULE_COLUMNS) {
      const hits = [...cells.entries()].filter(([, c]) => SCHEDULE_HEADER_ALIASES[f].includes(normalizeScheduleHeader(c.raw)));
      if (hits.length === 1) map[f] = hits[0]![0];
      else if (hits.length > 1) problems.push(`Kolom "${SCHEDULE_FIELD_LABEL[f]}" muncul lebih dari sekali.`);
    }
    if (Object.keys(map).length >= 3) {
      for (const f of SCHEDULE_COLUMNS) if (map[f] === undefined && !problems.some((p) => p.includes(SCHEDULE_FIELD_LABEL[f]))) problems.push(`Kolom "${SCHEDULE_FIELD_LABEL[f]}" tidak ditemukan.`);
      return { row: r, map, problems };
    }
  }
  return null;
}

type Classified = ScheduleRowView & { item: ScheduleItem | null };

async function classify(client: Tx | ReturnType<typeof db>, activityId: string, sheet: SheetData, header: { row: number; map: Partial<Record<ScheduleField, number>> }, date1904: boolean): Promise<Classified[]> {
  const a = await client.activity.findUnique({ where: { id: activityId }, select: { startDate: true, endDate: true, forms: { select: { openBeforeMin: true, closeAfterMin: true } } } });
  if (!a) throw new AppError("NOT_FOUND", { message: "Kegiatan tidak ditemukan." });
  const range = { start: dateOnly(a.startDate), end: dateOnly(a.endDate) };
  const rows: Classified[] = [];
  const present = [...sheet.rows.keys()].filter((r) => r > header.row).sort((x, y) => x - y);
  for (const r of present) {
    const cells = sheet.rows.get(r)!;
    const raw = Object.fromEntries(SCHEDULE_COLUMNS.map((f) => [f, cellText(sheet, r, header.map[f]).slice(0, 300)])) as Record<ScheduleField, string>;
    if (SCHEDULE_COLUMNS.every((f) => !raw[f].trim()) && ![...cells.values()].some((c) => c.formula)) continue;
    const messages: ScheduleRowView["messages"] = [];
    const cell = (f: ScheduleField) => (header.map[f] === undefined ? undefined : cells.get(header.map[f]!));
    const d = parseDateCell(cell("date"), date1904);
    const s = parseTimeCell(cell("start"), "Waktu Mulai");
    const e = parseTimeCell(cell("end"), "Waktu Selesai");
    const t = parseTitleCell(cell("title"));
    for (const p of [d, s, e, t]) if (!p.ok) messages.push({ level: "error", text: p.reason });
    let item: ScheduleItem | null = null;
    let value: ScheduleRowView["value"] = null;
    if (d.ok && s.ok && e.ok && t.ok) {
      const v = validateSession({ date: d.value, start: s.value, end: e.value, title: t.value.title }, range, { requireTitle: true });
      if (!v.ok) for (const m of Object.values(v.errors)) messages.push({ level: "error", text: m! });
      else {
        item = { id: `row-${r}`, ...v.value };
        value = { date: v.value.localDate, start: v.value.startTime, end: v.value.endTime, title: v.value.title! };
      }
    }
    rows.push({ rowNumber: r, outcome: messages.some((m) => m.level === "error") ? "ERROR" : "NEW", raw, value, messages, item });
    if (rows.length > SCHEDULE_IMPORT_LIMITS.maxDataRows) throw new AppError("VALIDATION_FAILED", { message: `Jumlah baris jadwal melebihi batas ${SCHEDULE_IMPORT_LIMITS.maxDataRows}.` });
  }
  // Ganda dalam berkas (identik penuh).
  const byKey = new Map<string, Classified[]>();
  for (const r of rows) if (r.item) byKey.set(identityKey(r.item), [...(byKey.get(identityKey(r.item)) ?? []), r]);
  for (const list of byKey.values()) {
    if (list.length < 2) continue;
    for (const r of list) {
      r.outcome = "DUPLICATE_IN_FILE";
      r.messages.push({ level: "error", text: `Baris identik juga ada di baris ${list.filter((x) => x !== r).map((x) => x.rowNumber).join(", ")}.` });
    }
  }
  // Identik dengan jadwal aktif yang sudah ada → konflik (diblok; impor hanya menambah).
  const existing = await client.session.findMany({ where: { activityId, status: "ACTIVE", auxFormId: null } });
  const existingItems: ScheduleItem[] = existing.map((x) => ({ id: x.id, localDate: dateOnly(x.localDate)!, endLocalDate: dateOnly(x.endLocalDate)!, startTime: x.startTime, endTime: x.endTime, startsAt: x.startsAt, endsAt: x.endsAt, title: x.title, titleKey: x.titleKey }));
  const existingKeys = new Set(existingItems.map(identityKey));
  for (const r of rows) {
    if (r.item && r.outcome === "NEW" && existingKeys.has(identityKey(r.item))) {
      r.outcome = "CONFLICT";
      r.messages.push({ level: "error", text: "Sesi identik sudah ada di jadwal. Hapus baris ini dari berkas (perubahan sesi lewat Edit)." });
    }
  }
  // Peringatan OD-03 & tumpang tindih terhadap jadwal + baris baru.
  const newRows = rows.filter((r) => r.outcome === "NEW" && r.item);
  const analysis = analyzeSchedule([...existingItems, ...newRows.map((r) => r.item!)], { before: Math.max(0, ...a.forms.map((f) => f.openBeforeMin)), after: Math.max(0, ...a.forms.map((f) => f.closeAfterMin)) });
  for (const w of analysis.warnings) {
    for (const r of newRows) {
      if (!w.sessionIds.includes(r.item!.id)) continue;
      if (w.type === "SAME_TITLE_SAME_DAY") r.messages.push({ level: "warning", text: `"${w.title}" terjadwal lebih dari sekali pada tanggal yang sama; setiap slot menjadi sesi berbeda.` });
      else r.messages.push({ level: "warning", text: w.byTolerance ? "Jendela absensi bertumpang tindih dengan sesi lain karena toleransi." : "Waktu bertumpang tindih dengan sesi lain." });
    }
  }
  return rows;
}

function countOf(rows: Array<{ outcome: Outcome }>): Record<Outcome, number> {
  const c: Record<Outcome, number> = { NEW: 0, DUPLICATE_IN_FILE: 0, CONFLICT: 0, ERROR: 0 };
  for (const r of rows) c[r.outcome]++;
  return c;
}

async function purgeExpired(now: Date) {
  const expired = await db().importBatch.findMany({ where: { kind: "SCHEDULE", status: "PREVIEW", expiresAt: { lte: now } }, select: { id: true } });
  if (!expired.length) return;
  const ids = expired.map((b) => b.id);
  await db().$transaction([db().importRow.deleteMany({ where: { batchId: { in: ids } } }), db().importBatch.updateMany({ where: { id: { in: ids }, status: "PREVIEW" }, data: { status: "EXPIRED", decidedAt: now } })]);
}

function openWorkbook(bytes: Buffer): XlsxWorkbook {
  try {
    return new XlsxWorkbook(bytes, { ...DEFAULT_XLSX_LIMITS, maxDataRows: SCHEDULE_IMPORT_LIMITS.maxDataRows });
  } catch (err) {
    if (err instanceof WorkbookError) throw new AppError("VALIDATION_FAILED", { message: err.message });
    throw err;
  }
}

function readFirstScheduleSheet(wb: XlsxWorkbook) {
  for (const s of wb.sheets.filter((x) => !x.hidden)) {
    let data: SheetData;
    try {
      data = wb.readSheet(s.name);
    } catch (err) {
      if (err instanceof WorkbookError) throw new AppError("VALIDATION_FAILED", { message: err.message });
      throw err;
    }
    const header = detectHeader(data);
    if (header) return { sheet: data, header };
  }
  return null;
}

export async function previewScheduleImport(activityId: string, file: { fileName: string; bytes: Buffer }, actor: Actor): Promise<{ batchId: string }> {
  const now = await dbNow();
  await purgeExpired(now);
  const fileName = sanitizeFileName(file.fileName);
  checkFileEnvelope(fileName, file.bytes);
  const a = await db().activity.findFirst({ where: { id: activityId, deletedAt: null }, select: { kind: true, status: true } });
  if (!a) throw new AppError("NOT_FOUND", { message: "Kegiatan tidak ditemukan." });
  if (a.kind !== "PELATIHAN") throw new AppError("VALIDATION_FAILED", { message: "Impor jadwal mata pelatihan hanya untuk kegiatan pelatihan." });
  if (a.status === "FINAL") throw new AppError("VALIDATION_FAILED", { message: "Kegiatan sudah final." });
  const wb = openWorkbook(file.bytes);
  const found = readFirstScheduleSheet(wb);
  if (!found) throw new AppError("VALIDATION_FAILED", { message: "Header kolom tidak ditemukan. Baris judul harus memuat: Tanggal, Waktu Mulai, Waktu Selesai, Mata Pelatihan." });
  if (found.header.problems.length) throw new AppError("VALIDATION_FAILED", { message: found.header.problems.join(" ") });
  const rows = await classify(db(), activityId, found.sheet, found.header, wb.date1904);
  if (rows.length === 0) throw new AppError("VALIDATION_FAILED", { message: "Berkas tidak berisi baris jadwal." });
  const counts = countOf(rows);
  const mapping = Object.fromEntries(SCHEDULE_COLUMNS.map((f) => [f, found.header.map[f] !== undefined ? String(found.sheet.rows.get(found.header.row)?.get(found.header.map[f]!)?.raw ?? "") : ""]));
  const batch = await db().$transaction(async (tx) => {
    const b = await tx.importBatch.create({
      data: {
        kind: "SCHEDULE",
        activityId,
        fileName,
        fileSha256: createHash("sha256").update(file.bytes).digest("hex"),
        sheetName: found.sheet.name.slice(0, 100),
        totalRows: rows.length,
        counts: { ...counts, warnings: rows.filter((r) => r.messages.some((m) => m.level === "warning")).length },
        columnMapping: { fields: mapping, headerRow: found.header.row, date1904: wb.date1904 },
        createdBySession: actor.sessionId,
        expiresAt: new Date(now.getTime() + SCHEDULE_IMPORT_LIMITS.ttlMs),
      },
    });
    await tx.importRow.createMany({
      data: rows.map((r) => ({ batchId: b.id, rowNumber: r.rowNumber, outcome: r.outcome, data: { raw: r.raw, value: r.value } as Prisma.InputJsonValue, messages: r.messages })),
    });
    await audit(tx, actor, { action: "activity.schedule_import.preview", activityId, entityType: "import_batch", entityId: b.id, changes: { totalRows: rows.length, counts } });
    return b;
  }, TX_OPTS);
  return { batchId: batch.id };
}

export async function getScheduleImport(activityId: string, batchId: string): Promise<ScheduleImportSummary> {
  if (!(await db().activity.findFirst({ where: { id: activityId, deletedAt: null }, select: { id: true } }))) throw new AppError("NOT_FOUND", { message: "Kegiatan tidak ditemukan." });
  const now = await dbNow();
  const b = await db().importBatch.findFirst({ where: { id: batchId, activityId, kind: "SCHEDULE" }, include: { rows: { orderBy: { rowNumber: "asc" } } } });
  if (!b) throw new AppError("NOT_FOUND", { message: "Pratinjau impor tidak ditemukan." });
  const status = b.status === "PREVIEW" && b.expiresAt <= now ? "EXPIRED" : b.status;
  const rows: ScheduleRowView[] = b.rows.map((r) => {
    const d = r.data as { raw: Record<ScheduleField, string>; value: ScheduleRowView["value"] };
    return { rowNumber: r.rowNumber, outcome: r.outcome as Outcome, raw: d.raw, value: d.value, messages: r.messages as ScheduleRowView["messages"] };
  });
  const counts = countOf(rows);
  const blockers: string[] = [];
  if (counts.ERROR) blockers.push(`${counts.ERROR} baris GALAT.`);
  if (counts.DUPLICATE_IN_FILE) blockers.push(`${counts.DUPLICATE_IN_FILE} baris GANDA DALAM BERKAS.`);
  if (counts.CONFLICT) blockers.push(`${counts.CONFLICT} baris identik dengan jadwal yang sudah ada.`);
  if (status !== "PREVIEW") blockers.push(status === "EXPIRED" ? "Pratinjau kedaluwarsa. Unggah ulang berkas." : "Pratinjau sudah diproses.");
  const cm = b.columnMapping as { fields: Record<ScheduleField, string> };
  return {
    batchId: b.id,
    status,
    fileName: b.fileName,
    sheetName: b.sheetName,
    totalRows: b.totalRows,
    counts,
    warnings: rows.filter((r) => r.messages.some((m) => m.level === "warning")).length,
    mapping: cm.fields,
    expiresAt: b.expiresAt.toISOString(),
    canCommit: blockers.length === 0,
    blockers,
    rows,
  };
}

export async function commitScheduleImport(activityId: string, batchId: string, opts: { acknowledgeWarnings: boolean; reason?: string | null }, actor: Actor): Promise<{ created: number }> {
  return db().$transaction(async (tx) => {
    const a = await lockActivity(tx, activityId);
    if (a.kind !== "PELATIHAN") throw new AppError("VALIDATION_FAILED", { message: "Hanya untuk pelatihan." });
    const why = a.status === "DIPUBLIKASIKAN" ? requireReason(opts.reason, "Alasan perubahan jadwal") : null;
    const locked = await tx.$queryRaw<Array<{ status: string; expires_at: Date; activity_id: string | null; kind: string }>>`
      SELECT "status"::text AS "status", "expires_at", "activity_id", "kind"::text AS "kind" FROM "import_batch" WHERE "id" = ${batchId}::uuid FOR UPDATE`;
    const b = locked[0];
    if (!b || b.activity_id !== activityId || b.kind !== "SCHEDULE") throw new AppError("NOT_FOUND", { message: "Pratinjau impor tidak ditemukan." });
    if (b.status !== "PREVIEW") throw new AppError("IMPORT_BLOCKED", { message: "Pratinjau ini sudah diproses atau dibatalkan." });
    const now = await dbNow(tx);
    if (b.expires_at <= now) throw new AppError("IMPORT_EXPIRED");
    const stored = await tx.importRow.findMany({ where: { batchId }, orderBy: { rowNumber: "asc" } });
    if (stored.some((r) => r.outcome !== "NEW")) throw new AppError("IMPORT_BLOCKED", { message: "Impor ditahan: masih ada baris galat, ganda, atau identik." });
    // Validasi ulang terhadap jadwal & rentang TERKINI (kondisi dapat berubah setelah pratinjau).
    const act = await tx.activity.findUnique({ where: { id: activityId }, select: { startDate: true, endDate: true, forms: { select: { openBeforeMin: true, closeAfterMin: true } } } });
    const range = { start: dateOnly(act!.startDate), end: dateOnly(act!.endDate) };
    const items: ScheduleItem[] = [];
    for (const r of stored) {
      const v0 = (r.data as { value: { date: string; start: string; end: string; title: string } }).value;
      const v = validateSession({ date: v0.date, start: v0.start, end: v0.end, title: v0.title }, range, { requireTitle: true });
      if (!v.ok) throw new AppError("IMPORT_BLOCKED", { message: `Baris ${r.rowNumber} tidak lagi valid terhadap tanggal kegiatan. Unggah ulang berkas.` });
      items.push({ id: `row-${r.rowNumber}`, ...v.value });
    }
    const existing = await tx.session.findMany({ where: { activityId, status: "ACTIVE", auxFormId: null } });
    const existingItems: ScheduleItem[] = existing.map((x) => ({ id: x.id, localDate: dateOnly(x.localDate)!, endLocalDate: dateOnly(x.endLocalDate)!, startTime: x.startTime, endTime: x.endTime, startsAt: x.startsAt, endsAt: x.endsAt, title: x.title, titleKey: x.titleKey }));
    const analysis = analyzeSchedule([...existingItems, ...items], { before: Math.max(0, ...act!.forms.map((f) => f.openBeforeMin)), after: Math.max(0, ...act!.forms.map((f) => f.closeAfterMin)) });
    if (analysis.identical.length) throw new AppError("IMPORT_BLOCKED", { message: "Jadwal berubah sejak pratinjau: terdapat sesi identik. Unggah ulang berkas." });
    const hasWarnings = analysis.warnings.some((w) => w.sessionIds.some((id) => id.startsWith("row-")));
    if (hasWarnings && !opts.acknowledgeWarnings) throw new AppError("VALIDATION_FAILED", { message: "Akui peringatan jadwal terlebih dahulu.", fields: { acknowledgeWarnings: "Wajib dicentang." } });
    for (const i of items) {
      await tx.session.create({ data: { activityId, localDate: toDbDate(i.localDate), endLocalDate: toDbDate(i.endLocalDate), startTime: i.startTime, endTime: i.endTime, startsAt: i.startsAt, endsAt: i.endsAt, title: i.title, titleKey: i.titleKey } });
    }
    await tx.importRow.deleteMany({ where: { batchId } });
    await tx.importBatch.update({ where: { id: batchId }, data: { status: "COMMITTED", decidedAt: now } });
    await bumpActivity(tx, activityId);
    await audit(tx, actor, { action: "activity.schedule_import.commit", activityId, entityType: "import_batch", entityId: batchId, reason: why, changes: { created: items.length, warningsAcknowledged: hasWarnings, after_publish: a.status === "DIPUBLIKASIKAN" } });
    return { created: items.length };
  }, TX_OPTS);
}

export async function abandonScheduleImport(activityId: string, batchId: string, actor: Actor): Promise<void> {
  const b = await db().importBatch.findFirst({ where: { id: batchId, activityId, kind: "SCHEDULE" } });
  if (!b) throw new AppError("NOT_FOUND", { message: "Pratinjau impor tidak ditemukan." });
  if (b.status !== "PREVIEW") return;
  await db().$transaction(async (tx) => {
    await tx.importRow.deleteMany({ where: { batchId } });
    await tx.importBatch.update({ where: { id: batchId }, data: { status: "ABANDONED", decidedAt: new Date() } });
    await audit(tx, actor, { action: "activity.schedule_import.abandon", activityId, entityType: "import_batch", entityId: batchId, changes: { totalRows: b.totalRows } });
  });
}
