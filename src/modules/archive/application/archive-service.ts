/**
 * M7 §5 — arsip final privat (PostgreSQL). Daftar memakai metadata saja; byte dibaca HANYA saat unduh, diverifikasi
 * SHA-256 terhadap metadata; ketidakcocokan → galat aman + audit, TIDAK pernah dirender ulang diam-diam.
 * Unduh arsip mengembalikan byte yang persis sama dengan saat finalisasi. Supersesi = versi lebih baru (turunan).
 */
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { recordAudit } from "@/modules/audit";
import { db, type Prisma } from "@/shared/db";
import { AppError } from "@/shared/errors";
import type { Actor } from "./finalize-service";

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
export type ArchiveVersionState = "BERLAKU" | "SEBELUMNYA" | "DIGANTIKAN";
export type ArchiveVersionView = { id: string; versionNo: number; finalizedAt: string; reason: string; docCount: number; state: ArchiveVersionState; documents: ArchiveDoc[] };
export type ArchiveOverview = { activityId: string; status: "DRAF" | "DIPUBLIKASIKAN" | "FINAL"; finalVersionNo: number | null; versions: ArchiveVersionView[] };

/** JSON kanonik (kunci terurut rekursif) — dasar hash manifest yang stabil setelah disimpan sebagai JSONB. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v);
}

const KIND_FILE: Record<string, string> = { PESERTA: "Peserta", PENGAJAR: "Pengajar", UMUM: "Daftar-Hadir", SEMINAR_KIT: "Seminar-Kit", CHECKIN: "Check-in" };

function stateOf(versionNo: number, latest: number, activityFinal: boolean, finalVersionNo: number | null): ArchiveVersionState {
  if (versionNo < latest) return "DIGANTIKAN";
  return activityFinal && finalVersionNo === versionNo ? "BERLAKU" : "SEBELUMNYA";
}

export async function archiveOverview(activityId: string, opts: { includeDeleted?: boolean } = {}): Promise<ArchiveOverview> {
  const a = await db().activity.findFirst({ where: { id: activityId, ...(opts.includeDeleted ? {} : { deletedAt: null }) }, select: { id: true, status: true, finalVersionNo: true } });
  if (!a) throw new AppError("NOT_FOUND", { message: "Kegiatan tidak ditemukan." });
  const versions = await db().documentArchiveVersion.findMany({ where: { activityId }, orderBy: { versionNo: "desc" }, select: { id: true, versionNo: true, finalizedAt: true, reason: true, docCount: true } });
  const docs = versions.length ? await db().documentArchive.findMany({ where: { activityId }, select: { id: true, versionId: true, kind: true, orientation: true, sha256: true, byteSize: true, pageCount: true, rowCount: true, signatureCount: true } }) : [];
  const latest = versions[0]?.versionNo ?? 0;
  const order = (k: string) => ["PESERTA", "PENGAJAR", "UMUM", "SEMINAR_KIT", "CHECKIN"].indexOf(k);
  return {
    activityId,
    status: a.status,
    finalVersionNo: a.finalVersionNo,
    versions: versions.map((v) => ({
      id: v.id,
      versionNo: v.versionNo,
      finalizedAt: v.finalizedAt.toISOString(),
      reason: v.reason,
      docCount: v.docCount,
      state: stateOf(v.versionNo, latest, a.status === "FINAL", a.finalVersionNo),
      documents: docs
        .filter((d) => d.versionId === v.id)
        .sort((x, y) => order(x.kind) - order(y.kind) || (x.orientation === "portrait" ? -1 : 1))
        .map((d) => ({ id: d.id, kind: d.kind, orientation: d.orientation as "portrait" | "landscape", sha256: d.sha256, byteSize: d.byteSize, pageCount: d.pageCount, rowCount: d.rowCount, signatureCount: d.signatureCount })),
    })),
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

// ── Pusat Arsip (metadata saja, berhalaman) ───────────────────────────────────
export const ARCHIVE_CENTER_PAGE_SIZE = 20;
export type ArchiveCenterQuery = { q?: string | null; kind?: string | null; orientation?: string | null; state?: "BERLAKU" | "LAMA" | null; page?: number };
export type ArchiveCenterItem = { archiveId: string; activityId: string; activityName: string; versionNo: number; state: ArchiveVersionState; finalizedAt: string; kind: string; orientation: "portrait" | "landscape"; byteSize: number; pageCount: number; /** M8: kegiatan telah dihapus logis (arsip tetap historis). */ activityDeleted: boolean };
export type ArchiveCenterResult = { items: ArchiveCenterItem[]; total: number; page: number; pageCount: number };

export async function archiveCenter(query: ArchiveCenterQuery): Promise<ArchiveCenterResult> {
  const where: Prisma.DocumentArchiveWhereInput = {};
  if (query.kind && ["PESERTA", "PENGAJAR", "UMUM", "SEMINAR_KIT", "CHECKIN"].includes(query.kind)) where.kind = query.kind;
  if (query.orientation === "portrait" || query.orientation === "landscape") where.orientation = query.orientation;
  const q = String(query.q ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
  let ids: string[] | null = null;
  // M8: pencarian juga menemukan arsip kegiatan yang sudah dihapus (ditandai "Kegiatan telah dihapus").
  if (q) ids = (await db().activity.findMany({ where: { name: { contains: q, mode: "insensitive" } }, select: { id: true }, take: 500 })).map((a) => a.id);
  if (ids) where.activityId = { in: ids };
  const rows = await db().documentArchive.findMany({ where, select: { id: true, activityId: true, versionId: true, kind: true, orientation: true, byteSize: true, pageCount: true, createdAt: true }, orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: 2000 });
  const versionIds = [...new Set(rows.map((r) => r.versionId))];
  const versions = await db().documentArchiveVersion.findMany({ where: { id: { in: versionIds } }, select: { id: true, versionNo: true, activityId: true, finalizedAt: true } });
  const acts = await db().activity.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.activityId))] } }, select: { id: true, name: true, status: true, finalVersionNo: true, deletedAt: true } });
  const latestByActivity = new Map<string, number>();
  for (const v of await db().documentArchiveVersion.groupBy({ by: ["activityId"], where: { activityId: { in: acts.map((a) => a.id) } }, _max: { versionNo: true } })) latestByActivity.set(v.activityId, v._max.versionNo ?? 0);
  const order = (k: string) => ["PESERTA", "PENGAJAR", "UMUM", "SEMINAR_KIT", "CHECKIN"].indexOf(k);
  let items: ArchiveCenterItem[] = rows.map((r) => {
    const v = versions.find((x) => x.id === r.versionId)!;
    const a = acts.find((x) => x.id === r.activityId)!;
    return {
      archiveId: r.id,
      activityId: r.activityId,
      activityName: a.name,
      versionNo: v.versionNo,
      state: stateOf(v.versionNo, latestByActivity.get(r.activityId) ?? v.versionNo, a.status === "FINAL", a.finalVersionNo),
      finalizedAt: v.finalizedAt.toISOString(),
      kind: r.kind,
      orientation: r.orientation as "portrait" | "landscape",
      byteSize: r.byteSize,
      pageCount: r.pageCount,
      activityDeleted: !!a.deletedAt,
    };
  });
  if (query.state === "BERLAKU") items = items.filter((i) => i.state === "BERLAKU");
  if (query.state === "LAMA") items = items.filter((i) => i.state !== "BERLAKU");
  items.sort((x, y) => y.finalizedAt.localeCompare(x.finalizedAt) || x.activityName.localeCompare(y.activityName) || y.versionNo - x.versionNo || order(x.kind) - order(y.kind) || x.orientation.localeCompare(y.orientation));
  const total = items.length;
  const pageCount = Math.max(1, Math.ceil(total / ARCHIVE_CENTER_PAGE_SIZE));
  const page = Math.min(Math.max(1, query.page ?? 1), pageCount);
  return { items: items.slice((page - 1) * ARCHIVE_CENTER_PAGE_SIZE, page * ARCHIVE_CENTER_PAGE_SIZE), total, page, pageCount };
}
