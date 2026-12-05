import { recordAudit } from "@/modules/audit";
import { db, type Prisma } from "@/shared/db";
import { AppError } from "@/shared/errors";

export type Actor = { sessionId: string | null; requestId?: string | null };
export type Tx = Prisma.TransactionClient;

export const TX_OPTS = { timeout: 60_000, maxWait: 10_000 } as const;

/** Jam otoritatif basis data (Asia/Jakarta dihitung dari instant; tidak memakai jam klien/server app). */
export async function dbNow(client: Tx | ReturnType<typeof db> = db()): Promise<Date> {
  const rows = await client.$queryRaw<Array<{ now: Date }>>`SELECT now() AS now`;
  return rows[0]!.now;
}

export type LockedActivity = {
  id: string;
  status: "DRAF" | "DIPUBLIKASIKAN" | "FINAL";
  kind: "PELATIHAN" | "NONPELATIHAN";
  version: number;
  start_date: Date | null;
  end_date: Date | null;
};

/**
 * Mengunci baris kegiatan (FOR UPDATE) untuk mutasi apa pun di dalamnya. Semua operasi anak (roster,
 * sesi, kebijakan) melewati kunci ini sehingga publikasi/hapus/duplikasi tidak berbalapan dengan tambah/ubah.
 * `expectedVersion` (opsional) = optimistic locking dari klien.
 */
export async function lockActivity(tx: Tx, id: string, expectedVersion?: number | null, opts: { allowFinal?: boolean } = {}): Promise<LockedActivity> {
  const rows = await tx.$queryRaw<LockedActivity[]>`
    SELECT "id", "status"::text AS "status", "kind"::text AS "kind", "version", "start_date", "end_date"
    FROM "activity" WHERE "id" = ${id}::uuid AND "deleted_at" IS NULL FOR UPDATE`;
  const a = rows[0];
  if (!a) throw new AppError("NOT_FOUND", { message: "Kegiatan tidak ditemukan." });
  if (expectedVersion != null && a.version !== expectedVersion) throw new AppError("VERSION_CONFLICT", { message: "Kegiatan telah diubah dari perangkat lain. Muat ulang untuk melihat versi terbaru." });
  // M8: `allowFinal` hanya untuk pemeriksa yang melaporkan penghalang sendiri (Hapus Kegiatan) — status FINAL & job
  // aktif tetap ditolak oleh pemanggil tersebut dan oleh trigger DB.
  if (opts.allowFinal) return a;
  if (a.status === "FINAL") throw new AppError("VALIDATION_FAILED", { message: "Kegiatan sudah final dan tidak dapat diubah. Buka kembali kegiatan terlebih dahulu." });
  // M7: pagar finalisasi — selama job finalisasi aktif, konfigurasi/roster/jadwal/gate tidak dapat diubah.
  await assertNoActiveFinalization(tx, id);
  return a;
}

/** M7: tolak perubahan selama job finalisasi aktif (QUEUED/RUNNING/VERIFYING). Dipakai di bawah kunci kegiatan. */
export async function assertNoActiveFinalization(client: Tx | ReturnType<typeof db>, activityId: string): Promise<void> {
  const busy = await client.finalizationJob.findFirst({ where: { activityId, status: { in: ["QUEUED", "RUNNING", "VERIFYING"] } }, select: { id: true } });
  if (busy) throw new AppError("FINALIZATION_IN_PROGRESS");
}

/**
 * Filter tombstone terpusat (M5): kegiatan yang dihapus logis tidak dapat diakses lewat jalur admin normal
 * (baca daftar/roster/jadwal/QR/monitoring). Mutasi tersaring oleh `lockActivity`.
 */
export const LIVE = { deletedAt: null } as const;
/** M6.1: sesi UTAMA (mata pelatihan / sesi absensi). Jendela form pendukung memiliki `aux_form_id`. */
export const LEARNING = { auxFormId: null } as const;
export async function assertLiveActivity(client: Tx | ReturnType<typeof db>, id: string): Promise<void> {
  const a = await client.activity.findFirst({ where: { id, deletedAt: null }, select: { id: true } });
  if (!a) throw new AppError("NOT_FOUND", { message: "Kegiatan tidak ditemukan." });
}

/** Menaikkan versi kegiatan setelah perubahan material (dipakai klien untuk mendeteksi perubahan dari perangkat lain). */
export async function bumpActivity(tx: Tx, id: string): Promise<number> {
  const r = await tx.activity.update({ where: { id }, data: { version: { increment: 1 } }, select: { version: true } });
  return r.version;
}

export async function audit(
  tx: Tx | null,
  actor: Actor,
  entry: { action: string; activityId: string | null; entityType: string; entityId?: string | null; reason?: string | null; changes?: Prisma.InputJsonValue },
): Promise<void> {
  await recordAudit(
    {
      actorKind: "ADMIN",
      actorSessionId: actor.sessionId,
      action: entry.action,
      entityType: entry.entityType,
      ...(entry.entityId ? { entityId: entry.entityId } : {}),
      activityId: entry.activityId,
      ...(entry.reason ? { reason: entry.reason } : {}),
      ...(entry.changes !== undefined ? { changes: entry.changes } : {}),
      requestId: actor.requestId ?? null,
    },
    tx ?? undefined,
  );
}

/** Alasan wajib (perubahan setelah publikasi, reopen, pembatalan): 3–500 karakter setelah dirapikan. */
export function requireReason(reason: string | null | undefined, what = "Alasan"): string {
  const r = String(reason ?? "").replace(/\s+/g, " ").trim();
  if (r.length < 3) throw new AppError("VALIDATION_FAILED", { message: `${what} wajib diisi (minimal 3 karakter).`, fields: { reason: `${what} wajib diisi.` } });
  if (r.length > 500) throw new AppError("VALIDATION_FAILED", { message: `${what} maksimal 500 karakter.`, fields: { reason: "Maksimal 500 karakter." } });
  return r;
}

export function isUniqueViolation(err: unknown, index?: string): boolean {
  const e = err as { code?: string; cause?: { code?: string }; meta?: unknown; message?: string };
  const unique = e?.code === "P2002" || e?.code === "23505" || e?.cause?.code === "23505";
  if (!unique) return false;
  if (!index) return true;
  let text = String(e.message ?? "");
  try {
    text += JSON.stringify(e.meta ?? {}) + JSON.stringify(e.cause ?? {});
  } catch {
    /* abaikan */
  }
  return text.includes(index);
}

/** Token tidak pernah dicatat utuh: hanya 4 karakter terakhir. */
export function maskToken(token: string): string {
  return `…${token.slice(-4)}`;
}
