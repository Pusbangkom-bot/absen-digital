import { db, type Prisma } from "@/shared/db";

/**
 * Modul audit: sink append-only (docs/06 §3.15). Tidak bergantung balik ke modul lain.
 * Keterbatasan akun bersama: pelaku hanya dapat diidentifikasi sebagai sesi/perangkat,
 * bukan individu (docs/08 §3).
 */
export type AuditEntry = {
  actorKind: "ADMIN" | "PUBLIC" | "SYSTEM";
  actorSessionId?: string | null;
  action: string;
  entityType?: string;
  entityId?: string;
  /** Kegiatan terkait (M3) — memudahkan penelusuran riwayat per kegiatan. */
  activityId?: string | null;
  reason?: string;
  changes?: Prisma.InputJsonValue;
  requestId?: string | null;
};

type AuditWriter = Pick<Prisma.TransactionClient, "auditLog">;

export async function recordAudit(entry: AuditEntry, tx?: AuditWriter): Promise<void> {
  const client = tx ?? db();
  await client.auditLog.create({
    data: {
      actorKind: entry.actorKind,
      actorSessionId: entry.actorSessionId ?? null,
      action: entry.action,
      entityType: entry.entityType ?? null,
      entityId: entry.entityId ?? null,
      activityId: entry.activityId ?? null,
      reason: entry.reason ?? null,
      ...(entry.changes !== undefined ? { changes: entry.changes } : {}),
      requestId: entry.requestId ?? null,
    },
  });
}
