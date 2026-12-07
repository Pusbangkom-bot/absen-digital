/**
 * M7 — siklus hidup final: kesiapan finalisasi, sidik sumber (fingerprint) dan Buka Kembali.
 *
 * - Kesiapan dihitung dari jam DB (`now()`), bukan jam klien. Tidak mensyaratkan 100% tanda tangan.
 * - Fingerprint mencakup SELURUH sumber dokumen (bukan hanya `activity.updated_at`): versi & status kegiatan, form,
 *   sesi/jendela, kebijakan gate, roster, penugasan, catatan (ID+status), pembatalan, versi kit, grant terbuka.
 * - Buka Kembali: FINAL → DIPUBLIKASIKAN atomik + SEMUA gate (utama & pendukung) dipaksa TUTUP sampai admin membuka
 *   secara eksplisit; arsip lama tidak disentuh; QR/token tetap.
 */
import { createHash } from "node:crypto";
import { db, type Prisma } from "@/shared/db";
import { AppError } from "@/shared/errors";
import { AUX_FORM_TITLE, isAuxForm, type FormType } from "../domain/categories";
import { evaluateGate } from "../domain/gate";
import { auxKitOverLimit } from "./aux-service";
import { audit, dbNow, LIVE, requireReason, TX_OPTS, type Actor, type Tx } from "./common";
import { recordGateEvent } from "./gate-history";

export type DocKind = "PESERTA" | "PENGAJAR" | "UMUM" | "NARASUMBER" | "SEMINAR_KIT" | "CHECKIN";
export type ReadinessBlocker = { code: string; message: string; tab: "jadwal" | "absensi" | "monitoring" | "pengaturan" | "dokumen" | null };
export type FormSummary = { formType: DocKind; label: string; expected: number; filled: number; others: number; sessions: number };
export type FinalizationReadiness = {
  activityId: string;
  version: number;
  status: "DRAF" | "DIPUBLIKASIKAN" | "FINAL";
  eligible: boolean;
  blockers: ReadinessBlocker[];
  kinds: DocKind[];
  docsTotal: number;
  forms: FormSummary[];
  asOf: string;
};

const LABEL: Record<DocKind, string> = { PESERTA: "Peserta", PENGAJAR: "Pengajar", UMUM: "Daftar Hadir", NARASUMBER: "Narasumber", SEMINAR_KIT: AUX_FORM_TITLE.SEMINAR_KIT, CHECKIN: AUX_FORM_TITLE.CHECKIN };
const ACTIVE_JOB = { in: ["QUEUED", "RUNNING", "VERIFYING"] as Array<"QUEUED" | "RUNNING" | "VERIFYING"> };

type Client = Tx | ReturnType<typeof db>;

/** Kesiapan finalisasi (informasi + validasi ulang di server saat permintaan & commit). */
export async function finalizationReadiness(id: string, client: Client = db()): Promise<FinalizationReadiness> {
  const a = await client.activity.findFirst({ where: { id, ...LIVE }, select: { id: true, version: true, status: true, kind: true, attendanceMode: true, trialMarkedAt: true, trialSource: true, documentsClearedAt: true } });
  if (!a) throw new AppError("NOT_FOUND", { message: "Kegiatan tidak ditemukan." });
  const now = await dbNow(client);
  const blockers: ReadinessBlocker[] = [];
  const push = (code: string, message: string, tab: ReadinessBlocker["tab"]) => blockers.push({ code, message, tab });
  if (a.status === "DRAF") push("DRAF", "Kegiatan belum dipublikasikan.", null);
  if (a.status === "FINAL") push("FINAL", "Kegiatan sudah final.", "dokumen");
  if (a.trialMarkedAt) push("TRIAL", a.trialSource === "PO_AUTHORIZATION" ? "Kegiatan bertanda uji coba (data lama) tidak dapat difinalisasi; hapus kegiatan bila tidak diperlukan." : "Kegiatan uji coba tidak dapat difinalisasi.", "dokumen");
  if (a.documentsClearedAt) push("CLEARED", "Dokumen kegiatan sudah dibersihkan.", "dokumen");

  const forms = await client.attendanceForm.findMany({ where: { activityId: id }, select: { id: true, formType: true, enabled: true, location: true, openBeforeMin: true, closeAfterMin: true } });
  const main = forms.filter((f) => !isAuxForm(f.formType) && f.enabled);
  const aux = forms.filter((f) => isAuxForm(f.formType) && f.enabled);
  const hasEnabledSpeaker = main.some((f) => f.formType === "NARASUMBER");
  const kinds: DocKind[] =
    a.kind === "PELATIHAN"
      ? ["PESERTA", "PENGAJAR", ...(["SEMINAR_KIT", "CHECKIN"] as const).filter((k) => aux.some((f) => f.formType === k))]
      : hasEnabledSpeaker
        ? ["UMUM", "NARASUMBER"]
        : ["UMUM"];

  const sessions = await client.session.findMany({
    where: { activityId: id },
    select: { id: true, status: true, startsAt: true, endsAt: true, auxFormId: true, policies: { select: { formId: true, mode: true, openBeforeMin: true, closeAfterMin: true } } },
  });
  let notEnded = 0;
  let stillOpen = 0;
  const auxNotEnded: Record<string, number> = {};
  for (const s of sessions) {
    if (s.status !== "ACTIVE") continue;
    const relevant = s.auxFormId ? aux.filter((f) => f.id === s.auxFormId) : main;
    if (!relevant.length) continue; // jendela form pendukung nonaktif tidak relevan
    let open = false;
    let pending = false;
    for (const f of relevant) {
      const g = evaluateGate({ activityStatus: "DIPUBLIKASIKAN", sessionStatus: "ACTIVE", startsAt: s.startsAt, endsAt: s.endsAt, formOpenBefore: f.openBeforeMin, formCloseAfter: f.closeAfterMin, policy: s.policies.find((p) => p.formId === f.id) ?? null }, now);
      if (g.state === "TERBUKA") open = true;
      if (now < g.closeAt && g.mode !== "PAKSA_TUTUP") pending = true;
      if (now < s.endsAt) pending = true;
    }
    if (s.auxFormId) {
      if (open || pending) {
        const t = aux.find((f) => f.id === s.auxFormId)!.formType;
        auxNotEnded[t] = (auxNotEnded[t] ?? 0) + 1;
      }
    } else if (open) stillOpen++;
    else if (pending) notEnded++;
  }
  if (stillOpen) push("OPEN", `${stillOpen} sesi masih dibuka untuk pengisian.`, "absensi");
  if (notEnded) push("NOT_ENDED", `${notEnded} sesi belum berakhir.`, "jadwal");
  for (const [t, n] of Object.entries(auxNotEnded)) push("AUX_OPEN", `${n} jendela ${AUX_FORM_TITLE[t as "SEMINAR_KIT" | "CHECKIN"]} belum berakhir atau masih dibuka.`, "pengaturan");
  const activeSessions = sessions.filter((s) => s.status === "ACTIVE" && !s.auxFormId);
  if (a.status === "DIPUBLIKASIKAN" && !activeSessions.length) push("NO_SESSION", "Belum ada sesi aktif.", "jadwal");
  for (const f of aux) {
    if (!sessions.some((s) => s.auxFormId === f.id && s.status === "ACTIVE")) push("AUX_NO_WINDOW", `Jadwal ${AUX_FORM_TITLE[f.formType as "SEMINAR_KIT" | "CHECKIN"]} belum diatur.`, "pengaturan");
    if (f.formType === "CHECKIN" && !f.location) push("AUX_NO_LOCATION", "Lokasi Check-in belum diisi.", "pengaturan");
  }
  if (aux.some((f) => f.formType === "SEMINAR_KIT") && (await auxKitOverLimit(client, id))) push("KIT_LIMIT", "Daftar barang Seminar Kit melampaui batas cetak; simpan versi yang sesuai batas.", "pengaturan");
  if (a.kind === "PELATIHAN") {
    const assigned = await client.sessionTeacher.count({ where: { activityId: id, status: "ACTIVE", rosterEntry: { status: "ACTIVE" }, session: { status: "ACTIVE" } } });
    if (!assigned) push("NO_TEACHER", "Belum ada pengajar yang ditugaskan pada sesi mana pun.", "jadwal");
  }
  const openGrants = await client.correctionGrant.count({ where: { activityId: id, revokedAt: null, usedAt: null, validUntil: { gt: now } } });
  if (openGrants) push("GRANT", `${openGrants} akses pengisian ulang masih aktif.`, "monitoring");
  if (await client.finalizationJob.count({ where: { activityId: id, status: ACTIVE_JOB } })) push("JOB", "Proses finalisasi sedang berjalan.", "dokumen");

  // Ringkasan isian (penyebut sama dengan Monitoring: roster terdaftar aktif × sesi aktif; Lainnya terpisah).
  const summary: FormSummary[] = [];
  const activeIds = new Set(activeSessions.map((s) => s.id));
  for (const k of kinds) {
    const form = forms.find((f) => f.formType === k);
    if (!form) continue;
    const rosterForm = isAuxForm(k) ? forms.find((f) => f.formType === "PESERTA") : form;
    const recs = await client.attendanceRecord.findMany({ where: { formId: form.id, status: "ACTIVE", session: { status: "ACTIVE" } }, select: { sessionId: true, rosterEntryId: true, assignmentId: true, viaOther: true } });
    let expected = 0;
    let sessionCount = 0;
    if (k === "PENGAJAR") {
      const asg = await client.sessionTeacher.findMany({ where: { activityId: id, status: "ACTIVE", rosterEntry: { status: "ACTIVE" }, session: { status: "ACTIVE", auxFormId: null } }, select: { id: true, sessionId: true } });
      const ids = new Set(asg.map((x) => x.id));
      expected = asg.length;
      sessionCount = new Set(asg.map((x) => x.sessionId)).size;
      summary.push({ formType: k, label: LABEL[k], expected, filled: recs.filter((r) => r.assignmentId && ids.has(r.assignmentId)).length, others: 0, sessions: sessionCount });
      continue;
    }
    const roster = await client.rosterEntry.findMany({ where: { formId: rosterForm!.id, status: "ACTIVE", origin: { not: "LAINNYA" } }, select: { id: true } });
    const rosterIds = new Set(roster.map((r) => r.id));
    const windows = isAuxForm(k) ? sessions.filter((s) => s.auxFormId === form.id && s.status === "ACTIVE") : activeSessions;
    sessionCount = windows.length;
    expected = roster.length * windows.length;
    const filled = recs.filter((r) => rosterIds.has(r.rosterEntryId) && (isAuxForm(k) ? windows.some((w) => w.id === r.sessionId) : activeIds.has(r.sessionId))).length;
    summary.push({ formType: k, label: LABEL[k], expected, filled, others: recs.filter((r) => r.viaOther).length, sessions: sessionCount });
  }
  return { activityId: id, version: a.version, status: a.status, eligible: blockers.length === 0, blockers, kinds, docsTotal: kinds.length * 2, forms: summary, asOf: now.toISOString() };
}

/** Sidik seluruh sumber dokumen kegiatan (SHA-256). Sama ⇔ tidak ada perubahan material sejak job dibuat. */
export async function sourceFingerprint(id: string, client: Client = db()): Promise<string> {
  const rows = await client.$queryRaw<Array<{ part: string; digest: string | null }>>`
    SELECT 'activity' AS part, md5("version"::text || '|' || "status"::text || '|' || COALESCE("trial_marked_at"::text, '') || '|' || COALESCE("documents_cleared_at"::text, '')) AS digest FROM "activity" WHERE "id" = ${id}::uuid
    UNION ALL SELECT 'forms', md5(string_agg("id"::text || ':' || "enabled"::text || ':' || "version"::text || ':' || COALESCE("location", ''), ',' ORDER BY "id")) FROM "attendance_form" WHERE "activity_id" = ${id}::uuid
    UNION ALL SELECT 'sessions', md5(string_agg("id"::text || ':' || "status"::text || ':' || "starts_at"::text || ':' || "ends_at"::text || ':' || "version"::text, ',' ORDER BY "id")) FROM "session" WHERE "activity_id" = ${id}::uuid
    UNION ALL SELECT 'policies', md5(string_agg("session_id"::text || ':' || "form_id"::text || ':' || "mode"::text || ':' || "version"::text, ',' ORDER BY "session_id", "form_id")) FROM "session_form_policy" WHERE "activity_id" = ${id}::uuid
    UNION ALL SELECT 'roster', md5(string_agg("id"::text || ':' || "status"::text || ':' || "version"::text, ',' ORDER BY "id")) FROM "roster_entry" WHERE "activity_id" = ${id}::uuid
    UNION ALL SELECT 'teachers', md5(string_agg("id"::text || ':' || "status"::text, ',' ORDER BY "id")) FROM "session_teacher" WHERE "activity_id" = ${id}::uuid
    UNION ALL SELECT 'records', md5(string_agg("id"::text || ':' || "status"::text, ',' ORDER BY "id")) FROM "attendance_record" WHERE "activity_id" = ${id}::uuid
    UNION ALL SELECT 'voids', count(*)::text FROM "attendance_void" WHERE "activity_id" = ${id}::uuid
    UNION ALL SELECT 'kit', md5(string_agg("id"::text, ',' ORDER BY "id")) FROM "kit_version" WHERE "activity_id" = ${id}::uuid
    UNION ALL SELECT 'grants', md5(string_agg("id"::text || ':' || COALESCE("revoked_at"::text, '') || ':' || COALESCE("used_at"::text, ''), ',' ORDER BY "id")) FROM "correction_grant" WHERE "activity_id" = ${id}::uuid`;
  return createHash("sha256").update(rows.map((r) => `${r.part}=${r.digest ?? "-"}`).join(";")).digest("hex");
}

/**
 * Buka Kembali kegiatan FINAL (alasan wajib, versi optimistik). Arsip final lama tetap utuh (immutable).
 * Seluruh gate sesi utama & jendela form pendukung dipaksa TUTUP (riwayat gate dicatat) — tidak terbuka otomatis
 * karena tanggal/toleransi lama; admin membuka secara eksplisit bila perlu koreksi. Token QR tidak berubah.
 */
export async function reopenActivity(id: string, version: number, reason: string, confirm: string, actor: Actor): Promise<{ version: number; closedGates: number }> {
  const why = requireReason(reason, "Alasan membuka kembali");
  if (String(confirm ?? "").trim().toUpperCase() !== "BUKA") throw new AppError("VALIDATION_FAILED", { message: 'Ketik "BUKA" untuk mengonfirmasi.', fields: { confirm: 'Ketik "BUKA".' } });
  return db().$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string; status: string; version: number; final_version_no: number | null }>>`
      SELECT "id", "status"::text AS "status", "version", "final_version_no" FROM "activity" WHERE "id" = ${id}::uuid AND "deleted_at" IS NULL FOR UPDATE`;
    const a = rows[0];
    if (!a) throw new AppError("NOT_FOUND", { message: "Kegiatan tidak ditemukan." });
    if (a.status !== "FINAL") throw new AppError("VALIDATION_FAILED", { message: "Hanya kegiatan final yang dapat dibuka kembali." });
    if (a.version !== version) throw new AppError("VERSION_CONFLICT", { message: "Kegiatan telah diubah dari perangkat lain. Muat ulang untuk melihat status terbaru." });
    const now = await dbNow(tx);
    const r = await tx.activity.update({ where: { id }, data: { status: "DIPUBLIKASIKAN", version: { increment: 1 } }, select: { version: true } });
    const forms = await tx.attendanceForm.findMany({ where: { activityId: id }, select: { id: true, formType: true, enabled: true, openBeforeMin: true, closeAfterMin: true } });
    const sessions = await tx.session.findMany({ where: { activityId: id, status: "ACTIVE" }, select: { id: true, status: true, startsAt: true, endsAt: true, auxFormId: true } });
    let closed = 0;
    const gateReason = "Kegiatan dibuka kembali dari final — ditutup sampai dibuka secara eksplisit";
    for (const s of sessions) {
      const targets = s.auxFormId ? forms.filter((f) => f.id === s.auxFormId) : forms.filter((f) => !isAuxForm(f.formType) && f.enabled);
      for (const f of targets) {
        const existing = await tx.sessionFormPolicy.findUnique({ where: { sessionId_formId: { sessionId: s.id, formId: f.id } } });
        if (existing?.mode === "PAKSA_TUTUP") continue;
        const next = { mode: "PAKSA_TUTUP" as const, openBeforeMin: existing?.openBeforeMin ?? null, closeAfterMin: existing?.closeAfterMin ?? null };
        const data: Prisma.SessionFormPolicyUncheckedCreateInput = { activityId: id, sessionId: s.id, formId: f.id, formType: f.formType as FormType, ...next, reason: gateReason, changedAt: now, changedBySession: actor.sessionId };
        await tx.sessionFormPolicy.upsert({ where: { sessionId_formId: { sessionId: s.id, formId: f.id } }, create: data, update: { ...next, reason: gateReason, changedAt: now, changedBySession: actor.sessionId, version: { increment: 1 } } });
        await recordGateEvent(tx, { activity: { id, status: "DIPUBLIKASIKAN" }, before: { session: s, form: f as never, policy: existing }, after: { session: s, form: f as never, policy: next }, source: "MANUAL", action: "close", reason: gateReason, actor, now, force: true });
        closed++;
      }
    }
    await audit(tx, actor, { action: "activity.reopen", activityId: id, entityType: "activity", entityId: id, reason: why, changes: { from: "FINAL", to: "DIPUBLIKASIKAN", archiveVersionRetained: a.final_version_no, closedGates: closed } });
    return { version: r.version, closedGates: closed };
  }, TX_OPTS);
}
