/**
 * Hapus massal Database Pegawai (M4 §12, DEC-100 diperluas): HANYA pegawai internal yang belum pernah dirujuk.
 * Alur: snapshot pilihan (ID + versi, server-side) → pratinjau (dapat dihapus vs dilindungi + alasan) →
 * konfirmasi (jumlah; konfirmasi ketik untuk cakupan filter/besar) → commit SEMUA-ATAU-TIDAK-SAMA-SEKALI
 * di dalam transaksi dengan baris terkunci, versi & referensi diperiksa ulang, FK RESTRICT sebagai pengaman akhir.
 * Tidak ada truncate/cascade, tidak ada delete-by-filter dinamis, tidak ada penggantian diam-diam menjadi nonaktif.
 */
import { recordAudit } from "@/modules/audit";
import { db, type Prisma } from "@/shared/db";
import type { PositionLevel } from "@/shared/domain/administrative-sort";
import { AppError } from "@/shared/errors";
import { searchKey } from "../domain/identity";
import { POSITION_LEVELS } from "../domain/position-level";
import { findReferencedIds, isForeignKeyViolation, queryPersonIds } from "../infrastructure/person-queries";
import type { Actor } from "./person-service";

export const BULK_LIMITS = { maxIds: 500, maxSnapshot: 20_000, ttlMs: 30 * 60_000, typedThreshold: 50, sample: 20 } as const;

export type BulkFilter = { q?: string | null; status?: "ACTIVE" | "INACTIVE" | null; level?: PositionLevel | null; rank?: string | null; unit?: string | null };

const REASON_LABEL: Record<string, string> = {
  roster_entry: "Terdaftar pada kegiatan (peserta/pengajar)",
};
function reasonLabel(table: string): string {
  return REASON_LABEL[table] ?? `Dirujuk data lain (${table})`;
}

export type BulkPreview = {
  batchId: string;
  scope: "IDS" | "FILTER";
  total: number;
  deletable: number;
  protected: number;
  reasons: Array<{ label: string; count: number }>;
  protectedSample: Array<{ name: string; reasons: string[] }>;
  wholeDatabase: boolean;
  requiresTypedConfirmation: boolean;
  confirmationText: string | null;
  expiresAt: string;
};

function filterSummary(f: BulkFilter) {
  // Kata kunci tidak disimpan (bisa berisi NIP) — hanya penanda keberadaannya.
  return { hasQuery: !!(f.q && f.q.trim()), status: f.status ?? null, level: f.level ?? null, rank: f.rank ?? null, unit: f.unit ?? null };
}

function isEmptyFilter(f: BulkFilter): boolean {
  const s = filterSummary(f);
  return !s.hasQuery && !s.status && !s.level && !s.rank && !s.unit;
}

async function classify(client: Pick<Prisma.TransactionClient, "$queryRaw" | "$queryRawUnsafe">, ids: string[]) {
  const refs = await findReferencedIds(client, "person", ids);
  return refs;
}

async function storeBatch(scope: "IDS" | "FILTER", rows: Array<{ id: string; version: number }>, filter: object, wholeDatabase: boolean, actor: Actor): Promise<BulkPreview> {
  const ids = rows.map((r) => r.id);
  const refs = await classify(db(), ids);
  const protectedIds = ids.filter((id) => refs.has(id));
  const counts = new Map<string, number>();
  for (const id of protectedIds) for (const t of new Set(refs.get(id))) counts.set(reasonLabel(t), (counts.get(reasonLabel(t)) ?? 0) + 1);
  const sampleIds = protectedIds.slice(0, BULK_LIMITS.sample);
  const names = sampleIds.length ? await db().person.findMany({ where: { id: { in: sampleIds } }, select: { id: true, fullName: true } }) : [];
  const nameOf = new Map(names.map((n) => [n.id, n.fullName]));
  const expiresAt = new Date(Date.now() + BULK_LIMITS.ttlMs);
  const deletable = ids.length - protectedIds.length;
  const batch = await db().personBulkBatch.create({
    data: { kind: "INTERNAL", scope, personIds: ids, versions: rows.map((r) => r.version), filter: { ...filter, wholeDatabase }, total: ids.length, deletable, protectedCount: protectedIds.length, createdBySession: actor.sessionId, expiresAt },
    select: { id: true },
  });
  const typed = scope === "FILTER" || deletable > BULK_LIMITS.typedThreshold;
  return {
    batchId: batch.id,
    scope,
    total: ids.length,
    deletable,
    protected: protectedIds.length,
    reasons: [...counts.entries()].map(([label, count]) => ({ label, count })),
    protectedSample: sampleIds.map((id) => ({ name: nameOf.get(id) ?? "-", reasons: [...new Set(refs.get(id))].map(reasonLabel) })),
    wholeDatabase,
    requiresTypedConfirmation: typed,
    confirmationText: typed ? `HAPUS ${deletable}` : null,
    expiresAt: expiresAt.toISOString(),
  };
}

async function purgeExpired() {
  await db().personBulkBatch.updateMany({ where: { status: "PREVIEW", expiresAt: { lt: new Date() } }, data: { status: "EXPIRED", decidedAt: new Date() } });
}

/** Pratinjau dari ID terpilih (maks. 500 per tindakan; pilihan lintas halaman disimpan sebagai ID stabil). */
export async function bulkPreviewIds(ids: string[], actor: Actor): Promise<BulkPreview> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) throw new AppError("VALIDATION_FAILED", { message: "Belum ada pegawai yang dipilih." });
  if (unique.length > BULK_LIMITS.maxIds) throw new AppError("VALIDATION_FAILED", { message: `Pilihan per baris maksimal ${BULK_LIMITS.maxIds}. Gunakan "Pilih semua hasil filter".` });
  await purgeExpired();
  const rows = await db().person.findMany({ where: { id: { in: unique }, kind: "INTERNAL" }, select: { id: true, version: true, sortKey: true } });
  if (rows.length !== unique.length) throw new AppError("VERSION_CONFLICT", { message: "Sebagian data terpilih sudah berubah atau tidak ada lagi. Muat ulang lalu pilih kembali." });
  rows.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : a.id < b.id ? -1 : 1));
  return storeBatch("IDS", rows, {}, false, actor);
}

/** Pratinjau dari filter AKTUAL saat ini — hasilnya dibekukan menjadi snapshot ID + versi. */
export async function bulkPreviewFilter(f: BulkFilter, actor: Actor): Promise<BulkPreview> {
  await purgeExpired();
  const search = f.q ? searchKey(f.q).slice(0, 100) : null;
  const level = f.level && POSITION_LEVELS.includes(f.level) ? f.level : null;
  const rows = await queryPersonIds({ kind: "INTERNAL", search: search || null, status: f.status ?? null, level, rank: f.rank ?? null, workUnitId: f.unit ?? null }, BULK_LIMITS.maxSnapshot);
  if (rows.length === 0) throw new AppError("VALIDATION_FAILED", { message: "Tidak ada pegawai yang cocok dengan filter." });
  if (rows.length > BULK_LIMITS.maxSnapshot) throw new AppError("VALIDATION_FAILED", { message: `Hasil filter melebihi ${BULK_LIMITS.maxSnapshot.toLocaleString("id-ID")} data. Persempit filter.` });
  return storeBatch("FILTER", rows, filterSummary(f), isEmptyFilter(f), actor);
}

async function liveBatch(batchId: string, actor: Actor) {
  const b = await db().personBulkBatch.findUnique({ where: { id: batchId } });
  if (!b || b.kind !== "INTERNAL") throw new AppError("NOT_FOUND", { message: "Pratinjau tidak ditemukan." });
  if (b.createdBySession && actor.sessionId && b.createdBySession !== actor.sessionId) throw new AppError("NOT_FOUND", { message: "Pratinjau tidak ditemukan." });
  if (b.status !== "PREVIEW" || b.expiresAt < new Date()) throw new AppError("IMPORT_EXPIRED", { message: "Pratinjau sudah kedaluwarsa atau sudah diproses. Buat pratinjau ulang." });
  return b;
}

/** Admin memilih ulang SECARA EKSPLISIT hanya subset yang dapat dihapus → snapshot baru, konfirmasi ulang. */
export async function bulkReselectDeletable(batchId: string, actor: Actor): Promise<BulkPreview> {
  const b = await liveBatch(batchId, actor);
  const refs = await classify(db(), b.personIds);
  const rows = b.personIds.map((id, i) => ({ id, version: b.versions[i]! })).filter((r) => !refs.has(r.id));
  await db().personBulkBatch.update({ where: { id: b.id }, data: { status: "ABANDONED", decidedAt: new Date() } });
  if (rows.length === 0) throw new AppError("VALIDATION_FAILED", { message: "Tidak ada pegawai terpilih yang dapat dihapus." });
  // Cakupan asal dipertahankan: pilihan ulang dari "semua hasil filter" tetap memerlukan konfirmasi ketik.
  return storeBatch(b.scope, rows, { ...(b.filter as object), reselectedFrom: b.id, wholeDatabase: false }, false, actor);
}

export async function bulkAbandon(batchId: string, actor: Actor): Promise<void> {
  const b = await db().personBulkBatch.findUnique({ where: { id: batchId }, select: { id: true, status: true, createdBySession: true } });
  if (!b || b.status !== "PREVIEW") return;
  if (b.createdBySession && actor.sessionId && b.createdBySession !== actor.sessionId) return;
  await db().personBulkBatch.update({ where: { id: b.id }, data: { status: "ABANDONED", decidedAt: new Date() } });
}

/** Commit semua-atau-tidak: bila satu saja dilindungi/berubah/hilang, seluruh batch ditahan (tidak ada hapus sebagian). */
export async function bulkCommit(batchId: string, expectedCount: number, confirmText: string | null, actor: Actor): Promise<{ deleted: number }> {
  const b = await liveBatch(batchId, actor);
  if (b.protectedCount > 0) throw new AppError("IN_USE", { message: "Ada pegawai terpilih yang dilindungi riwayat. Seluruh penghapusan ditahan; pilih ulang hanya yang dapat dihapus." });
  if (expectedCount !== b.deletable) throw new AppError("VALIDATION_FAILED", { message: "Jumlah konfirmasi tidak sesuai pratinjau." });
  const typed = b.scope === "FILTER" || b.deletable > BULK_LIMITS.typedThreshold;
  if (typed && (confirmText ?? "").trim() !== `HAPUS ${b.deletable}`) throw new AppError("VALIDATION_FAILED", { message: `Ketik "HAPUS ${b.deletable}" untuk mengonfirmasi.`, fields: { confirm: `Ketik HAPUS ${b.deletable}` } });
  try {
    return await db().$transaction(
      async (tx) => {
        const claimed = await tx.personBulkBatch.updateMany({ where: { id: b.id, status: "PREVIEW" }, data: { status: "COMMITTED", decidedAt: new Date() } });
        if (claimed.count !== 1) throw new AppError("IMPORT_EXPIRED", { message: "Pratinjau sudah diproses." });
        const locked = await tx.$queryRaw<Array<{ id: string; version: number; kind: string }>>`
          SELECT "id", "version", "kind"::text AS "kind" FROM "person" WHERE "id" = ANY(${b.personIds}::uuid[]) ORDER BY "id" FOR UPDATE`;
        const byId = new Map(locked.map((r) => [r.id, r]));
        const changed = b.personIds.filter((id, i) => {
          const r = byId.get(id);
          return !r || r.kind !== "INTERNAL" || r.version !== b.versions[i];
        });
        if (changed.length) throw new AppError("VERSION_CONFLICT", { message: `${changed.length} data berubah atau sudah tidak ada sejak pratinjau. Seluruh penghapusan dibatalkan; buat pratinjau ulang.` });
        const refs = await findReferencedIds(tx, "person", b.personIds);
        if (refs.size) throw new AppError("IN_USE", { message: `${refs.size} pegawai kini dirujuk kegiatan/daftar hadir. Seluruh penghapusan dibatalkan; buat pratinjau ulang.` });
        const del = await tx.$executeRaw`DELETE FROM "person" WHERE "id" = ANY(${b.personIds}::uuid[]) AND "kind" = 'INTERNAL'`;
        if (del !== b.personIds.length) throw new AppError("VERSION_CONFLICT", { message: "Jumlah data terhapus tidak sesuai pratinjau. Penghapusan dibatalkan." });
        await recordAudit(
          {
            actorKind: "ADMIN",
            actorSessionId: actor.sessionId,
            action: "master.person.bulk_delete",
            entityType: "person_bulk_batch",
            entityId: b.id,
            changes: { kind: "INTERNAL", scope: b.scope, count: del, filter: b.filter as Prisma.InputJsonValue, personIds: b.personIds },
            requestId: actor.requestId ?? null,
          },
          tx,
        );
        return { deleted: del };
      },
      { timeout: 120_000, maxWait: 10_000 },
    );
  } catch (err) {
    if (isForeignKeyViolation(err)) throw new AppError("IN_USE", { message: "Ada pegawai yang dirujuk riwayat. Seluruh penghapusan dibatalkan." });
    throw err;
  }
}
