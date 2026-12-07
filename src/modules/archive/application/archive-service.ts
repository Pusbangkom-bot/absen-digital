/**
 * M7 §5 — arsip final privat (PostgreSQL). Daftar memakai metadata saja; byte dibaca HANYA saat unduh, diverifikasi
 * SHA-256 terhadap metadata; ketidakcocokan → galat aman + audit, TIDAK pernah dirender ulang diam-diam.
 * Unduh arsip mengembalikan byte yang persis sama dengan saat finalisasi. Supersesi = versi lebih baru (turunan).
 */
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { recordAudit } from "@/modules/audit";
import { pdfEngine, type PdfEngine } from "@/shared/config/deploy-target";
import { db, type Prisma } from "@/shared/db";
import { AppError } from "@/shared/errors";
import type { Actor } from "./finalize-service";
import type { SnapshotActivitySummary, SnapshotDocSummary } from "./snapshot-archive";

const gunzipAsync = promisify(gunzip);

/**
 * M8 §8 — byte PDF ASLI dari baris blob. `raw` = arsip lama/bawaan; `gzip` = lossless: SHA-256 byte tersimpan
 * diverifikasi dulu, lalu dekompresi asinkron (threadpool, bukan event loop) dibatasi ukuran asli. Kegagalan apa pun
 * → null (pemanggil melaporkan galat integritas; tidak ada keluaran parsial).
 */
export async function originalArchiveBytes(blob: { pdf: Uint8Array; codec: string; storedSize: number | null; storedSha256: string | null }, originalSize: number): Promise<Buffer | null> {
  const stored = Buffer.from(blob.pdf.buffer, blob.pdf.byteOffset, blob.pdf.byteLength);
  if (blob.codec === "raw") return stored;
  if (blob.codec !== "gzip") return null;
  if (blob.storedSize !== stored.length || blob.storedSha256 !== createHash("sha256").update(stored).digest("hex")) return null;
  try {
    return await gunzipAsync(stored, { maxOutputLength: originalSize });
  } catch {
    return null;
  }
}

export type ArchiveDoc = { id: string; kind: string; orientation: "portrait" | "landscape"; sha256: string; byteSize: number; pageCount: number; rowCount: number; signatureCount: number };
export type ArchiveSnapshotDoc = { kind: string; sectionCount: number; rowCount: number; signatureCount: number };
export type ArchiveVersionState = "BERLAKU" | "SEBELUMNYA" | "DIGANTIKAN";
export type ArchiveVersionView = {
  id: string;
  versionNo: number;
  finalizedAt: string;
  reason: string;
  docCount: number;
  state: ArchiveVersionState;
  /** M9.4: "snapshot" = arsip data final (cetak ulang via browser); "binary" = arsip binary PDF legacy. */
  archiveMode: "binary" | "snapshot";
  templateVersion: string | null;
  summary: SnapshotActivitySummary | null;
  documents: ArchiveDoc[];
  snapshotDocuments: ArchiveSnapshotDoc[];
};
export type ArchiveOverview = {
  activityId: string;
  status: "DRAF" | "DIPUBLIKASIKAN" | "FINAL";
  finalVersionNo: number | null;
  pdfEngine: PdfEngine;
  versions: ArchiveVersionView[];
};

/** JSON kanonik (kunci terurut rekursif) — dasar hash manifest yang stabil setelah disimpan sebagai JSONB. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v);
}

const KIND_FILE: Record<string, string> = { PESERTA: "Peserta", PENGAJAR: "Pengajar", UMUM: "Daftar-Hadir", NARASUMBER: "Narasumber", SEMINAR_KIT: "Seminar-Kit", CHECKIN: "Check-in" };

function stateOf(versionNo: number, latest: number, activityFinal: boolean, finalVersionNo: number | null): ArchiveVersionState {
  if (versionNo < latest) return "DIGANTIKAN";
  return activityFinal && finalVersionNo === versionNo ? "BERLAKU" : "SEBELUMNYA";
}

function parseSnapshotDocs(raw: unknown): ArchiveSnapshotDoc[] {
  if (!Array.isArray(raw)) return [];
  const out: ArchiveSnapshotDoc[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const o = item as Partial<SnapshotDocSummary>;
    if (typeof o.kind !== "string") continue;
    out.push({
      kind: o.kind,
      sectionCount: Number(o.sectionCount ?? 0),
      rowCount: Number(o.rowCount ?? 0),
      signatureCount: Number(o.signatureCount ?? 0),
    });
  }
  return out;
}

export async function archiveOverview(activityId: string, opts: { includeDeleted?: boolean } = {}): Promise<ArchiveOverview> {
  const a = await db().activity.findFirst({ where: { id: activityId, ...(opts.includeDeleted ? {} : { deletedAt: null }) }, select: { id: true, status: true, finalVersionNo: true } });
  if (!a) throw new AppError("NOT_FOUND", { message: "Kegiatan tidak ditemukan." });
  const versions = await db().$queryRaw<
    Array<{
      id: string;
      version_no: number;
      finalized_at: Date;
      reason: string;
      doc_count: number;
      archive_mode: string | null;
      template_version: string | null;
      summary: SnapshotActivitySummary | null;
      snapshot_docs: unknown;
    }>
  >`
    SELECT "id", "version_no", "finalized_at", "reason", "doc_count",
           "manifest"->>'archiveMode' AS archive_mode,
           "manifest"->'engine'->>'templateVersion' AS template_version,
           "manifest"->'summary' AS summary,
           CASE WHEN "manifest"->>'archiveMode' = 'snapshot' THEN "manifest"->'documents' ELSE NULL END AS snapshot_docs
    FROM "document_archive_version"
    WHERE "activity_id" = ${activityId}::uuid
    ORDER BY "version_no" DESC`;
  const docs = versions.length ? await db().documentArchive.findMany({ where: { activityId }, select: { id: true, versionId: true, kind: true, orientation: true, sha256: true, byteSize: true, pageCount: true, rowCount: true, signatureCount: true } }) : [];
  const latest = versions[0]?.version_no ?? 0;
  const order = (k: string) => ["PESERTA", "PENGAJAR", "UMUM", "NARASUMBER", "SEMINAR_KIT", "CHECKIN"].indexOf(k);
  return {
    activityId,
    status: a.status,
    finalVersionNo: a.finalVersionNo,
    pdfEngine: pdfEngine(),
    versions: versions.map((v) => {
      const mode: "binary" | "snapshot" = v.archive_mode === "snapshot" ? "snapshot" : "binary";
      const binaryDocs = docs
        .filter((d) => d.versionId === v.id)
        .sort((x, y) => order(x.kind) - order(y.kind) || (x.orientation === "portrait" ? -1 : 1))
        .map((d) => ({ id: d.id, kind: d.kind, orientation: d.orientation as "portrait" | "landscape", sha256: d.sha256, byteSize: d.byteSize, pageCount: d.pageCount, rowCount: d.rowCount, signatureCount: d.signatureCount }));
      const snapDocs = mode === "snapshot" ? parseSnapshotDocs(v.snapshot_docs).sort((x, y) => order(x.kind) - order(y.kind)) : [];
      return {
        id: v.id,
        versionNo: v.version_no,
        finalizedAt: v.finalized_at.toISOString(),
        reason: v.reason,
        docCount: mode === "snapshot" ? snapDocs.length : v.doc_count,
        state: stateOf(v.version_no, latest, a.status === "FINAL", a.finalVersionNo),
        archiveMode: mode,
        templateVersion: v.template_version,
        summary: mode === "snapshot" ? v.summary : null,
        documents: binaryDocs,
        snapshotDocuments: snapDocs,
      };
    }),
  };
}

export function archiveFileName(versionNo: number, kind: string, orientation: string, activityId: string): string {
  const name = `Arsip-Final_v${versionNo}_${KIND_FILE[kind] ?? "Dokumen"}_${orientation === "landscape" ? "A4-Landscape" : "A4-Portrait"}_${activityId.slice(0, 8).toUpperCase()}.pdf`;
  return /^[A-Za-z0-9._-]{1,160}$/.test(name) ? name : "Arsip-Final.pdf";
}

/** Unduh byte arsip persis (cakupan: arsip HARUS milik kegiatan pada URL → tidak ada IDOR lintas kegiatan). */
export async function downloadArchive(activityId: string, archiveId: string, actor: Actor): Promise<{ pdf: Buffer; fileName: string; sha256: string }> {
  const meta = await db().documentArchive.findFirst({ where: { id: archiveId, activityId }, select: { id: true, versionId: true, kind: true, orientation: true, sha256: true, byteSize: true } });
  if (!meta) throw new AppError("NOT_FOUND", { message: "Arsip tidak ditemukan." });
  const v = await db().documentArchiveVersion.findUniqueOrThrow({ where: { id: meta.versionId }, select: { versionNo: true } });
  // M8: arsip kegiatan yang sudah dihapus logis TETAP dapat diunduh (riwayat), byte asli & hash diverifikasi.
  const blob = await db().documentArchiveBlob.findUnique({ where: { archiveId: meta.id } });
  const original = blob ? await originalArchiveBytes(blob, meta.byteSize) : null;
  const pdf = original ?? Buffer.alloc(0);
  const sha = createHash("sha256").update(pdf).digest("hex");
  if (!blob || !original || sha !== meta.sha256 || pdf.length !== meta.byteSize) {
    await recordAudit({ actorKind: "ADMIN", actorSessionId: actor.sessionId, action: "archive.integrity_failed", entityType: "document_archive", entityId: meta.id, activityId, changes: { versionNo: v.versionNo, kind: meta.kind, orientation: meta.orientation }, requestId: actor.requestId ?? null });
    throw new AppError("ARCHIVE_INTEGRITY");
  }
  await recordAudit({ actorKind: "ADMIN", actorSessionId: actor.sessionId, action: "archive.download", entityType: "document_archive", entityId: meta.id, activityId, changes: { versionNo: v.versionNo, kind: meta.kind, orientation: meta.orientation, bytes: pdf.length }, requestId: actor.requestId ?? null });
  return { pdf, fileName: archiveFileName(v.versionNo, meta.kind, meta.orientation, activityId), sha256: sha };
}

// ── Pusat Arsip (metadata saja, berhalaman; mencakup arsip snapshot M9.4 & arsip binary PDF legacy) ──
export const ARCHIVE_CENTER_PAGE_SIZE = 20;
export type ArchiveCenterQuery = { q?: string | null; kind?: string | null; orientation?: string | null; state?: "BERLAKU" | "LAMA" | null; page?: number };
export type ArchiveCenterItem = {
  /** Kunci unik baris UI (`archiveId` untuk binary, `versionId:kind` untuk snapshot). */
  key: string;
  archiveMode: "binary" | "snapshot";
  archiveId: string | null;
  versionId: string;
  activityId: string;
  activityName: string;
  versionNo: number;
  state: ArchiveVersionState;
  finalizedAt: string;
  kind: string;
  /** Untuk arsip snapshot bernilai `null` karena orientasi dipilih saat cetak (A4 Portrait / Landscape). */
  orientation: "portrait" | "landscape" | null;
  byteSize: number | null;
  pageCount: number | null;
  sectionCount: number | null;
  rowCount: number | null;
  signatureCount: number | null;
  summary: SnapshotActivitySummary | null;
  /** M8: kegiatan telah dihapus logis (arsip tetap historis). */
  activityDeleted: boolean;
};
export type ArchiveCenterResult = { items: ArchiveCenterItem[]; total: number; page: number; pageCount: number };

export async function archiveCenter(query: ArchiveCenterQuery): Promise<ArchiveCenterResult> {
  const validKind = query.kind && ["PESERTA", "PENGAJAR", "UMUM", "NARASUMBER", "SEMINAR_KIT", "CHECKIN"].includes(query.kind) ? query.kind : null;
  const validOrientation = query.orientation === "portrait" || query.orientation === "landscape" ? query.orientation : null;
  const q = String(query.q ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
  let ids: string[] | null = null;
  // M8: pencarian juga menemukan arsip kegiatan yang sudah dihapus (ditandai "Kegiatan telah dihapus").
  if (q) ids = (await db().activity.findMany({ where: { name: { contains: q, mode: "insensitive" } }, select: { id: true }, take: 500 })).map((a) => a.id);
  if (ids && ids.length === 0) return { items: [], total: 0, page: 1, pageCount: 1 };

  const versionRows = ids
    ? await db().$queryRaw<
        Array<{
          id: string;
          activity_id: string;
          version_no: number;
          finalized_at: Date;
          archive_mode: string | null;
          summary: SnapshotActivitySummary | null;
          snapshot_docs: unknown;
        }>
      >`
        SELECT "id", "activity_id", "version_no", "finalized_at",
               "manifest"->>'archiveMode' AS archive_mode,
               CASE WHEN "manifest"->>'archiveMode' = 'snapshot' THEN "manifest"->'summary' ELSE NULL END AS summary,
               CASE WHEN "manifest"->>'archiveMode' = 'snapshot' THEN "manifest"->'documents' ELSE NULL END AS snapshot_docs
        FROM "document_archive_version"
        WHERE "activity_id" = ANY(${ids}::uuid[])
        ORDER BY "finalized_at" DESC, "version_no" DESC
        LIMIT 1000`
    : await db().$queryRaw<
        Array<{
          id: string;
          activity_id: string;
          version_no: number;
          finalized_at: Date;
          archive_mode: string | null;
          summary: SnapshotActivitySummary | null;
          snapshot_docs: unknown;
        }>
      >`
        SELECT "id", "activity_id", "version_no", "finalized_at",
               "manifest"->>'archiveMode' AS archive_mode,
               CASE WHEN "manifest"->>'archiveMode' = 'snapshot' THEN "manifest"->'summary' ELSE NULL END AS summary,
               CASE WHEN "manifest"->>'archiveMode' = 'snapshot' THEN "manifest"->'documents' ELSE NULL END AS snapshot_docs
        FROM "document_archive_version"
        ORDER BY "finalized_at" DESC, "version_no" DESC
        LIMIT 1000`;

  if (!versionRows.length) return { items: [], total: 0, page: 1, pageCount: 1 };

  const activityIds = [...new Set(versionRows.map((v) => v.activity_id))];
  const binaryVersionIds = versionRows.filter((v) => v.archive_mode !== "snapshot").map((v) => v.id);

  const binWhere: Prisma.DocumentArchiveWhereInput = { versionId: { in: binaryVersionIds } };
  if (validKind) binWhere.kind = validKind;
  if (validOrientation) binWhere.orientation = validOrientation;

  const [binaryDocs, acts, maxVersions] = await Promise.all([
    binaryVersionIds.length
      ? db().documentArchive.findMany({
          where: binWhere,
          select: { id: true, activityId: true, versionId: true, kind: true, orientation: true, byteSize: true, pageCount: true, rowCount: true, signatureCount: true },
          take: 2000,
        })
      : Promise.resolve([]),
    db().activity.findMany({ where: { id: { in: activityIds } }, select: { id: true, name: true, status: true, finalVersionNo: true, deletedAt: true } }),
    db().documentArchiveVersion.groupBy({ by: ["activityId"], where: { activityId: { in: activityIds } }, _max: { versionNo: true } }),
  ]);

  const actById = new Map(acts.map((a) => [a.id, a]));
  const verById = new Map(versionRows.map((v) => [v.id, v]));
  const latestByActivity = new Map(maxVersions.map((m) => [m.activityId, m._max.versionNo ?? 0]));
  const order = (k: string) => ["PESERTA", "PENGAJAR", "UMUM", "NARASUMBER", "SEMINAR_KIT", "CHECKIN"].indexOf(k);

  let items: ArchiveCenterItem[] = [];

  for (const r of binaryDocs) {
    const v = verById.get(r.versionId);
    const a = actById.get(r.activityId);
    if (!v || !a) continue;
    items.push({
      key: r.id,
      archiveMode: "binary",
      archiveId: r.id,
      versionId: v.id,
      activityId: r.activityId,
      activityName: a.name,
      versionNo: v.version_no,
      state: stateOf(v.version_no, latestByActivity.get(r.activityId) ?? v.version_no, a.status === "FINAL", a.finalVersionNo),
      finalizedAt: v.finalized_at.toISOString(),
      kind: r.kind,
      orientation: r.orientation as "portrait" | "landscape",
      byteSize: r.byteSize,
      pageCount: r.pageCount,
      sectionCount: null,
      rowCount: r.rowCount,
      signatureCount: r.signatureCount,
      summary: null,
      activityDeleted: !!a.deletedAt,
    });
  }

  for (const v of versionRows) {
    if (v.archive_mode !== "snapshot") continue;
    const a = actById.get(v.activity_id);
    if (!a) continue;
    const docs = parseSnapshotDocs(v.snapshot_docs);
    for (const d of docs) {
      if (validKind && d.kind !== validKind) continue;
      items.push({
        key: `${v.id}:${d.kind}`,
        archiveMode: "snapshot",
        archiveId: null,
        versionId: v.id,
        activityId: v.activity_id,
        activityName: a.name,
        versionNo: v.version_no,
        state: stateOf(v.version_no, latestByActivity.get(v.activity_id) ?? v.version_no, a.status === "FINAL", a.finalVersionNo),
        finalizedAt: v.finalized_at.toISOString(),
        kind: d.kind,
        orientation: validOrientation,
        byteSize: null,
        pageCount: null,
        sectionCount: d.sectionCount,
        rowCount: d.rowCount,
        signatureCount: d.signatureCount,
        summary: v.summary,
        activityDeleted: !!a.deletedAt,
      });
    }
  }

  if (query.state === "BERLAKU") items = items.filter((i) => i.state === "BERLAKU");
  if (query.state === "LAMA") items = items.filter((i) => i.state !== "BERLAKU");
  items.sort(
    (x, y) =>
      y.finalizedAt.localeCompare(x.finalizedAt) ||
      x.activityName.localeCompare(y.activityName) ||
      y.versionNo - x.versionNo ||
      order(x.kind) - order(y.kind) ||
      (x.orientation ?? "").localeCompare(y.orientation ?? ""),
  );
  const total = items.length;
  const pageCount = Math.max(1, Math.ceil(total / ARCHIVE_CENTER_PAGE_SIZE));
  const page = Math.min(Math.max(1, query.page ?? 1), pageCount);
  return { items: items.slice((page - 1) * ARCHIVE_CENTER_PAGE_SIZE, page * ARCHIVE_CENTER_PAGE_SIZE), total, page, pageCount };
}
