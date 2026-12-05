/**
 * M6.1 §7.1 — Hapus Tanda Tangan (pembatalan terkontrol SATU catatan). BUKAN penghapusan fisik:
 * - transisi tunggal ACTIVE → VOIDED pada `attendance_record`, diizinkan trigger HANYA bila peristiwa
 *   `attendance_void` untuk catatan itu ada pada transaksi yang sama dan kolom lain tidak berubah;
 * - byte PNG, snapshot identitas/sesi/checklist, dan hash integritas TIDAK diubah (bukti privat tetap utuh);
 * - urutan kunci sama dengan mutasi admin lain (baris kegiatan FOR UPDATE) → terserialisasi dengan submit (FOR SHARE),
 *   hapus kegiatan, dan konfigurasi; tidak ada pembukaan otomatis sesi; tidak ada reaktivasi VOIDED.
 * Target = ID catatan stabil (bukan nama): pengulangan tidak pernah membatalkan catatan pengganti.
 */
import { randomUUID } from "node:crypto";
import { assertNoActiveFinalization, evaluateGate, VOID_REASONS, type VoidReasonCode } from "@/modules/activities";
import { recordAudit } from "@/modules/audit";
import { db } from "@/shared/db";
import { AppError } from "@/shared/errors";

export type VoidInput = { recordId: string; reasonCode: VoidReasonCode; reasonText?: string | null };
export type VoidResult = { recordId: string; formType: string; sessionId: string; gateOpen: boolean };

export async function voidAttendanceRecord(activityId: string, input: VoidInput, actor: { sessionId: string | null; requestId?: string | null }): Promise<VoidResult> {
  if (!(input.reasonCode in VOID_REASONS)) throw new AppError("VALIDATION_FAILED", { message: "Pilih alasan penghapusan.", fields: { reason: "Pilih alasan." } });
  const text = String(input.reasonText ?? "").replace(/\s+/g, " ").trim();
  if (input.reasonCode === "LAINNYA" && (text.length < 3 || text.length > 200)) {
    throw new AppError("VALIDATION_FAILED", { message: "Tuliskan alasan singkat (3–200 karakter).", fields: { reasonText: "Alasan 3–200 karakter." } });
  }
  return db().$transaction(
    async (tx) => {
      const locked = await tx.$queryRaw<Array<{ status: string; deleted: boolean }>>`
        SELECT "status"::text AS "status", ("deleted_at" IS NOT NULL) AS "deleted" FROM "activity" WHERE "id" = ${activityId}::uuid FOR UPDATE`;
      const a = locked[0];
      if (!a || a.deleted) throw new AppError("NOT_FOUND", { message: "Kegiatan tidak ditemukan." });
      if (a.status !== "DIPUBLIKASIKAN") throw new AppError("VALIDATION_FAILED", { message: a.status === "FINAL" ? "Kegiatan sudah final; buka kembali kegiatan untuk koreksi." : "Tanda tangan tidak dapat dihapus pada kegiatan ini." });
      // M7: pagar finalisasi (trigger DB juga menolak).
      await assertNoActiveFinalization(tx, activityId);
      const r = await tx.attendanceRecord.findFirst({
        where: { id: input.recordId, activityId },
        select: { id: true, status: true, formId: true, formType: true, sessionId: true, form: { select: { openBeforeMin: true, closeAfterMin: true } }, session: { select: { status: true, startsAt: true, endsAt: true, policies: true } } },
      });
      if (!r) throw new AppError("NOT_FOUND", { message: "Catatan tidak ditemukan pada kegiatan ini." });
      if (r.status !== "ACTIVE") throw new AppError("ALREADY_VOIDED");
      const now = (await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS "now"`)[0]!.now;
      await tx.attendanceVoid.create({
        data: { id: randomUUID(), recordId: r.id, activityId, formId: r.formId, sessionId: r.sessionId, reasonCode: input.reasonCode, reasonText: input.reasonCode === "LAINNYA" ? text : null, voidedAt: now, actorSessionId: actor.sessionId, requestId: actor.requestId ?? null },
      });
      // Satu-satunya UPDATE yang diizinkan trigger append-only (lihat migrasi 20261207090100).
      const n = await tx.attendanceRecord.updateMany({ where: { id: r.id, status: "ACTIVE" }, data: { status: "VOIDED" } });
      if (n.count !== 1) throw new AppError("ALREADY_VOIDED");
      await tx.activity.update({ where: { id: activityId }, data: { version: { increment: 1 } } });
      // Audit privat minimal: kode alasan & ID stabil (teks alasan bebas hanya di attendance_void, tidak di log aplikasi).
      await recordAudit({ actorKind: "ADMIN", actorSessionId: actor.sessionId, action: "attendance.void", entityType: "attendance_record", entityId: r.id, activityId, changes: { formType: r.formType, sessionId: r.sessionId, reasonCode: input.reasonCode, from: "ACTIVE", to: "VOIDED" }, requestId: actor.requestId ?? null }, tx);
      const policy = r.session.policies.find((p) => p.formId === r.formId) ?? null;
      const gate = evaluateGate({ activityStatus: "DIPUBLIKASIKAN", sessionStatus: r.session.status, startsAt: r.session.startsAt, endsAt: r.session.endsAt, formOpenBefore: r.form.openBeforeMin, formCloseAfter: r.form.closeAfterMin, policy }, now);
      return { recordId: r.id, formType: r.formType, sessionId: r.sessionId, gateOpen: gate.state === "TERBUKA" };
    },
    { timeout: 20_000, maxWait: 15_000 },
  );
}
