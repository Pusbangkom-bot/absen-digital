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

function toAuditRow(entry: AuditEntry): Prisma.AuditLogCreateManyInput {
  return {
    actorKind: entry.actorKind,
    actorSessionId: entry.actorSessionId ?? null,
    action: entry.action,
    entityType: entry.entityType ?? null,
    entityId: entry.entityId ?? null,
    activityId: entry.activityId ?? null,
    reason: entry.reason ?? null,
    ...(entry.changes !== undefined ? { changes: entry.changes } : {}),
    requestId: entry.requestId ?? null,
  };
}

export async function recordAudit(entry: AuditEntry, tx?: AuditWriter): Promise<void> {
  const client = tx ?? db();
  await client.auditLog.create({
    data: toAuditRow(entry),
  });
}

/**
 * M9.3B.2-R1 (OPT-3): catat banyak entri audit dalam satu kueri per batch (tanpa skipDuplicates),
 * mempertahankan pemetaan kolom, urutan, trigger append-only, dan integritas transaksi yang sama dengan recordAudit.
 */
export async function recordAuditMany(entries: AuditEntry[], tx?: AuditWriter): Promise<void> {
  if (entries.length === 0) return;
  const client = tx ?? db();
  for (let i = 0; i < entries.length; i += 1000) {
    await client.auditLog.createMany({
      data: entries.slice(i, i + 1000).map(toAuditRow),
    });
  }
}
