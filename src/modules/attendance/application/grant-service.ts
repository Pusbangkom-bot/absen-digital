/**
 * M7 §7 — akses pengisian ulang individual (grant koreksi).
 *
 * - Sasaran persis: orang (entri roster) × form × sesi/jendela (Pengajar: penugasan aktif pada sesi itu). Sesi umum
 *   TIDAK dibuka; orang/sesi lain tidak dapat memakai grant.
 * - Hanya setelah pembatalan sah: sasaran wajib punya catatan DIBATALKAN dan TIDAK punya catatan aktif.
 * - Token opaque 256-bit; DB hanya menyimpan digest SHA-256. Tautan ditampilkan SEKALI saat dibuat (tidak dapat
 *   diambil ulang) — bila hilang: cabut & buat akses baru. Token tidak pernah masuk log/audit/daftar.
 * - Masa berlaku 15 menit – 7 hari (CHECK DB), satu grant terbuka per sasaran, satu pemakaian, jam DB.
 * - Pemakaian = `submitAttendance(..., { grantId })`: tanda tangan BARU wajib, catatan baru menaut grant
 *   (bukan menimpa), konsumsi atomik. Pencabutan memegang kunci kegiatan FOR UPDATE → terserialisasi dengan submit.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { assertNoActiveFinalization, currentKit, isAuxForm } from "@/modules/activities";
import { recordAudit } from "@/modules/audit";
import { serverEnv } from "@/shared/config/env";
import { db } from "@/shared/db";
import { AppError } from "@/shared/errors";
import { tanggalJamWib } from "@/shared/time";
import { publicSession, type PublicSession } from "./context";
import { submitAttendance, type Receipt } from "./submit-service";

/**
 * TD-M7-03 (keputusan PO, Operational Closeout M7): masa berlaku hanya 1, 6, 12 atau 24 jam; bawaan 24 jam; maksimal
 * 24 jam per tautan. CHECK DB (≤ 7 hari) tetap sebagai pagar luar; batas produk ditegakkan di sini.
 */
export const GRANT_HOURS = [1, 6, 12, 24] as const;
export const GRANT_LIMITS = { allowedHours: GRANT_HOURS, defaultHours: 24, maxMs: 24 * 3600_000 } as const;
export type GrantStatus = "AKTIF" | "TERPAKAI" | "DICABUT" | "KEDALUWARSA";
export type GrantView = { id: string; formType: string; sessionId: string; rosterEntryId: string; reason: string; validUntil: string; createdAt: string; status: GrantStatus; usedAt: string | null; revokedAt: string | null };
type Actor = { sessionId: string | null; requestId?: string | null };

const digest = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");
const tokenShapeOk = (t: unknown): t is string => typeof t === "string" && /^[A-Za-z0-9_-]{43}$/.test(t);

function statusOf(g: { revokedAt: Date | null; usedAt: Date | null; validUntil: Date }, now: Date): GrantStatus {
  if (g.usedAt) return "TERPAKAI";
  if (g.revokedAt) return "DICABUT";
  return g.validUntil > now ? "AKTIF" : "KEDALUWARSA";
}

async function lockLive(tx: Parameters<Parameters<ReturnType<typeof db>["$transaction"]>[0]>[0], activityId: string) {
  const rows = await tx.$queryRaw<Array<{ status: string; deleted: boolean; cleared: boolean }>>`
    SELECT "status"::text AS "status", ("deleted_at" IS NOT NULL) AS "deleted", ("documents_cleared_at" IS NOT NULL) AS "cleared" FROM "activity" WHERE "id" = ${activityId}::uuid FOR UPDATE`;
  const a = rows[0];
  if (!a || a.deleted) throw new AppError("NOT_FOUND", { message: "Kegiatan tidak ditemukan." });
  if (a.status !== "DIPUBLIKASIKAN") throw new AppError("VALIDATION_FAILED", { message: a.status === "FINAL" ? "Kegiatan sudah final; buka kembali kegiatan untuk koreksi." : "Akses pengisian ulang hanya untuk kegiatan terpublikasi." });
  if (a.cleared) throw new AppError("VALIDATION_FAILED", { message: "Dokumen kegiatan sudah dibersihkan." });
  await assertNoActiveFinalization(tx, activityId);
}

export async function listGrants(activityId: string, filter: { rosterEntryId?: string | null } = {}): Promise<GrantView[]> {
  const now = (await db().$queryRaw<Array<{ now: Date }>>`SELECT now() AS now`)[0]!.now;
  const rows = await db().correctionGrant.findMany({ where: { activityId, ...(filter.rosterEntryId ? { rosterEntryId: filter.rosterEntryId } : {}) }, orderBy: { createdAt: "desc" }, take: 200 });
  const forms = await db().attendanceForm.findMany({ where: { activityId }, select: { id: true, formType: true } });
  return rows.map((g) => ({ id: g.id, formType: forms.find((f) => f.id === g.formId)?.formType ?? "", sessionId: g.sessionId, rosterEntryId: g.rosterEntryId, reason: g.reason, validUntil: g.validUntil.toISOString(), createdAt: g.createdAt.toISOString(), status: statusOf(g, now), usedAt: g.usedAt?.toISOString() ?? null, revokedAt: g.revokedAt?.toISOString() ?? null }));
}

/** Buat akses pengisian ulang. Mengembalikan tautan SEKALI (token mentah tidak disimpan). */
export async function createGrant(
  activityId: string,
  input: { formType: string; sessionId: string; rosterEntryId: string; reason: string; validHours: number },
  actor: Actor,
): Promise<{ grant: GrantView; link: string }> {
  const why = String(input.reason ?? "").replace(/\s+/g, " ").trim();
  if (why.length < 3 || why.length > 500) throw new AppError("VALIDATION_FAILED", { message: "Alasan wajib diisi (3–500 karakter).", fields: { reason: "Alasan wajib diisi." } });
  if (!(GRANT_HOURS as readonly number[]).includes(Number(input.validHours))) throw new AppError("VALIDATION_FAILED", { message: "Masa berlaku hanya 1, 6, 12, atau 24 jam.", fields: { validHours: "Pilih 1, 6, 12, atau 24 jam." } });
  const ms = Number(input.validHours) * 3600_000;
  const token = randomBytes(32).toString("base64url");
  const created = await db().$transaction(async (tx) => {
    await lockLive(tx, activityId);
    const form = await tx.attendanceForm.findFirst({ where: { activityId, formType: input.formType as never }, select: { id: true, formType: true, enabled: true } });
    if (!form || !form.enabled) throw new AppError("NOT_FOUND", { message: "Daftar hadir tidak ditemukan pada kegiatan ini." });
    const s = await tx.session.findFirst({ where: { id: input.sessionId, activityId, status: "ACTIVE", auxFormId: isAuxForm(form.formType) ? form.id : null }, select: { id: true } });
    if (!s) throw new AppError("NOT_FOUND", { message: "Sesi tidak ditemukan atau dibatalkan." });
    const rosterForm = isAuxForm(form.formType) ? await tx.attendanceForm.findFirst({ where: { activityId, formType: "PESERTA" }, select: { id: true } }) : form;
    const e = await tx.rosterEntry.findFirst({ where: { id: input.rosterEntryId, activityId, formId: rosterForm?.id, status: "ACTIVE" }, select: { id: true } });
    if (!e) throw new AppError("NOT_FOUND", { message: "Peserta tidak ditemukan pada daftar ini." });
    if (form.formType === "PENGAJAR" && !(await tx.sessionTeacher.findFirst({ where: { sessionId: s.id, rosterEntryId: e.id, status: "ACTIVE" }, select: { id: true } }))) throw new AppError("NOT_ASSIGNED");
    const active = await tx.attendanceRecord.findFirst({ where: { formId: form.id, sessionId: s.id, rosterEntryId: e.id, status: "ACTIVE" }, select: { id: true } });
    if (active) throw new AppError("ALREADY_SIGNED", { message: "Peserta masih memiliki tanda tangan aktif pada sesi ini. Hapus tanda tangan terlebih dahulu bila perlu koreksi." });
    const voided = await tx.attendanceRecord.findFirst({ where: { formId: form.id, sessionId: s.id, rosterEntryId: e.id, status: "VOIDED" }, orderBy: { recordedAt: "desc" }, select: { id: true } });
    if (!voided) throw new AppError("VALIDATION_FAILED", { message: "Akses pengisian ulang hanya dapat dibuat setelah tanda tangan sebelumnya dihapus." });
    const now = (await tx.$queryRaw<Array<{ now: Date }>>`SELECT now() AS now`)[0]!.now;
    // Satu akses terbuka per sasaran. Tautan pengganti MENCABUT akses lama (TD-M7-03) dalam transaksi yang sama;
    // akses yang sudah kedaluwarsa ditutup dengan alasan kedaluwarsa. Baris grant dikunci agar serial dengan submit.
    const open = await tx.correctionGrant.findFirst({ where: { formId: form.id, sessionId: s.id, rosterEntryId: e.id, revokedAt: null, usedAt: null } });
    if (open) {
      await tx.$queryRaw`SELECT "id" FROM "correction_grant" WHERE "id" = ${open.id}::uuid FOR UPDATE`;
      const still = await tx.correctionGrant.findUnique({ where: { id: open.id }, select: { usedAt: true, revokedAt: true } });
      if (still?.usedAt) throw new AppError("ALREADY_SIGNED", { message: "Akses sebelumnya baru saja dipakai; tanda tangan baru sudah tercatat." });
      if (!still?.revokedAt) {
        const expired = open.validUntil <= now;
        await tx.correctionGrant.update({ where: { id: open.id }, data: { revokedAt: now, revokedReason: expired ? "Kedaluwarsa — diganti akses baru" : "Digantikan tautan pengganti", revokedBySession: actor.sessionId } });
        await recordAudit({ actorKind: "ADMIN", actorSessionId: actor.sessionId, action: "attendance.grant.revoke", entityType: "correction_grant", entityId: open.id, activityId, reason: expired ? "Kedaluwarsa — diganti akses baru" : "Digantikan tautan pengganti", changes: { expired, replaced: true }, requestId: actor.requestId ?? null }, tx);
      }
    }
    const g = await tx.correctionGrant.create({
      data: { id: randomUUID(), activityId, formId: form.id, sessionId: s.id, rosterEntryId: e.id, sourceRecordId: voided.id, tokenSha256: digest(token), reason: why, validUntil: new Date(now.getTime() + ms), createdAt: now, createdBySession: actor.sessionId },
    });
    await recordAudit({ actorKind: "ADMIN", actorSessionId: actor.sessionId, action: "attendance.grant.create", entityType: "correction_grant", entityId: g.id, activityId, reason: why, changes: { formType: form.formType, sessionId: s.id, rosterEntryId: e.id, sourceRecordId: voided.id, validUntil: g.validUntil.toISOString() }, requestId: actor.requestId ?? null }, tx);
    return { g, formType: form.formType, now };
  });
  const link = new URL(`/k/${token}`, serverEnv().APP_BASE_URL).toString();
  const g = created.g;
  return { grant: { id: g.id, formType: created.formType, sessionId: g.sessionId, rosterEntryId: g.rosterEntryId, reason: g.reason, validUntil: g.validUntil.toISOString(), createdAt: g.createdAt.toISOString(), status: "AKTIF", usedAt: null, revokedAt: null }, link };
}

export async function revokeGrant(activityId: string, grantId: string, reason: string, actor: Actor): Promise<GrantView> {
  const why = String(reason ?? "").replace(/\s+/g, " ").trim();
  if (why.length < 3 || why.length > 500) throw new AppError("VALIDATION_FAILED", { message: "Alasan wajib diisi (3–500 karakter).", fields: { reason: "Alasan wajib diisi." } });
  await db().$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "activity" WHERE "id" = ${activityId}::uuid AND "deleted_at" IS NULL FOR UPDATE`;
    if (!rows[0]) throw new AppError("NOT_FOUND", { message: "Kegiatan tidak ditemukan." });
    const g = await tx.correctionGrant.findFirst({ where: { id: grantId, activityId } });
    if (!g) throw new AppError("NOT_FOUND", { message: "Akses tidak ditemukan." });
    if (g.usedAt || g.revokedAt) throw new AppError("VALIDATION_FAILED", { message: g.usedAt ? "Akses sudah dipakai; tidak dapat dicabut." : "Akses sudah dicabut." });
    const now = (await tx.$queryRaw<Array<{ now: Date }>>`SELECT now() AS now`)[0]!.now;
    await tx.correctionGrant.update({ where: { id: grantId }, data: { revokedAt: now, revokedReason: why, revokedBySession: actor.sessionId } });
    await recordAudit({ actorKind: "ADMIN", actorSessionId: actor.sessionId, action: "attendance.grant.revoke", entityType: "correction_grant", entityId: grantId, activityId, reason: why, changes: { expired: g.validUntil <= now }, requestId: actor.requestId ?? null }, tx);
  });
  return (await listGrants(activityId)).find((x) => x.id === grantId)!;
}

// ── Jalur publik (/k/{token}) ─────────────────────────────────────────────────
export type CorrectionState = {
  status: GrantStatus;
  activityName: string;
  trial: boolean;
  formType: string;
  formTitle: string;
  session: PublicSession;
  person: { name: string; unit: string };
  location: string | null;
  validUntilLabel: string;
  kit: { versionId: string; items: Array<{ id: string; label: string }> } | null;
};

const TITLE: Record<string, string> = { PESERTA: "Daftar Hadir Peserta", PENGAJAR: "Daftar Hadir Pengajar", UMUM: "Daftar Hadir", NARASUMBER: "Daftar Hadir Narasumber", SEMINAR_KIT: "Penerimaan Seminar Kit", CHECKIN: "Check-in Bungalow/Wisma" };

async function resolve(token: unknown) {
  if (!tokenShapeOk(token)) throw new AppError("GRANT_UNAVAILABLE");
  const g = await db().correctionGrant.findUnique({ where: { tokenSha256: digest(token) } });
  if (!g) throw new AppError("GRANT_UNAVAILABLE");
  const a = await db().activity.findUnique({ where: { id: g.activityId }, select: { name: true, status: true, deletedAt: true, documentsClearedAt: true, trialMarkedAt: true, kind: true } });
  if (!a || a.deletedAt || a.documentsClearedAt || a.status !== "DIPUBLIKASIKAN") throw new AppError("GRANT_UNAVAILABLE");
  return { g, a };
}

export async function correctionState(token: unknown): Promise<CorrectionState> {
  const { g, a } = await resolve(token);
  const now = (await db().$queryRaw<Array<{ now: Date }>>`SELECT now() AS now`)[0]!.now;
  const form = await db().attendanceForm.findUniqueOrThrow({ where: { id: g.formId }, select: { formType: true, location: true } });
  const s = await db().session.findUniqueOrThrow({ where: { id: g.sessionId }, select: { id: true, localDate: true, endLocalDate: true, startTime: true, endTime: true, title: true } });
  const e = await db().rosterEntry.findUniqueOrThrow({ where: { id: g.rosterEntryId }, select: { snapName: true, snapUnitName: true } });
  let kit: CorrectionState["kit"] = null;
  if (form.formType === "SEMINAR_KIT") {
    const cur = await currentKit(db(), g.formId);
    kit = cur ? { versionId: cur.versionId, items: cur.items.map((i) => ({ id: i.id, label: i.label })) } : null;
  }
  return {
    status: statusOf(g, now),
    activityName: a.name,
    trial: !!a.trialMarkedAt,
    formType: form.formType,
    formTitle: TITLE[form.formType] ?? "Daftar Hadir",
    session: publicSession(s, a.kind === "PELATIHAN" && !isAuxForm(form.formType)),
    person: { name: e.snapName, unit: e.snapUnitName },
    location: form.formType === "CHECKIN" ? form.location : null,
    validUntilLabel: tanggalJamWib(g.validUntil),
    kit,
  };
}

export async function submitCorrection(input: { token: unknown; idempotencyKey: string; signature: string; kit?: { versionId: string; items: string[] } | null }, meta: { requestId?: string | null } = {}): Promise<Receipt> {
  const { g } = await resolve(input.token);
  const now = (await db().$queryRaw<Array<{ now: Date }>>`SELECT now() AS now`)[0]!.now;
  if (statusOf(g, now) !== "AKTIF") {
    // Kirim ulang identik (kunci idempotensi sama) setelah sukses → kuitansi awal; selain itu akses tidak tersedia.
    const used = g.usedRecordId ? await db().attendanceRecord.findUnique({ where: { id: g.usedRecordId }, select: { idempotencyKey: true } }) : null;
    if (!used || used.idempotencyKey !== input.idempotencyKey) throw new AppError("GRANT_UNAVAILABLE");
  }
  const form = await db().attendanceForm.findUniqueOrThrow({ where: { id: g.formId }, select: { token: true } });
  return submitAttendance({ token: form.token, sessionId: g.sessionId, entryId: g.rosterEntryId, idempotencyKey: input.idempotencyKey, signature: input.signature, kit: input.kit ?? null }, meta, { grantId: g.id });
}
