/**
 * M7 §10 — kesiapan retensi berbasis JRA Setjen DPR RI.
 * - Kebijakan = versi append-only (`retention_policy_version`). TANPA default durasi; nilai hanya diisi dari dokumen JRA
 *   resmi. Status "Belum ditetapkan" bila belum ada versi/terverifikasi. TERVERIFIKASI wajib lengkap (CHECK DB).
 * - Pemusnahan otomatis NONAKTIF (konstanta, tanpa toggle, tanpa cron/endpoint purge). Penghapusan logis kegiatan
 *   uji coba BUKAN pemusnahan JRA.
 * - Penahanan pemusnahan (legal hold) per kegiatan = peristiwa append-only; status = peristiwa terakhir.
 */
import { randomUUID } from "node:crypto";
import { recordAudit } from "@/modules/audit";
import { db } from "@/shared/db";
import { AppError } from "@/shared/errors";

export const AUTO_DESTRUCTION_ENABLED = false as const;
export type Disposition = "BELUM_DITETAPKAN" | "MUSNAH" | "PERMANEN" | "DINILAI_KEMBALI";
export type Verification = "BELUM_DITETAPKAN" | "DRAF" | "TERVERIFIKASI";
export type RetentionPolicyView = {
  versionNo: number;
  classificationCode: string | null;
  classificationName: string | null;
  legalBasis: string | null;
  retentionTrigger: string | null;
  activePeriod: string | null;
  inactivePeriod: string | null;
  finalDisposition: Disposition;
  verificationStatus: Verification;
  notes: string | null;
  reason: string;
  createdAt: string;
};
export type RetentionOverview = { current: RetentionPolicyView | null; history: RetentionPolicyView[]; autoDestruction: false; heldActivities: number };
type Actor = { sessionId: string | null; requestId?: string | null };
export type RetentionInput = Omit<RetentionPolicyView, "versionNo" | "createdAt">;

const clean = (v: unknown, max: number) => {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  if (s.length > max) throw new AppError("VALIDATION_FAILED", { message: `Isian maksimal ${max} karakter.` });
  return s || null;
};

function view(r: { versionNo: number; classificationCode: string | null; classificationName: string | null; legalBasis: string | null; retentionTrigger: string | null; activePeriod: string | null; inactivePeriod: string | null; finalDisposition: string; verificationStatus: string; notes: string | null; reason: string; createdAt: Date }): RetentionPolicyView {
  return { ...r, finalDisposition: r.finalDisposition as Disposition, verificationStatus: r.verificationStatus as Verification, createdAt: r.createdAt.toISOString() };
}

async function heldIds(): Promise<string[]> {
  const rows = await db().$queryRaw<Array<{ activity_id: string }>>`
    SELECT DISTINCT ON ("activity_id") "activity_id", "action" FROM "retention_hold_event" ORDER BY "activity_id", "created_at" DESC, "id" DESC`;
  return (rows as Array<{ activity_id: string; action?: string }>).filter((r) => r.action === "PLACE").map((r) => r.activity_id);
}

export async function retentionOverview(): Promise<RetentionOverview> {
  const rows = await db().retentionPolicyVersion.findMany({ orderBy: { versionNo: "desc" }, take: 50 });
  return { current: rows[0] ? view(rows[0]) : null, history: rows.map(view), autoDestruction: false, heldActivities: (await heldIds()).length };
}

export async function saveRetentionPolicy(input: RetentionInput, actor: Actor): Promise<RetentionOverview> {
  const reason = clean(input.reason, 500);
  if (!reason || reason.length < 3) throw new AppError("VALIDATION_FAILED", { message: "Alasan perubahan wajib diisi (minimal 3 karakter).", fields: { reason: "Alasan wajib diisi." } });
  const data = {
    classificationCode: clean(input.classificationCode, 60),
    classificationName: clean(input.classificationName, 300),
    legalBasis: clean(input.legalBasis, 500),
    retentionTrigger: clean(input.retentionTrigger, 300),
    activePeriod: clean(input.activePeriod, 120),
    inactivePeriod: clean(input.inactivePeriod, 120),
    finalDisposition: (["BELUM_DITETAPKAN", "MUSNAH", "PERMANEN", "DINILAI_KEMBALI"] as const).includes(input.finalDisposition) ? input.finalDisposition : "BELUM_DITETAPKAN",
    verificationStatus: (["BELUM_DITETAPKAN", "DRAF", "TERVERIFIKASI"] as const).includes(input.verificationStatus) ? input.verificationStatus : "BELUM_DITETAPKAN",
    notes: clean(input.notes, 1000),
  };
  if (data.verificationStatus === "TERVERIFIKASI" && (!data.classificationCode || !data.legalBasis || !data.retentionTrigger || !data.activePeriod || !data.inactivePeriod || data.finalDisposition === "BELUM_DITETAPKAN")) {
    throw new AppError("VALIDATION_FAILED", { message: "Status Terverifikasi memerlukan klasifikasi, dasar JRA, pemicu, masa aktif, masa inaktif, dan nasib akhir yang lengkap sesuai dokumen JRA resmi." });
  }
  await db().$transaction(async (tx) => {
    await tx.$executeRawUnsafe("LOCK TABLE \"retention_policy_version\" IN SHARE ROW EXCLUSIVE MODE");
    const max = await tx.retentionPolicyVersion.aggregate({ _max: { versionNo: true } });
    const versionNo = (max._max.versionNo ?? 0) + 1;
    await tx.retentionPolicyVersion.create({ data: { id: randomUUID(), versionNo, ...data, reason, createdBySession: actor.sessionId } });
    await recordAudit({ actorKind: "ADMIN", actorSessionId: actor.sessionId, action: "retention.policy.version", entityType: "retention_policy_version", entityId: String(versionNo), reason, changes: { versionNo, verificationStatus: data.verificationStatus, finalDisposition: data.finalDisposition, autoDestruction: "nonaktif" }, requestId: actor.requestId ?? null }, tx);
  });
  return retentionOverview();
}

export type HoldView = { held: boolean; history: Array<{ action: "PLACE" | "RELEASE"; reason: string; at: string }> };

export async function holdStatus(activityId: string): Promise<HoldView> {
  const rows = await db().retentionHoldEvent.findMany({ where: { activityId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 50 });
  return { held: rows[0]?.action === "PLACE", history: rows.map((r) => ({ action: r.action as "PLACE" | "RELEASE", reason: r.reason, at: r.createdAt.toISOString() })) };
}

export async function setHold(activityId: string, place: boolean, reason: string, actor: Actor): Promise<HoldView> {
  const why = String(reason ?? "").replace(/\s+/g, " ").trim();
  if (why.length < 3 || why.length > 500) throw new AppError("VALIDATION_FAILED", { message: "Alasan wajib diisi (3–500 karakter).", fields: { reason: "Alasan wajib diisi." } });
  await db().$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "activity" WHERE "id" = ${activityId}::uuid FOR UPDATE`;
    if (!rows[0]) throw new AppError("NOT_FOUND", { message: "Kegiatan tidak ditemukan." });
    const last = await tx.retentionHoldEvent.findFirst({ where: { activityId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
    const held = last?.action === "PLACE";
    if (held === place) throw new AppError("VALIDATION_FAILED", { message: place ? "Penahanan sudah aktif." : "Tidak ada penahanan aktif." });
    await tx.retentionHoldEvent.create({ data: { id: randomUUID(), activityId, action: place ? "PLACE" : "RELEASE", reason: why, createdBySession: actor.sessionId } });
    await recordAudit({ actorKind: "ADMIN", actorSessionId: actor.sessionId, action: place ? "retention.hold.place" : "retention.hold.release", entityType: "activity", entityId: activityId, activityId, reason: why, requestId: actor.requestId ?? null }, tx);
  });
  return holdStatus(activityId);
}
