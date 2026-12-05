/**
 * M7 §4 — permintaan, status, dan pembatalan finalisasi kegiatan (job persisten; pekerjaan berat di `job-runner`).
 *
 * - Permintaan: alasan + ketik `FINAL`; validasi kesiapan & versi di bawah kunci kegiatan (FOR UPDATE); job QUEUED
 *   dengan sidik sumber. Idempoten per `requestKey` (klik ganda) + indeks unik "satu job aktif per kegiatan".
 * - Selama job aktif: pagar `assertNoActiveFinalization` (mutasi admin) + trigger DB (catatan/void/grant baru).
 * - Pembatalan hanya sebelum commit atomik; setelah SUCCEEDED arsip tidak pernah dihapus.
 */
import { randomUUID } from "node:crypto";
import { finalizationReadiness, sourceFingerprint } from "@/modules/activities";
import { recordAudit } from "@/modules/audit";
import { db } from "@/shared/db";
import { AppError } from "@/shared/errors";

export type Actor = { sessionId: string | null; requestId?: string | null };
export type JobStatus = "QUEUED" | "RUNNING" | "VERIFYING" | "SUCCEEDED" | "FAILED" | "CANCELLED";
export type JobStep = { kind: string; orientation: "portrait" | "landscape"; state: "pending" | "running" | "done" };
export type JobView = {
  id: string;
  status: JobStatus;
  docsTotal: number;
  docsDone: number;
  steps: JobStep[];
  requestedAt: string;
  finishedAt: string | null;
  errorMessage: string | null;
  cancelRequested: boolean;
  canCancel: boolean;
  archiveVersionNo: number | null;
};

const ACTIVE: JobStatus[] = ["QUEUED", "RUNNING", "VERIFYING"];

let kick: (() => void) | null = null;
/** Dipasang oleh runner (proses server) agar permintaan baru segera diproses. Tanpa runner = no-op (uji). */
export function registerFinalizationKick(fn: (() => void) | null): void {
  kick = fn;
}

function toView(j: { id: string; status: JobStatus; docsTotal: number; docsDone: number; steps: unknown; requestedAt: Date; finishedAt: Date | null; errorMessage: string | null; cancelRequestedAt: Date | null }, versionNo: number | null): JobView {
  return {
    id: j.id,
    status: j.status,
    docsTotal: j.docsTotal,
    docsDone: j.docsDone,
    steps: Array.isArray(j.steps) ? (j.steps as JobStep[]) : [],
    requestedAt: j.requestedAt.toISOString(),
    finishedAt: j.finishedAt?.toISOString() ?? null,
    errorMessage: j.errorMessage,
    cancelRequested: !!j.cancelRequestedAt,
    canCancel: ACTIVE.includes(j.status) && !j.cancelRequestedAt,
    archiveVersionNo: versionNo,
  };
}

export async function latestFinalizationJob(activityId: string): Promise<JobView | null> {
  const j = await db().finalizationJob.findFirst({ where: { activityId }, orderBy: { requestedAt: "desc" } });
  if (!j) return null;
  const v = j.archiveVersionId ? await db().documentArchiveVersion.findUnique({ where: { id: j.archiveVersionId }, select: { versionNo: true } }) : null;
  return toView(j, v?.versionNo ?? null);
}

export async function requestFinalization(
  activityId: string,
  input: { version: number; reason: string; confirm: string; requestKey: string },
  actor: Actor,
): Promise<JobView> {
  const why = String(input.reason ?? "").replace(/\s+/g, " ").trim();
  if (why.length < 3 || why.length > 500) throw new AppError("VALIDATION_FAILED", { message: "Alasan finalisasi wajib diisi (3–500 karakter).", fields: { reason: "Alasan wajib diisi." } });
  if (String(input.confirm ?? "").trim().toUpperCase() !== "FINAL") throw new AppError("VALIDATION_FAILED", { message: 'Ketik "FINAL" untuk mengonfirmasi.', fields: { confirm: 'Ketik "FINAL".' } });
  // Klik ganda / kirim ulang → job yang sama (berurutan: sebelum kunci; bersamaan: diperiksa ulang di bawah kunci).
  const existing = async (): Promise<JobView | null> => {
    const same = await db().finalizationJob.findUnique({ where: { requestKey: input.requestKey } });
    if (!same) return null;
    if (same.activityId !== activityId) throw new AppError("VALIDATION_FAILED");
    const v = same.archiveVersionId ? await db().documentArchiveVersion.findUnique({ where: { id: same.archiveVersionId }, select: { versionNo: true } }) : null;
    return toView(same, v?.versionNo ?? null);
  };
  const prior = await existing();
  if (prior) return prior;
  let created: JobView | "DUPLICATE";
  try {
    created = await db().$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ status: string; version: number }>>`SELECT "status"::text AS "status", "version" FROM "activity" WHERE "id" = ${activityId}::uuid AND "deleted_at" IS NULL FOR UPDATE`;
      const a = rows[0];
      if (!a) throw new AppError("NOT_FOUND", { message: "Kegiatan tidak ditemukan." });
      // Permintaan kembar yang menunggu kunci: job dengan kunci yang sama sudah di-commit permintaan pertama.
      if (await tx.finalizationJob.findUnique({ where: { requestKey: input.requestKey }, select: { id: true } })) return "DUPLICATE" as const;
      if (a.version !== input.version) throw new AppError("VERSION_CONFLICT", { message: "Data kegiatan berubah sejak dialog dibuka. Tinjau ulang ringkasan lalu coba lagi." });
      if (await tx.finalizationJob.count({ where: { activityId, status: { in: ACTIVE } } })) throw new AppError("FINALIZATION_IN_PROGRESS");
      const r = await finalizationReadiness(activityId, tx);
      if (!r.eligible) throw new AppError("VALIDATION_FAILED", { message: `Kegiatan belum dapat difinalisasi: ${r.blockers.map((b) => b.message).join(" ")}`, fields: { finalize: "BLOCKED" } });
      const fingerprint = await sourceFingerprint(activityId, tx);
      const steps: JobStep[] = r.kinds.flatMap((kind) => (["portrait", "landscape"] as const).map((orientation) => ({ kind, orientation, state: "pending" as const })));
      const job = await tx.finalizationJob.create({
        data: { id: randomUUID(), activityId, requestKey: input.requestKey, reason: why, requestedBySession: actor.sessionId, sourceFingerprint: fingerprint, docsTotal: steps.length, steps },
      });
      await recordAudit({ actorKind: "ADMIN", actorSessionId: actor.sessionId, action: "activity.finalize.request", entityType: "finalization_job", entityId: job.id, activityId, reason: why, changes: { documents: steps.length, kinds: r.kinds }, requestId: actor.requestId ?? null }, tx);
      return toView(job, null);
    }, { timeout: 30_000, maxWait: 10_000 });
  } catch (err) {
    const e = err as { code?: string; message?: string };
    if (e?.code === "P2002" || String(e?.message ?? "").includes("finalization_job_one_active")) {
      const dup = await existing();
      if (dup) return dup;
      throw new AppError("FINALIZATION_IN_PROGRESS");
    }
    throw err;
  }
  if (created === "DUPLICATE") return (await existing())!;
  kick?.();
  return created;
}

/** Batalkan job yang belum commit. QUEUED → langsung CANCELLED; RUNNING/VERIFYING → tanda batal (runner menghentikan). */
export async function cancelFinalization(activityId: string, jobId: string, actor: Actor): Promise<JobView> {
  await db().$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ status: JobStatus; cancel_requested_at: Date | null }>>`
      SELECT "status", "cancel_requested_at" FROM "finalization_job" WHERE "id" = ${jobId}::uuid AND "activity_id" = ${activityId}::uuid FOR UPDATE`;
    const j = rows[0];
    if (!j) throw new AppError("NOT_FOUND", { message: "Proses finalisasi tidak ditemukan." });
    if (!ACTIVE.includes(j.status)) throw new AppError("VALIDATION_FAILED", { message: j.status === "SUCCEEDED" ? "Finalisasi sudah selesai; arsip tidak dapat dibatalkan. Gunakan Buka Kembali bila perlu koreksi." : "Proses sudah berhenti." });
    if (j.status === "QUEUED") {
      await tx.$executeRaw`UPDATE "finalization_job" SET "status" = 'CANCELLED', "cancel_requested_at" = now(), "finished_at" = now(), "error_message" = 'Dibatalkan sebelum diproses.' WHERE "id" = ${jobId}::uuid`;
      await tx.finalizationStaging.deleteMany({ where: { jobId } });
    } else if (!j.cancel_requested_at) {
      await tx.$executeRaw`UPDATE "finalization_job" SET "cancel_requested_at" = now() WHERE "id" = ${jobId}::uuid`;
    }
    await recordAudit({ actorKind: "ADMIN", actorSessionId: actor.sessionId, action: "activity.finalize.cancel_request", entityType: "finalization_job", entityId: jobId, activityId, changes: { status: j.status }, requestId: actor.requestId ?? null }, tx);
  });
  return (await latestFinalizationJob(activityId))!;
}
