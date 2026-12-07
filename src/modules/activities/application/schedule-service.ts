/**
 * Jadwal, pengajar, dan kontrol buka/tutup (Master Prompt M3 §10–11, §13; DEC-110/111/113).
 * - ID sesi dibuat sekali dan tetap saat diubah; setelah publikasi perubahan wajib alasan + audit,
 *   sesi tidak dihapus (dibatalkan dengan alasan). Pada draf, sesi boleh dihapus permanen.
 * - Penugasan pengajar hanya roster PENGAJAR kegiatan yang sama (FK komposit + cek layanan).
 * - Status efektif dihitung dari jam DB; override per pasangan sesi × daftar hadir.
 */
import { db, type Prisma } from "@/shared/db";
import { AppError } from "@/shared/errors";
import { isAuxForm, type FormType, type MainFormType } from "../domain/categories";
import { evaluateGate, TOLERANCE_MAX_MINUTES, type GateMode, type GateResult } from "../domain/gate";
import { analyzeSchedule, compareSessions, nonTrainingSessions, validateSession, type ScheduleItem, type SessionInput } from "../domain/schedule";
import { dateOnly, isValidTime, toDbDate } from "../domain/time";
import { auxFormReady } from "./aux-service";
import { audit, bumpActivity, dbNow, isUniqueViolation, LEARNING, lockActivity, requireReason, TX_OPTS, type Actor, type LockedActivity, type Tx } from "./common";
import { recordGateEvent } from "./gate-history";

export type TeacherView = { assignmentId: string; rosterEntryId: string; name: string; position: number; addedAfterPublish: boolean };
export type PolicyView = { formId: string; formType: FormType; mode: GateMode; openBeforeMin: number | null; closeAfterMin: number | null; reason: string | null; changedAt: string };
export type GateView = GateResult & { formId: string; formType: FormType };
export type SessionView = {
  id: string;
  localDate: string;
  endLocalDate: string;
  startTime: string;
  endTime: string;
  startsAt: string;
  endsAt: string;
  title: string | null;
  status: "ACTIVE" | "CANCELLED";
  cancelReason: string | null;
  version: number;
  teachers: TeacherView[];
  policies: PolicyView[];
  gates: GateView[];
};

function toItem(s: { id: string; localDate: Date; endLocalDate: Date; startTime: string; endTime: string; startsAt: Date; endsAt: Date; title: string | null; titleKey: string | null }): ScheduleItem {
  return { id: s.id, localDate: dateOnly(s.localDate)!, endLocalDate: dateOnly(s.endLocalDate)!, startTime: s.startTime, endTime: s.endTime, startsAt: s.startsAt, endsAt: s.endsAt, title: s.title, titleKey: s.titleKey };
}

export async function listSessions(activityId: string) {
  const a0 = await db().activity.findFirst({ where: { id: activityId, deletedAt: null }, select: { status: true, kind: true, forms: { select: { id: true, formType: true, enabled: true, openBeforeMin: true, closeAfterMin: true } } } });
  if (!a0) throw new AppError("NOT_FOUND", { message: "Kegiatan tidak ditemukan." });
  // Jadwal utama: hanya form utama yang AKTIF × sesi utama. Jendela form pendukung → `auxSchedule` (M6.1).
  const a = { ...a0, forms: a0.forms.filter((f): f is typeof f & { formType: MainFormType } => !isAuxForm(f.formType) && f.enabled) };
  const [rows, now] = await Promise.all([
    db().session.findMany({
      where: { activityId, ...LEARNING },
      include: {
        teachers: { where: { status: "ACTIVE" }, orderBy: [{ position: "asc" }, { createdAt: "asc" }], include: { rosterEntry: { select: { snapName: true } } } },
        policies: true,
      },
    }),
    dbNow(),
  ]);
  rows.sort((x, y) => compareSessions(toItem(x), toItem(y)));
  const formOrder = ["PESERTA", "PENGAJAR", "UMUM", "NARASUMBER"] as const;
  const forms = [...a.forms].sort((x, y) => formOrder.indexOf(x.formType) - formOrder.indexOf(y.formType));
  const sessions: SessionView[] = rows.map((s) => ({
    id: s.id,
    localDate: dateOnly(s.localDate)!,
    endLocalDate: dateOnly(s.endLocalDate)!,
    startTime: s.startTime,
    endTime: s.endTime,
    startsAt: s.startsAt.toISOString(),
    endsAt: s.endsAt.toISOString(),
    title: s.title,
    status: s.status,
    cancelReason: s.cancelReason,
    version: s.version,
    teachers: s.teachers.map((t) => ({ assignmentId: t.id, rosterEntryId: t.rosterEntryId, name: t.rosterEntry.snapName, position: t.position, addedAfterPublish: t.addedAfterPublish })),
    policies: s.policies.map((p) => ({ formId: p.formId, formType: p.formType, mode: p.mode, openBeforeMin: p.openBeforeMin, closeAfterMin: p.closeAfterMin, reason: p.reason, changedAt: p.changedAt.toISOString() })),
    gates: forms.map((f) => {
      const p = s.policies.find((x) => x.formId === f.id);
      return {
        formId: f.id,
        formType: f.formType,
        ...evaluateGate({ activityStatus: a.status, sessionStatus: s.status, startsAt: s.startsAt, endsAt: s.endsAt, formOpenBefore: f.openBeforeMin, formCloseAfter: f.closeAfterMin, policy: p ? { mode: p.mode, openBeforeMin: p.openBeforeMin, closeAfterMin: p.closeAfterMin } : null }, now),
      };
    }),
  }));
  const active = rows.filter((s) => s.status === "ACTIVE");
  const tolB = Math.max(0, ...forms.map((f) => f.openBeforeMin));
  const tolA = Math.max(0, ...forms.map((f) => f.closeAfterMin));
  const analysis = analyzeSchedule(active.map(toItem), { before: tolB, after: tolA });
  const openNow: Record<string, number> = {};
  for (const s of sessions) for (const g of s.gates) if (g.state === "TERBUKA") openNow[g.formType] = (openNow[g.formType] ?? 0) + 1;
  return { sessions, analysis, now: now.toISOString(), openNow, forms: forms.map((f) => ({ id: f.id, type: f.formType, openBeforeMin: f.openBeforeMin, closeAfterMin: f.closeAfterMin })) };
}

function assertEditable(a: LockedActivity) {
  if (a.status !== "DRAF" && a.status !== "DIPUBLIKASIKAN") throw new AppError("VALIDATION_FAILED", { message: "Kegiatan tidak dapat diubah." });
}

async function activityRange(tx: Tx, a: LockedActivity) {
  return { start: dateOnly(a.start_date), end: dateOnly(a.end_date) };
}

function scheduleError(errors: Record<string, string>): never {
  throw new AppError("VALIDATION_FAILED", { message: "Periksa kembali isian jadwal yang ditandai.", fields: errors });
}

/** Peringatan OD-03 / tumpang tindih yang melibatkan sesi tertentu. */
async function warningsFor(tx: Tx, activityId: string, candidate: ScheduleItem, excludeId?: string): Promise<string[]> {
  const others = await tx.session.findMany({ where: { activityId, status: "ACTIVE", ...LEARNING, ...(excludeId ? { id: { not: excludeId } } : {}) } });
  const forms = await tx.attendanceForm.findMany({ where: { activityId, formType: { in: ["PESERTA", "PENGAJAR", "UMUM", "NARASUMBER"] }, enabled: true }, select: { openBeforeMin: true, closeAfterMin: true } });
  const items = [...others.map(toItem), candidate];
  const analysis = analyzeSchedule(items, { before: Math.max(0, ...forms.map((f) => f.openBeforeMin)), after: Math.max(0, ...forms.map((f) => f.closeAfterMin)) });
  if (analysis.identical.some((ids) => ids.includes(candidate.id))) {
    throw new AppError("VALIDATION_FAILED", { message: "Sesi identik (tanggal, jam, dan mata pelatihan sama) sudah ada.", fields: { title: "Sesi identik sudah ada." } });
  }
  const out: string[] = [];
  for (const w of analysis.warnings) {
    if (w.type === "SAME_TITLE_SAME_DAY" && w.sessionIds.includes(candidate.id)) out.push(`"${w.title}" sudah terjadwal pada tanggal yang sama di slot lain. Kedua slot akan menjadi sesi berbeda.`);
    if (w.type === "OVERLAP" && w.sessionIds.includes(candidate.id)) {
      const other = items.find((x) => x.id === (w.sessionIds[0] === candidate.id ? w.sessionIds[1] : w.sessionIds[0]));
      out.push(`${w.byTolerance ? "Jendela absensi (karena toleransi)" : "Waktu"} bertumpang tindih dengan sesi ${other?.title ?? ""} ${other?.startTime ?? ""}–${other?.endTime ?? ""} (${other?.localDate ?? ""}).`.replace(/\s+/g, " "));
    }
  }
  return out;
}

export type SessionWrite = { input: SessionInput; reason?: string | null; confirmWarnings?: boolean; teacherEntryIds?: string[] };

export async function createSession(activityId: string, w: SessionWrite, actor: Actor): Promise<{ id: string; warnings: string[] }> {
  try {
    return await db().$transaction(async (tx) => {
      const a = await lockActivity(tx, activityId);
      assertEditable(a);
      if (a.kind !== "PELATIHAN") throw new AppError("VALIDATION_FAILED", { message: "Sesi nonpelatihan dibentuk dari pengaturan frekuensi." });
      const why = a.status === "DIPUBLIKASIKAN" ? requireReason(w.reason, "Alasan perubahan jadwal") : null;
      const v = validateSession(w.input, await activityRange(tx, a), { requireTitle: true });
      if (!v.ok) scheduleError(v.errors);
      const tmpId = "00000000-0000-0000-0000-000000000000";
      const warnings = await warningsFor(tx, activityId, { id: tmpId, ...v.value });
      if (warnings.length && !w.confirmWarnings) throw new AppError("DUPLICATE", { message: warnings.join(" ") });
      const s = await tx.session.create({
        data: { activityId, localDate: toDbDate(v.value.localDate), endLocalDate: toDbDate(v.value.endLocalDate), startTime: v.value.startTime, endTime: v.value.endTime, startsAt: v.value.startsAt, endsAt: v.value.endsAt, title: v.value.title, titleKey: v.value.titleKey },
        select: { id: true },
      });
      if (w.teacherEntryIds?.length) await writeTeachers(tx, a, s.id, w.teacherEntryIds);
      await bumpActivity(tx, activityId);
      await audit(tx, actor, { action: "activity.session.create", activityId, entityType: "session", entityId: s.id, reason: why, changes: { date: v.value.localDate, start: v.value.startTime, end: v.value.endTime, title: v.value.title, teachers: w.teacherEntryIds?.length ?? 0, warnings: warnings.length, after_publish: a.status === "DIPUBLIKASIKAN" } });
      return { id: s.id, warnings };
    }, TX_OPTS);
  } catch (err) {
    if (isUniqueViolation(err, "session_identical_active")) throw new AppError("VALIDATION_FAILED", { message: "Sesi identik (tanggal, jam, dan mata pelatihan sama) sudah ada.", fields: { title: "Sesi identik sudah ada." } });
    throw err;
  }
}

export async function updateSession(activityId: string, sessionId: string, version: number, w: SessionWrite, actor: Actor): Promise<{ warnings: string[] }> {
  try {
    return await db().$transaction(async (tx) => {
      const a = await lockActivity(tx, activityId);
      assertEditable(a);
      const s = await tx.session.findFirst({ where: { id: sessionId, activityId, ...LEARNING } });
      if (!s) throw new AppError("NOT_FOUND", { message: "Sesi tidak ditemukan pada kegiatan ini." });
      if (s.version !== version) throw new AppError("VERSION_CONFLICT");
      if (s.status !== "ACTIVE") throw new AppError("VALIDATION_FAILED", { message: "Sesi yang dibatalkan tidak dapat diubah." });
      const why = a.status === "DIPUBLIKASIKAN" ? requireReason(w.reason, "Alasan perubahan jadwal") : null;
      const multi = a.kind === "NONPELATIHAN" && s.endLocalDate.getTime() !== s.localDate.getTime();
      const v = validateSession(w.input, await activityRange(tx, a), { requireTitle: a.kind === "PELATIHAN", allowMultiDay: multi });
      if (!v.ok) scheduleError(v.errors);
      const warnings = a.kind === "PELATIHAN" ? await warningsFor(tx, activityId, { id: sessionId, ...v.value }, sessionId) : [];
      // Hanya peringatan BARU (yang belum ada sebelum perubahan ini) yang memerlukan konfirmasi ulang.
      const existing = a.kind === "PELATIHAN" ? new Set(await warningsFor(tx, activityId, toItem(s), sessionId)) : new Set<string>();
      const fresh = warnings.filter((x) => !existing.has(x));
      if (fresh.length && !w.confirmWarnings) throw new AppError("DUPLICATE", { message: fresh.join(" ") });
      // Kontrak M4 (aktif): sesi yang sudah memiliki catatan kehadiran tidak boleh dipindah tanggal/jam (koreksi = M7).
      // Perbaikan judul (mapel) tetap boleh dengan alasan; catatan menyimpan snapshot sesi saat pengisian.
      const moved = dateOnly(s.localDate) !== v.value.localDate || dateOnly(s.endLocalDate) !== v.value.endLocalDate || s.startTime !== v.value.startTime || s.endTime !== v.value.endTime;
      if (moved && (await tx.attendanceRecord.count({ where: { sessionId } })) > 0) {
        throw new AppError("IN_USE", { message: "Sesi ini sudah memiliki catatan kehadiran sehingga tanggal dan jamnya tidak dapat diubah. Koreksi kehadiran belum tersedia." });
      }
      await tx.session.update({
        where: { id: sessionId },
        data: { localDate: toDbDate(v.value.localDate), endLocalDate: toDbDate(v.value.endLocalDate), startTime: v.value.startTime, endTime: v.value.endTime, startsAt: v.value.startsAt, endsAt: v.value.endsAt, title: v.value.title, titleKey: v.value.titleKey, version: { increment: 1 } },
      });
      if (moved && a.status === "DIPUBLIKASIKAN") {
        // M6: jendela jadwal efektif berubah → peristiwa AUTO per daftar hadir (tanpa mengklaim observasi).
        const [forms, policies, now] = await Promise.all([tx.attendanceForm.findMany({ where: { activityId }, select: { id: true, formType: true, openBeforeMin: true, closeAfterMin: true } }), tx.sessionFormPolicy.findMany({ where: { sessionId } }), dbNow(tx)]);
        for (const f of forms) {
          const pol = policies.find((p) => p.formId === f.id) ?? null;
          await recordGateEvent(tx, { activity: a, before: { session: s, form: f, policy: pol }, after: { session: { ...s, startsAt: v.value.startsAt, endsAt: v.value.endsAt }, form: f, policy: pol }, source: "AUTO", action: "schedule_change", reason: why, actor, now });
        }
      }
      await bumpActivity(tx, activityId);
      await audit(tx, actor, {
        action: "activity.session.update",
        activityId,
        entityType: "session",
        entityId: sessionId,
        reason: why,
        changes: { before: { date: dateOnly(s.localDate), start: s.startTime, end: s.endTime, title: s.title }, after: { date: v.value.localDate, start: v.value.startTime, end: v.value.endTime, title: v.value.title }, after_publish: a.status === "DIPUBLIKASIKAN" },
      });
      return { warnings };
    }, TX_OPTS);
  } catch (err) {
    if (isUniqueViolation(err, "session_identical_active")) throw new AppError("VALIDATION_FAILED", { message: "Sesi identik (tanggal, jam, dan mata pelatihan sama) sudah ada.", fields: { title: "Sesi identik sudah ada." } });
    throw err;
  }
}

/** Draf: hapus permanen. Setelah publikasi: batalkan dengan alasan (catatan & ID tetap). */
export async function cancelSession(activityId: string, sessionId: string, version: number, reason: string | null, actor: Actor): Promise<{ mode: "DELETED" | "CANCELLED" }> {
  return db().$transaction(async (tx) => {
    const a = await lockActivity(tx, activityId);
    assertEditable(a);
    const s = await tx.session.findFirst({ where: { id: sessionId, activityId, ...LEARNING } });
    if (!s) throw new AppError("NOT_FOUND", { message: "Sesi tidak ditemukan pada kegiatan ini." });
    if (s.version !== version) throw new AppError("VERSION_CONFLICT");
    if (a.status === "DRAF") {
      await tx.sessionTeacher.deleteMany({ where: { sessionId } });
      await tx.sessionFormPolicy.deleteMany({ where: { sessionId } });
      await tx.session.delete({ where: { id: sessionId } });
      await bumpActivity(tx, activityId);
      await audit(tx, actor, { action: "activity.session.delete_draft", activityId, entityType: "session", entityId: sessionId, changes: { date: dateOnly(s.localDate), title: s.title } });
      return { mode: "DELETED" as const };
    }
    if (s.status === "CANCELLED") return { mode: "CANCELLED" as const };
    const why = requireReason(reason, "Alasan pembatalan");
    if ((await tx.attendanceRecord.count({ where: { sessionId } })) > 0) {
      throw new AppError("IN_USE", { message: "Sesi ini sudah memiliki catatan kehadiran sehingga tidak dapat dibatalkan. Koreksi kehadiran belum tersedia." });
    }
    await tx.session.update({ where: { id: sessionId }, data: { status: "CANCELLED", cancelReason: why, version: { increment: 1 } } });
    {
      const [forms, policies, now] = await Promise.all([tx.attendanceForm.findMany({ where: { activityId }, select: { id: true, formType: true, openBeforeMin: true, closeAfterMin: true } }), tx.sessionFormPolicy.findMany({ where: { sessionId } }), dbNow(tx)]);
      for (const f of forms) {
        const pol = policies.find((p) => p.formId === f.id) ?? null;
        await recordGateEvent(tx, { activity: a, before: { session: s, form: f, policy: pol }, after: { session: { ...s, status: "CANCELLED" }, form: f, policy: pol }, source: "AUTO", action: "cancel", reason: why, actor, now, force: true });
      }
    }
    await bumpActivity(tx, activityId);
    await audit(tx, actor, { action: "activity.session.cancel", activityId, entityType: "session", entityId: sessionId, reason: why, changes: { date: dateOnly(s.localDate), title: s.title } });
    return { mode: "CANCELLED" as const };
  }, TX_OPTS);
}

async function writeTeachers(tx: Tx, a: LockedActivity, sessionId: string, entryIds: string[]): Promise<{ added: number; removed: number }> {
  const ids = [...new Set(entryIds)];
  if (ids.length > 50) throw new AppError("VALIDATION_FAILED", { message: "Terlalu banyak pengajar untuk satu sesi (maksimal 50)." });
  const valid = await tx.rosterEntry.findMany({ where: { id: { in: ids }, activityId: a.id, formType: "PENGAJAR", status: "ACTIVE" }, select: { id: true } });
  if (valid.length !== ids.length) throw new AppError("VALIDATION_FAILED", { message: "Pengajar harus berasal dari daftar pengajar aktif kegiatan ini." });
  const current = await tx.sessionTeacher.findMany({ where: { sessionId, status: "ACTIVE" } });
  const keep = new Set(ids);
  let removed = 0;
  for (const c of current) {
    if (!keep.has(c.rosterEntryId)) {
      // Kontrak M4 (aktif): penugasan yang sudah ditandatangani tidak dapat dilepas (koreksi = M7).
      if ((await tx.attendanceRecord.count({ where: { assignmentId: c.id } })) > 0) {
        throw new AppError("IN_USE", { message: "Pengajar ini sudah menandatangani sesi tersebut sehingga tidak dapat dilepas. Koreksi kehadiran belum tersedia." });
      }
      await tx.sessionTeacher.update({ where: { id: c.id }, data: { status: "REMOVED", removedAt: new Date() } });
      removed++;
    }
  }
  let added = 0;
  const afterPublish = a.status === "DIPUBLIKASIKAN";
  for (const [i, entryId] of ids.entries()) {
    const cur = current.find((c) => c.rosterEntryId === entryId);
    if (cur) {
      if (cur.position !== i + 1) await tx.sessionTeacher.update({ where: { id: cur.id }, data: { position: i + 1 } });
    } else {
      await tx.sessionTeacher.create({ data: { activityId: a.id, sessionId, rosterEntryId: entryId, position: i + 1, addedAfterPublish: afterPublish } });
      added++;
    }
  }
  return { added, removed };
}

/**
 * Tetapkan pengajar sesi (urutan = posisi). Tidak ada batas dua orang. Setelah publikasi, perubahan pada
 * sesi yang sudah berakhir wajib alasan (DEC-107) — tanpa tanda tangan otomatis.
 */
export async function setSessionTeachers(activityId: string, sessionId: string, entryIds: string[], reason: string | null, actor: Actor): Promise<{ added: number; removed: number }> {
  return db().$transaction(async (tx) => {
    const a = await lockActivity(tx, activityId);
    assertEditable(a);
    if (a.kind !== "PELATIHAN") throw new AppError("VALIDATION_FAILED", { message: "Penugasan pengajar hanya untuk pelatihan." });
    const s = await tx.session.findFirst({ where: { id: sessionId, activityId, ...LEARNING }, select: { id: true, status: true, endsAt: true, title: true } });
    if (!s) throw new AppError("NOT_FOUND", { message: "Sesi tidak ditemukan pada kegiatan ini." });
    if (s.status !== "ACTIVE") throw new AppError("VALIDATION_FAILED", { message: "Sesi yang dibatalkan tidak dapat diubah." });
    const now = await dbNow(tx);
    const past = s.endsAt <= now;
    const why = a.status === "DIPUBLIKASIKAN" && past ? requireReason(reason, "Alasan penugasan pada sesi yang sudah berlalu") : (reason?.trim() || null);
    // Kontrak M4 (aktif di writeTeachers): penugasan yang sudah memiliki tanda tangan tidak boleh dilepas.
    const res = await writeTeachers(tx, a, sessionId, entryIds);
    if (res.added || res.removed) await bumpActivity(tx, activityId);
    await audit(tx, actor, { action: "activity.session.teachers", activityId, entityType: "session", entityId: sessionId, reason: why, changes: { ...res, total: entryIds.length, pastSession: past, after_publish: a.status === "DIPUBLIKASIKAN" } });
    return res;
  }, TX_OPTS);
}

/** Jadwal nonpelatihan (TD-M3-01). Pada DRAF jadwal dibentuk ulang dari frekuensi; setelah publikasi ubah per sesi. */
export async function setNonTrainingSchedule(
  activityId: string,
  version: number,
  input: { mode: "SEKALI" | "HARIAN"; start: string; end: string; perDay?: Record<string, { start: string; end: string }> },
  actor: Actor,
): Promise<{ version: number; sessions: number }> {
  return db().$transaction(async (tx) => {
    const a = await lockActivity(tx, activityId, version);
    if (a.kind !== "NONPELATIHAN") throw new AppError("VALIDATION_FAILED", { message: "Hanya untuk kegiatan nonpelatihan." });
    if (a.status !== "DRAF") throw new AppError("VALIDATION_FAILED", { message: "Frekuensi terkunci setelah publikasi. Ubah jam per sesi melalui Workspace." });
    const range = await activityRange(tx, a);
    if (!range.start || !range.end) throw new AppError("VALIDATION_FAILED", { message: "Isi tanggal kegiatan pada langkah Informasi terlebih dahulu." });
    if (!isValidTime(input.start) || !isValidTime(input.end)) scheduleError({ start: "Jam wajib berformat JJ:MM." });
    const inputs = nonTrainingSessions(input.mode, { start: range.start, end: range.end }, { start: input.start, end: input.end }, input.perDay);
    const valid = [];
    for (const i of inputs) {
      const v = validateSession(i, range, { requireTitle: false, allowMultiDay: input.mode === "SEKALI" });
      if (!v.ok) throw new AppError("VALIDATION_FAILED", { message: `Jadwal ${i.date}: ${Object.values(v.errors).join(" ")}`, fields: { [`day:${i.date}`]: Object.values(v.errors).join(" ") } });
      valid.push(v.value);
    }
    await tx.sessionFormPolicy.deleteMany({ where: { activityId } });
    await tx.session.deleteMany({ where: { activityId, ...LEARNING } });
    for (const v of valid) {
      await tx.session.create({ data: { activityId, localDate: toDbDate(v.localDate), endLocalDate: toDbDate(v.endLocalDate), startTime: v.startTime, endTime: v.endTime, startsAt: v.startsAt, endsAt: v.endsAt } });
    }
    const r = await tx.activity.update({ where: { id: activityId }, data: { attendanceMode: input.mode, version: { increment: 1 } }, select: { version: true } });
    await audit(tx, actor, { action: "activity.schedule.nonpelatihan", activityId, entityType: "activity", entityId: activityId, changes: { mode: input.mode, sessions: valid.length } });
    return { version: r.version, sessions: valid.length };
  }, TX_OPTS);
}

// ── Kontrol buka/tutup ──────────────────────────────────────────────────────

/**
 * Override per pasangan sesi × daftar hadir (DEC-111). Mode menetap sampai IKUTI_JADWAL.
 * Membuka kembali sesi yang jadwalnya sudah berakhir wajib alasan + audit. Toleransi khusus sesi opsional.
 */
export async function setGatePolicy(
  activityId: string,
  sessionId: string,
  formId: string,
  input: { mode?: GateMode; openBeforeMin?: number | null; closeAfterMin?: number | null; reason?: string | null },
  actor: Actor,
): Promise<GateView> {
  for (const v of [input.openBeforeMin, input.closeAfterMin]) {
    if (v !== undefined && v !== null && (!Number.isInteger(v) || v < 0 || v > TOLERANCE_MAX_MINUTES)) throw new AppError("VALIDATION_FAILED", { message: `Toleransi harus bilangan bulat 0–${TOLERANCE_MAX_MINUTES} menit.` });
  }
  return db().$transaction(async (tx) => {
    const a = await lockActivity(tx, activityId);
    assertEditable(a);
    const s = await tx.session.findFirst({ where: { id: sessionId, activityId } });
    const f = await tx.attendanceForm.findFirst({ where: { id: formId, activityId } });
    if (!s || !f) throw new AppError("NOT_FOUND", { message: "Sesi atau daftar hadir tidak ditemukan pada kegiatan ini." });
    // M6.1: form pendukung hanya pada jendelanya sendiri; form utama hanya pada sesi utama.
    if (isAuxForm(f.formType) ? s.auxFormId !== f.id : s.auxFormId !== null) throw new AppError("NOT_FOUND", { message: "Sesi atau daftar hadir tidak ditemukan pada kegiatan ini." });
    if (input.mode === "PAKSA_BUKA" && isAuxForm(f.formType) && !(await auxFormReady(tx, f.id, f.formType))) {
      throw new AppError("VALIDATION_FAILED", { message: "Form belum siap dibuka. Lengkapi jadwal, lokasi, atau daftar barang terlebih dahulu." });
    }
    if (s.status !== "ACTIVE") throw new AppError("VALIDATION_FAILED", { message: "Sesi dibatalkan tidak dapat dibuka." });
    if (input.mode && input.mode !== "IKUTI_JADWAL" && a.status !== "DIPUBLIKASIKAN") throw new AppError("VALIDATION_FAILED", { message: "Buka/tutup manual hanya tersedia setelah kegiatan dipublikasikan." });
    const now = await dbNow(tx);
    const existing = await tx.sessionFormPolicy.findUnique({ where: { sessionId_formId: { sessionId, formId } } });
    const next = {
      mode: input.mode ?? existing?.mode ?? "IKUTI_JADWAL",
      openBeforeMin: input.openBeforeMin !== undefined ? input.openBeforeMin : (existing?.openBeforeMin ?? null),
      closeAfterMin: input.closeAfterMin !== undefined ? input.closeAfterMin : (existing?.closeAfterMin ?? null),
    };
    const before = evaluateGate({ activityStatus: a.status, sessionStatus: s.status, startsAt: s.startsAt, endsAt: s.endsAt, formOpenBefore: f.openBeforeMin, formCloseAfter: f.closeAfterMin, policy: existing }, now);
    const after = evaluateGate({ activityStatus: a.status, sessionStatus: s.status, startsAt: s.startsAt, endsAt: s.endsAt, formOpenBefore: f.openBeforeMin, formCloseAfter: f.closeAfterMin, policy: next }, now);
    const reopenPast = next.mode === "PAKSA_BUKA" && now >= after.closeAt;
    const why = reopenPast ? requireReason(input.reason, "Alasan membuka kembali sesi yang sudah berakhir") : (input.reason?.replace(/\s+/g, " ").trim().slice(0, 500) || null);
    const data: Prisma.SessionFormPolicyUncheckedCreateInput = { activityId, sessionId, formId, formType: f.formType, ...next, reason: why, changedAt: now, changedBySession: actor.sessionId };
    await tx.sessionFormPolicy.upsert({ where: { sessionId_formId: { sessionId, formId } }, create: data, update: { ...next, reason: why, changedAt: now, changedBySession: actor.sessionId, version: { increment: 1 } } });
    // M6: riwayat buka/tutup (append-only) dalam transaksi & kunci yang sama.
    const prevMode = existing?.mode ?? "IKUTI_JADWAL";
    const toleranceChanged = (existing?.openBeforeMin ?? null) !== next.openBeforeMin || (existing?.closeAfterMin ?? null) !== next.closeAfterMin;
    if (prevMode !== next.mode || toleranceChanged) {
      const source = next.mode === prevMode ? "MANUAL" : next.mode === "PAKSA_BUKA" ? (reopenPast ? "REOPEN" : "MANUAL") : next.mode === "PAKSA_TUTUP" ? "MANUAL" : "RETURN_TO_SCHEDULE";
      const action = next.mode === prevMode ? "tolerance" : next.mode === "PAKSA_BUKA" ? "open" : next.mode === "PAKSA_TUTUP" ? "close" : "follow_schedule";
      await recordGateEvent(tx, { activity: a, before: { session: s, form: f, policy: existing }, after: { session: s, form: f, policy: next }, source, action, reason: why, actor, now, force: prevMode !== next.mode });
    }
    await bumpActivity(tx, activityId);
    await audit(tx, actor, {
      action: reopenPast ? "activity.gate.reopen_past" : "activity.gate.set",
      activityId,
      entityType: "session_form_policy",
      entityId: sessionId,
      reason: why,
      changes: { formType: f.formType, mode: [existing?.mode ?? "IKUTI_JADWAL", next.mode], tolerance: [[existing?.openBeforeMin ?? null, existing?.closeAfterMin ?? null], [next.openBeforeMin, next.closeAfterMin]], state: [before.state, after.state] },
    });
    return { ...after, formId, formType: f.formType };
  }, TX_OPTS);
}
