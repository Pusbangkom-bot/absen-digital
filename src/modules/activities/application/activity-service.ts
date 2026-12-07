/**
 * Kegiatan: draf, informasi, publikasi, hapus draf, daftar, dashboard, duplikasi (Master Prompt M3 §5–7, §14, §16–17).
 * Seluruh mutasi melewati kunci baris kegiatan (lockActivity) + optimistic locking `version`.
 */
import { db, Prisma } from "@/shared/db";
import { maskNip } from "@/shared/domain/nip";
import { AppError } from "@/shared/errors";
import { categoryByCode, categoryFilterCodes, categoryLabel, CATEGORIES, displayCategory, normalizeActivityForm, formTypesFor, isAuxForm, type ActivityKind, type CategoryCode, type FormType, type MainFormType } from "../domain/categories";
import { timeLabel, TOLERANCE_MAX_MINUTES, type TimeLabel } from "../domain/gate";
import { evaluatePublish, type PublishEvaluation } from "../domain/publish";
import { addDays, dateOnly, dayDiff, isValidDate, MAX_ACTIVITY_DAYS, toDbDate, wibDate, wibInstant } from "../domain/time";
import { generateFormToken } from "../infrastructure/token";
import { auxKitOverLimit, auxSummaries, copyKitConfig, type AuxFormSummary } from "./aux-service";
import { recordGateEvent } from "./gate-history";
import { audit, bumpActivity, dbNow, isUniqueViolation, LEARNING, LIVE, lockActivity, requireReason, TX_OPTS, type Actor, type Tx } from "./common";
import { PERSON_SNAPSHOT_SELECT, snapshotFromPerson } from "./roster-service";

export const NAME_MAX = 300;
export const LOCATION_MAX = 300;

async function categoryId(client: Tx | ReturnType<typeof db>, code: CategoryCode): Promise<{ id: string; kind: ActivityKind }> {
  const c = await client.activityCategory.findUnique({ where: { code }, select: { id: true, kind: true, isActive: true } });
  if (!c || !c.isActive) throw new AppError("VALIDATION_FAILED", { message: "Kategori kegiatan tidak tersedia." });
  return { id: c.id, kind: c.kind };
}

async function createForms(tx: Tx, activityId: string, kind: ActivityKind, categoryCode?: CategoryCode, tolerance?: Partial<Record<FormType, { before: number; after: number }>>) {
  for (const formType of formTypesFor(kind, categoryCode)) {
    const t = tolerance?.[formType];
    await tx.attendanceForm.create({ data: { activityId, formType, token: generateFormToken(), openBeforeMin: t?.before ?? 0, closeAfterMin: t?.after ?? 0 } });
  }
}

// ── Buat draf (idempoten) ───────────────────────────────────────────────────

export async function createDraft(input: { createKey: string; categoryCode: CategoryCode }, actor: Actor): Promise<{ id: string; created: boolean }> {
  const existing = await db().activity.findUnique({ where: { createKey: input.createKey }, select: { id: true } });
  if (existing) return { id: existing.id, created: false };
  const cat = categoryByCode(input.categoryCode);
  if (!cat) throw new AppError("VALIDATION_FAILED", { message: "Kategori kegiatan tidak dikenal." });
  try {
    const id = await db().$transaction(async (tx) => {
      const c = await categoryId(tx, input.categoryCode);
      const a = await tx.activity.create({ data: { createKey: input.createKey, categoryId: c.id, kind: c.kind, wizardStep: 1 }, select: { id: true } });
      await createForms(tx, a.id, c.kind, input.categoryCode);
      await audit(tx, actor, { action: "activity.draft.create", activityId: a.id, entityType: "activity", entityId: a.id, changes: { category: input.categoryCode, kind: c.kind } });
      return a.id;
    }, TX_OPTS);
    return { id, created: true };
  } catch (err) {
    // Klik ganda / dua tab: kunci idempoten yang sama → kembalikan draf yang sudah dibuat.
    if (isUniqueViolation(err)) {
      const again = await db().activity.findUnique({ where: { createKey: input.createKey }, select: { id: true } });
      if (again) return { id: again.id, created: false };
    }
    throw err;
  }
}

// ── Detail ──────────────────────────────────────────────────────────────────

export type FormView = { id: string; type: MainFormType; openBeforeMin: number; closeAfterMin: number; version: number };

export type ActivityDetail = {
  id: string;
  kind: ActivityKind;
  /** M8: kategori tampil (baku); `sourceCode` = kategori tersimpan (bisa kategori lama); `label` satu baris. */
  category: { code: CategoryCode; name: string; sourceCode: string; sourceName: string; form: string | null; label: string; legacy: boolean };
  /** M8: Bentuk Kegiatan manual (Kegiatan Lainnya). */
  activityForm: string | null;
  name: string;
  organizer: { id: string; name: string; active: boolean } | null;
  organizerName: string | null;
  startDate: string | null;
  endDate: string | null;
  location: string | null;
  status: "DRAF" | "DIPUBLIKASIKAN" | "FINAL";
  attendanceMode: "SEKALI" | "HARIAN" | null;
  allowOther: boolean;
  datesReviewed: boolean;
  duplicatedFrom: { id: string; name: string } | null;
  wizardStep: number;
  version: number;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
  forms: FormView[];
  /** M6.1: form administrasi pendukung yang pernah diaktifkan (aktif/nonaktif) + kesiapan. */
  auxForms: AuxFormSummary[];
  /** M9.4.1: status daftar hadir Narasumber khusus FGD (aktif default pada FGD baru, dapat dinonaktifkan bila belum ada catatan). */
  narasumber: { supported: boolean; enabled: boolean; formId: string | null; count: number; activeRecords: number; hasEvidence: boolean };
  counts: { participants: number; teachers: number; speakers: number; sessions: number; cancelledSessions: number; others: number };
  timeLabel: TimeLabel | null;
  todayWib: string;
  /** M7: tujuan kegiatan & siklus final. */
  trial: { source: "ADMIN_NO_RECORDS" | "PO_AUTHORIZATION"; markedAt: string } | null;
  cleared: boolean;
  finalVersionNo: number | null;
};

export async function getActivity(id: string): Promise<ActivityDetail> {
  const a = await db().activity.findFirst({
    where: { id, ...LIVE },
    include: {
      category: { select: { code: true, name: true } },
      organizer: { select: { id: true, name: true, isActive: true } },
      duplicatedFrom: { select: { id: true, name: true } },
      forms: { orderBy: { formType: "asc" } },
    },
  });
  if (!a) throw new AppError("NOT_FOUND", { message: "Kegiatan tidak ditemukan." });
  const [roster, sessions, now] = await Promise.all([
    // Peserta/pengajar = TERDAFTAR (origin ≠ LAINNYA) — sama dengan penyebut Monitoring (M5); Lainnya dihitung terpisah.
    db().rosterEntry.groupBy({ by: ["formType"], where: { activityId: id, status: "ACTIVE", origin: { not: "LAINNYA" } }, _count: { _all: true } }),
    db().session.groupBy({ by: ["status"], where: { activityId: id, ...LEARNING }, _count: { _all: true } }),
    dbNow(),
  ]);
  const rc = (t: FormType) => roster.find((r) => r.formType === t)?._count._all ?? 0;
  const today = wibDate(now);
  const disp = displayCategory(a.category.code, a.activityForm);
  const nsForm = a.forms.find((f) => f.formType === "NARASUMBER") ?? null;
  const [nsActiveRecs, nsAnyRecs] = nsForm
    ? await Promise.all([
        db().attendanceRecord.count({ where: { formId: nsForm.id, status: "ACTIVE" } }),
        db().attendanceRecord.count({ where: { formId: nsForm.id } }),
      ])
    : [0, 0];
  const mainFormOrder = (t: string) => (t === "PESERTA" || t === "UMUM" ? 0 : t === "PENGAJAR" || t === "NARASUMBER" ? 1 : 2);
  return {
    id: a.id,
    kind: a.kind,
    category: { code: disp.code, name: disp.name, sourceCode: a.category.code, sourceName: a.category.name, form: disp.form, label: categoryLabel(a.category.code, a.activityForm), legacy: disp.legacy },
    activityForm: a.activityForm,
    name: a.name,
    organizer: a.organizer ? { id: a.organizer.id, name: a.organizer.name, active: a.organizer.isActive } : null,
    organizerName: a.organizerName,
    startDate: dateOnly(a.startDate),
    endDate: dateOnly(a.endDate),
    location: a.location,
    status: a.status,
    attendanceMode: a.attendanceMode,
    allowOther: a.allowOther,
    datesReviewed: a.datesReviewed,
    duplicatedFrom: a.duplicatedFrom,
    wizardStep: a.wizardStep,
    version: a.version,
    createdAt: a.createdAt.toISOString(),
    updatedAt: a.updatedAt.toISOString(),
    publishedAt: a.publishedAt?.toISOString() ?? null,
    trial: a.trialMarkedAt ? { source: a.trialSource as "ADMIN_NO_RECORDS" | "PO_AUTHORIZATION", markedAt: a.trialMarkedAt.toISOString() } : null,
    cleared: !!a.documentsClearedAt,
    finalVersionNo: a.finalVersionNo,
    forms: a.forms
      .filter((f) => !isAuxForm(f.formType) && f.enabled)
      .sort((x, y) => mainFormOrder(x.formType) - mainFormOrder(y.formType))
      .map((f) => ({ id: f.id, type: f.formType as MainFormType, openBeforeMin: f.openBeforeMin, closeAfterMin: f.closeAfterMin, version: f.version })),
    auxForms: a.kind === "PELATIHAN" ? await auxSummaries(db(), id) : [],
    narasumber: {
      supported: a.kind === "NONPELATIHAN" && disp.code === "FGD",
      enabled: Boolean(nsForm?.enabled),
      formId: nsForm?.id ?? null,
      count: rc("NARASUMBER"),
      activeRecords: nsActiveRecs,
      hasEvidence: nsAnyRecs > 0,
    },
    counts: {
      participants: a.kind === "PELATIHAN" ? rc("PESERTA") : rc("UMUM"),
      teachers: rc("PENGAJAR"),
      speakers: nsForm?.enabled ? rc("NARASUMBER") : 0,
      others: await db().rosterEntry.count({ where: { activityId: id, status: "ACTIVE", origin: "LAINNYA" } }),
      sessions: sessions.find((s) => s.status === "ACTIVE")?._count._all ?? 0,
      cancelledSessions: sessions.find((s) => s.status === "CANCELLED")?._count._all ?? 0,
    },
    timeLabel: timeLabel({ start: dateOnly(a.startDate), end: dateOnly(a.endDate) }, today),
    todayWib: today,
  };
}

// ── Ubah informasi ──────────────────────────────────────────────────────────

export type InfoPatch = {
  name?: string;
  /** M8: Bentuk Kegiatan (Kegiatan Lainnya). */
  activityForm?: string | null;
  organizerId?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  location?: string | null;
  wizardStep?: number;
  /** Konfirmasi tinjauan tanggal kegiatan hasil duplikasi. */
  datesReviewed?: boolean;
};

export async function updateInfo(id: string, version: number, patch: InfoPatch, reason: string | null, actor: Actor): Promise<{ version: number }> {
  return db().$transaction(async (tx) => {
    const a = await lockActivity(tx, id, version);
    const published = a.status === "DIPUBLIKASIKAN";
    const fields: Record<string, string> = {};
    const data: Prisma.ActivityUncheckedUpdateInput = {};
    const changed: string[] = [];
    if (patch.name !== undefined) {
      const name = patch.name.replace(/\s+/g, " ").trim();
      if (name.length > NAME_MAX) fields.name = `Nama kegiatan maksimal ${NAME_MAX} karakter.`;
      else if (published && !name) fields.name = "Nama kegiatan wajib diisi.";
      else {
        data.name = name;
        changed.push("name");
      }
    }
    if (patch.activityForm !== undefined) {
      const cat = await tx.activity.findUniqueOrThrow({ where: { id }, select: { category: { select: { code: true } } } });
      const d = displayCategory(cat.category.code, null);
      const nf = normalizeActivityForm(patch.activityForm);
      if (nf.error) fields.activityForm = nf.error;
      else if (d.code !== "LAINNYA" && nf.value) fields.activityForm = "Bentuk kegiatan hanya untuk jenis Kegiatan Lainnya.";
      else if (published && d.code === "LAINNYA" && !d.legacy && !nf.value) fields.activityForm = "Bentuk kegiatan wajib diisi.";
      else {
        data.activityForm = nf.value;
        changed.push("activityForm");
      }
    }
    if (patch.location !== undefined) {
      const loc = (patch.location ?? "").replace(/\s+/g, " ").trim();
      if (loc.length > LOCATION_MAX) fields.location = `Tempat maksimal ${LOCATION_MAX} karakter.`;
      else {
        data.location = loc || null;
        changed.push("location");
      }
    }
    if (patch.organizerId !== undefined) {
      if (patch.organizerId === null) {
        if (published) fields.organizer = "Unit penyelenggara wajib dipilih.";
        else {
          data.organizerId = null;
          data.organizerName = null;
          changed.push("organizer");
        }
      } else {
        const o = await tx.organizerUnit.findUnique({ where: { id: patch.organizerId }, select: { id: true, name: true, isActive: true } });
        if (!o || !o.isActive) fields.organizer = "Unit penyelenggara tidak ditemukan atau nonaktif.";
        else {
          data.organizerId = o.id;
          data.organizerName = o.name;
          changed.push("organizer");
        }
      }
    }
    const start = patch.startDate !== undefined ? patch.startDate : dateOnly(a.start_date);
    const end = patch.endDate !== undefined ? patch.endDate : dateOnly(a.end_date);
    if (patch.startDate !== undefined || patch.endDate !== undefined) {
      if (start && !isValidDate(start)) fields.startDate = "Tanggal mulai tidak valid.";
      if (end && !isValidDate(end)) fields.endDate = "Tanggal selesai tidak valid.";
      if (!fields.startDate && !fields.endDate && start && end) {
        if (start > end) fields.endDate = "Tanggal selesai tidak boleh sebelum tanggal mulai.";
        else if (dayDiff(start, end) + 1 > MAX_ACTIVITY_DAYS) fields.endDate = `Rentang kegiatan maksimal ${MAX_ACTIVITY_DAYS} hari.`;
      }
      if (published && (!start || !end)) fields.startDate = "Tanggal kegiatan wajib diisi.";
      if (published && !fields.startDate && !fields.endDate && start && end) {
        const outside = await tx.session.count({ where: { activityId: id, status: "ACTIVE", ...LEARNING, OR: [{ localDate: { lt: toDbDate(start) } }, { endLocalDate: { gt: toDbDate(end) } }] } });
        if (outside > 0) fields.endDate = `${outside} sesi berada di luar rentang baru. Ubah atau batalkan sesi tersebut terlebih dahulu.`;
      }
      if (!fields.startDate && !fields.endDate) {
        data.startDate = start ? toDbDate(start) : null;
        data.endDate = end ? toDbDate(end) : null;
        changed.push("dates");
      }
    }
    if (patch.datesReviewed === true) {
      data.datesReviewed = true;
      changed.push("datesReviewed");
    }
    if (Object.keys(fields).length) throw new AppError("VALIDATION_FAILED", { message: "Periksa kembali isian yang ditandai.", fields });
    if (patch.wizardStep !== undefined && a.status === "DRAF") data.wizardStep = Math.min(5, Math.max(1, Math.floor(patch.wizardStep)));
    const why = published && changed.length ? requireReason(reason, "Alasan perubahan") : null;
    const r = await tx.activity.update({ where: { id }, data: { ...data, version: { increment: 1 } }, select: { version: true } });
    if (changed.length) {
      await audit(tx, actor, { action: published ? "activity.update_published" : "activity.draft.update", activityId: id, entityType: "activity", entityId: id, reason: why, changes: { fields: changed } });
    }
    return { version: r.version };
  }, TX_OPTS);
}

/** Ganti kategori pada DRAF. Bila jenis dasar berubah, bagian terdampak di-reset (wajib konfirmasi). */
export async function changeCategory(id: string, version: number, code: CategoryCode, confirmReset: boolean, actor: Actor): Promise<{ version: number; reset: boolean }> {
  return db().$transaction(async (tx) => {
    const a = await lockActivity(tx, id, version);
    if (a.status !== "DRAF") throw new AppError("VALIDATION_FAILED", { message: "Jenis kegiatan terkunci setelah dipublikasikan. Buat kegiatan baru bila perlu." });
    const c = await categoryId(tx, code);
    const kindChanged = c.kind !== a.kind;
    let reset = kindChanged;
    if (kindChanged) {
      const [roster, sessions] = await Promise.all([tx.rosterEntry.count({ where: { activityId: id } }), tx.session.count({ where: { activityId: id } })]);
      if ((roster > 0 || sessions > 0) && !confirmReset) {
        throw new AppError("VALIDATION_FAILED", {
          message: `Mengganti jenis ${a.kind === "PELATIHAN" ? "pelatihan ke nonpelatihan" : "nonpelatihan ke pelatihan"} akan menghapus ${roster} entri daftar peserta/pengajar dan ${sessions} sesi pada draf ini, serta membentuk ulang daftar hadir. Konfirmasi untuk melanjutkan.`,
          fields: { category: "CONFIRM_RESET" },
        });
      }
      await deleteDraftChildren(tx, id);
    } else if (code !== "FGD") {
      // Nonpelatihan FGD → nonpelatihan lain (DRAF): bersihkan form NARASUMBER sebelum ubah kategori (trigger DB).
      const ns = await tx.attendanceForm.findUnique({ where: { activityId_formType: { activityId: id, formType: "NARASUMBER" } }, select: { id: true } });
      if (ns) {
        const nsRoster = await tx.rosterEntry.count({ where: { formId: ns.id } });
        if (nsRoster > 0 && !confirmReset) {
          throw new AppError("VALIDATION_FAILED", {
            message: `Mengganti kategori keluar dari FGD akan menghapus ${nsRoster} entri daftar narasumber pada draf ini. Konfirmasi untuk melanjutkan.`,
            fields: { category: "CONFIRM_RESET" },
          });
        }
        await tx.sessionFormPolicy.deleteMany({ where: { formId: ns.id } });
        await tx.rosterEntry.deleteMany({ where: { formId: ns.id } });
        await tx.attendanceForm.delete({ where: { id: ns.id } });
        reset = nsRoster > 0;
      }
    }
    const r = await tx.activity.update({
      where: { id },
      data: { categoryId: c.id, kind: c.kind, ...(code !== "LAINNYA" ? { activityForm: null } : {}), ...(kindChanged ? { attendanceMode: null, allowOther: false } : {}), version: { increment: 1 } },
      select: { version: true },
    });
    if (kindChanged) {
      await createForms(tx, id, c.kind, code);
    } else if (code === "FGD") {
      // Nonpelatihan lain → FGD (DRAF): bentuk daftar hadir NARASUMBER aktif default bila belum ada.
      const existingNs = await tx.attendanceForm.findUnique({ where: { activityId_formType: { activityId: id, formType: "NARASUMBER" } }, select: { id: true } });
      if (!existingNs) {
        await tx.attendanceForm.create({ data: { activityId: id, formType: "NARASUMBER", token: generateFormToken() } });
      }
    }
    await audit(tx, actor, { action: "activity.draft.category", activityId: id, entityType: "activity", entityId: id, changes: { category: code, kindChanged, reset } });
    return { version: r.version, reset };
  }, TX_OPTS);
}

async function deleteDraftChildren(tx: Tx, id: string) {
  const batches = await tx.importBatch.findMany({ where: { activityId: id }, select: { id: true } });
  if (batches.length) {
    await tx.importRow.deleteMany({ where: { batchId: { in: batches.map((b) => b.id) } } });
    await tx.importBatch.deleteMany({ where: { id: { in: batches.map((b) => b.id) } } });
  }
  await tx.sessionTeacher.deleteMany({ where: { activityId: id } });
  await tx.sessionFormPolicy.deleteMany({ where: { activityId: id } });
  await tx.rosterEntry.deleteMany({ where: { activityId: id } });
  await tx.session.deleteMany({ where: { activityId: id } });
  // M6.1: konfigurasi kit draf (belum menjadi bukti; FK RESTRICT menolak bila sudah dirujuk catatan).
  await tx.kitVersionItem.deleteMany({ where: { version: { activityId: id } } });
  await tx.kitVersion.deleteMany({ where: { activityId: id } });
  await tx.kitItem.deleteMany({ where: { activityId: id } });
  await tx.attendanceForm.deleteMany({ where: { activityId: id } });
}

/** Opsi nonpelatihan: frekuensi (draf saja) & toggle Lainnya (draf/publikasi, diaudit). */
export async function setOptions(id: string, version: number, opts: { attendanceMode?: "SEKALI" | "HARIAN"; allowOther?: boolean }, actor: Actor): Promise<{ version: number }> {
  return db().$transaction(async (tx) => {
    const a = await lockActivity(tx, id, version);
    if (a.kind !== "NONPELATIHAN") throw new AppError("VALIDATION_FAILED", { message: "Opsi ini hanya untuk kegiatan nonpelatihan." });
    const data: Prisma.ActivityUpdateInput = {};
    if (opts.attendanceMode !== undefined) {
      if (a.status !== "DRAF") throw new AppError("VALIDATION_FAILED", { message: "Frekuensi daftar hadir terkunci setelah dipublikasikan." });
      data.attendanceMode = opts.attendanceMode;
    }
    if (opts.allowOther !== undefined) data.allowOther = opts.allowOther;
    const r = await tx.activity.update({ where: { id }, data: { ...data, version: { increment: 1 } }, select: { version: true } });
    await audit(tx, actor, { action: "activity.options", activityId: id, entityType: "activity", entityId: id, changes: { ...opts, after_publish: a.status === "DIPUBLIKASIKAN" } });
    return { version: r.version };
  }, TX_OPTS);
}

/**
 * M9.4.1 — Aktifkan / nonaktifkan Daftar Hadir Narasumber pada kegiatan kategori FGD.
 * - Aktif default untuk FGD baru; dapat dinonaktifkan bila belum memiliki catatan kehadiran.
 * - Token QR dipertahankan saat dinonaktifkan & diaktifkan kembali (tidak pernah didaur ulang).
 * - FGD lama tanpa form NARASUMBER dapat mengaktifkannya secara eksplisit tanpa memengaruhi FGD lama lain.
 */
export async function setNarasumberEnabled(id: string, version: number, enabled: boolean, actor: Actor): Promise<{ version: number; enabled: boolean; formId: string | null }> {
  return db().$transaction(async (tx) => {
    const a = await lockActivity(tx, id, version);
    if (a.status !== "DRAF" && a.status !== "DIPUBLIKASIKAN") {
      throw new AppError("VALIDATION_FAILED", { message: "Kegiatan final tidak dapat diubah." });
    }
    const cat = await tx.activity.findUniqueOrThrow({ where: { id }, select: { kind: true, category: { select: { code: true } } } });
    const disp = displayCategory(cat.category.code, null);
    if (cat.kind !== "NONPELATIHAN" || disp.code !== "FGD") {
      throw new AppError("VALIDATION_FAILED", { message: "Daftar hadir Narasumber hanya tersedia untuk kegiatan kategori FGD." });
    }
    const existing = await tx.attendanceForm.findUnique({ where: { activityId_formType: { activityId: id, formType: "NARASUMBER" } }, select: { id: true, enabled: true } });
    let formId: string | null = existing?.id ?? null;
    if (enabled) {
      if (existing) {
        if (!existing.enabled) {
          await tx.attendanceForm.update({ where: { id: existing.id }, data: { enabled: true, version: { increment: 1 } } });
        }
      } else {
        const created = await tx.attendanceForm.create({ data: { activityId: id, formType: "NARASUMBER", token: generateFormToken() }, select: { id: true } });
        formId = created.id;
      }
    } else if (existing && existing.enabled) {
      const recCount = await tx.attendanceRecord.count({ where: { formId: existing.id } });
      if (recCount > 0) {
        throw new AppError("IN_USE", { message: "Daftar hadir Narasumber sudah memiliki catatan kehadiran sehingga tidak dapat dinonaktifkan. Riwayat tetap tersimpan." });
      }
      await tx.attendanceForm.update({ where: { id: existing.id }, data: { enabled: false, version: { increment: 1 } } });
    }
    const r = await tx.activity.update({ where: { id }, data: { version: { increment: 1 } }, select: { version: true } });
    await audit(tx, actor, {
      action: "activity.narasumber.toggle",
      activityId: id,
      entityType: "attendance_form",
      entityId: formId ?? id,
      changes: { enabled, after_publish: a.status === "DIPUBLIKASIKAN" },
    });
    return { version: r.version, enabled, formId };
  }, TX_OPTS);
}

/** Toleransi default per daftar hadir (menit, 0–120; default 0 — DEC-111). */
export async function setFormTolerance(id: string, version: number, formId: string, before: number, after: number, actor: Actor): Promise<{ version: number }> {
  for (const [k, v] of [["before", before], ["after", after]] as const) {
    if (!Number.isInteger(v) || v < 0 || v > TOLERANCE_MAX_MINUTES) throw new AppError("VALIDATION_FAILED", { message: `Toleransi harus bilangan bulat 0–${TOLERANCE_MAX_MINUTES} menit.`, fields: { [k]: "Tidak valid." } });
  }
  return db().$transaction(async (tx) => {
    const a = await lockActivity(tx, id, version);
    const form = await tx.attendanceForm.findFirst({ where: { id: formId, activityId: id }, select: { id: true, formType: true, openBeforeMin: true, closeAfterMin: true } });
    if (!form) throw new AppError("NOT_FOUND", { message: "Daftar hadir tidak ditemukan pada kegiatan ini." });
    await tx.attendanceForm.update({ where: { id: formId }, data: { openBeforeMin: before, closeAfterMin: after, version: { increment: 1 } } });
    if (a.status === "DIPUBLIKASIKAN" && (form.openBeforeMin !== before || form.closeAfterMin !== after)) {
      // M6: toleransi bawaan daftar hadir mengubah jendela efektif semua sesi aktifnya → riwayat per sesi.
      const [sessions, now] = await Promise.all([tx.session.findMany({ where: { activityId: id, status: "ACTIVE", ...(isAuxForm(form.formType) ? { auxFormId: form.id } : LEARNING) }, select: { id: true, status: true, startsAt: true, endsAt: true, policies: { where: { formId } } } }), dbNow(tx)]);
      for (const ses of sessions) {
        const pol = ses.policies[0] ?? null;
        await recordGateEvent(tx, { activity: a, before: { session: ses, form, policy: pol }, after: { session: ses, form: { ...form, openBeforeMin: before, closeAfterMin: after }, policy: pol }, source: "MANUAL", action: "tolerance", reason: null, actor, now });
      }
    }
    const v = await bumpActivity(tx, id);
    await audit(tx, actor, { action: "activity.form.tolerance", activityId: id, entityType: "attendance_form", entityId: formId, changes: { formType: form.formType, before: [form.openBeforeMin, form.closeAfterMin], after: [before, after], after_publish: a.status === "DIPUBLIKASIKAN" } });
    return { version: v };
  }, TX_OPTS);
}

// ── Hapus draf ──────────────────────────────────────────────────────────────

/** Hapus permanen hanya DRAF (OD-02 → DEC-109). Anak draf dihapus eksplisit; audit tetap tersimpan. */
export async function deleteDraft(id: string, version: number, actor: Actor): Promise<void> {
  await db().$transaction(async (tx) => {
    const a = await lockActivity(tx, id, version);
    if (a.status !== "DRAF") throw new AppError("IN_USE", { message: "Hanya kegiatan berstatus draf yang dapat dihapus permanen." });
    // Kontrak M4: draf tidak pernah menerima absensi (status TIDAK_AKTIF); pemeriksaan defensif bila ada catatan.
    if ((await tx.attendanceRecord.count({ where: { activityId: id } })) > 0) throw new AppError("IN_USE", { message: "Kegiatan memiliki catatan kehadiran sehingga tidak dapat dihapus." });
    const row = await tx.activity.findUnique({ where: { id }, select: { name: true, kind: true } });
    const [roster, sessions] = await Promise.all([tx.rosterEntry.count({ where: { activityId: id } }), tx.session.count({ where: { activityId: id } })]);
    await deleteDraftChildren(tx, id);
    await tx.activity.delete({ where: { id } });
    await audit(tx, actor, { action: "activity.draft.delete", activityId: id, entityType: "activity", entityId: id, changes: { name: row?.name ?? "", kind: row?.kind ?? null, roster, sessions } });
  }, TX_OPTS);
}

// ── Hapus kegiatan (M5 §10 — interpretasi aman, bukan izin menghapus bukti kehadiran) ──

export type DeleteMode = "PERMANENT" | "LOGICAL" | "PROTECTED";
/** M8: penghalang hapus yang dapat ditindaklanjuti admin (dialog menampilkan tautan tindakan). */
export type DeleteBlocker = {
  code: "ACTIVE_RECORDS" | "FINAL" | "FINALIZING";
  message: string;
  action: "monitoring" | "reopen" | "finalization";
  detail?: Array<{ formType: string; label: string; active: number; sessions: number }>;
};
export type DeletePreview = {
  id: string;
  name: string;
  status: "DRAF" | "DIPUBLIKASIKAN" | "FINAL";
  startDate: string | null;
  endDate: string | null;
  version: number;
  mode: DeleteMode;
  /** Total catatan (aktif + dibatalkan) — informasi; hanya catatan AKTIF yang menghalangi. */
  records: number;
  activeRecords: number;
  signatures: number;
  forms: number;
  /** Versi arsip final yang tetap tersimpan setelah hapus logis. */
  archiveVersions: number;
  openGrants: number;
  reasons: string[];
  blockers: DeleteBlocker[];
  /** M8: tidak ada lagi konfirmasi ketik (satu konfirmasi eksplisit + alasan). */
  confirmationText: null;
};

const DELETE_FORM_LABEL: Record<string, string> = { PESERTA: "Peserta", PENGAJAR: "Pengajar", UMUM: "Daftar hadir", SEMINAR_KIT: "Penerimaan Seminar Kit", CHECKIN: "Check-in" };

/**
 * M8 (Master Prompt M8 §4.2) — aturan hapus SERAGAM untuk semua kegiatan (mode uji coba dipensiunkan):
 * boleh dihapus bila TIDAK ada catatan kehadiran AKTIF pada jenis daftar hadir mana pun, bukan FINAL, dan tidak ada
 * job finalisasi aktif. Riwayat yang dibatalkan (VOIDED), arsip final versi lama, dan penanda/pembersihan lama BUKAN
 * penghalang. Trigger `activity_trial_guard` (M8) menegakkan aturan yang sama di DB.
 */
async function deleteFacts(client: Tx | ReturnType<typeof db>, id: string) {
  const a = await client.activity.findFirst({ where: { id, ...LIVE }, select: { id: true, name: true, status: true, startDate: true, endDate: true, version: true, publishedAt: true, _count: { select: { forms: true } } } });
  if (!a) throw new AppError("NOT_FOUND", { message: "Kegiatan tidak ditemukan atau sudah dihapus." });
  const [records, signatures, activeByForm, forms, jobs, archiveVersions, openGrants] = await Promise.all([
    client.attendanceRecord.count({ where: { activityId: id } }),
    client.attendanceSignature.count({ where: { record: { activityId: id } } }),
    client.attendanceRecord.groupBy({ by: ["formId", "sessionId"], where: { activityId: id, status: "ACTIVE" }, _count: { _all: true } }),
    client.attendanceForm.findMany({ where: { activityId: id }, select: { id: true, formType: true } }),
    client.finalizationJob.count({ where: { activityId: id, status: { in: ["QUEUED", "RUNNING", "VERIFYING"] } } }),
    client.documentArchiveVersion.count({ where: { activityId: id } }),
    client.correctionGrant.count({ where: { activityId: id, revokedAt: null, usedAt: null } }),
  ]);
  const activeRecords = activeByForm.reduce((n, g) => n + g._count._all, 0);
  const blockers: DeleteBlocker[] = [];
  if (a.status === "FINAL") blockers.push({ code: "FINAL", message: "Kegiatan sudah final. Buka kembali kegiatan, batalkan tanda tangan yang tidak berlaku, lalu hapus. Arsip final tetap tersimpan.", action: "reopen" });
  if (jobs > 0) blockers.push({ code: "FINALIZING", message: "Kegiatan sedang difinalisasi. Tunggu hingga selesai atau batalkan prosesnya terlebih dahulu.", action: "finalization" });
  // FINAL: satu arahan saja (Buka Kembali) — pembatalan tanda tangan baru dapat dilakukan setelah dibuka kembali.
  if (activeRecords > 0 && a.status !== "FINAL") {
    const byType = new Map<string, { active: number; sessions: Set<string> }>();
    for (const g of activeByForm) {
      const t = forms.find((f) => f.id === g.formId)?.formType ?? "UMUM";
      const e = byType.get(t) ?? { active: 0, sessions: new Set<string>() };
      e.active += g._count._all;
      e.sessions.add(g.sessionId);
      byType.set(t, e);
    }
    const order = ["PESERTA", "PENGAJAR", "UMUM", "SEMINAR_KIT", "CHECKIN"];
    const detail = [...byType.entries()].sort((x, y) => order.indexOf(x[0]) - order.indexOf(y[0])).map(([formType, e]) => ({ formType, label: DELETE_FORM_LABEL[formType] ?? formType, active: e.active, sessions: e.sessions.size }));
    blockers.push({ code: "ACTIVE_RECORDS", message: `Masih ada ${activeRecords.toLocaleString("id-ID")} tanda tangan aktif. Hapus tanda tangan tersebut melalui Monitoring, lalu hapus kegiatan.`, action: "monitoring", detail });
  }
  let mode: DeleteMode;
  if (blockers.length) mode = "PROTECTED";
  else if (a.status === "DRAF" && !a.publishedAt && records === 0) mode = "PERMANENT";
  else mode = "LOGICAL";
  return { a, records, activeRecords, signatures, archiveVersions, openGrants, mode, blockers, reasons: blockers.map((b) => b.message) };
}

/** Pratinjau (informasi saja; commit menghitung ulang di dalam transaksi berkunci). */
export async function deletePreview(id: string): Promise<DeletePreview> {
  const f = await deleteFacts(db(), id);
  return {
    id: f.a.id,
    name: f.a.name,
    status: f.a.status,
    startDate: dateOnly(f.a.startDate),
    endDate: dateOnly(f.a.endDate),
    version: f.a.version,
    mode: f.mode,
    records: f.records,
    activeRecords: f.activeRecords,
    signatures: f.signatures,
    forms: f.a._count.forms,
    archiveVersions: f.archiveVersions,
    openGrants: f.openGrants,
    reasons: f.reasons,
    blockers: f.blockers,
    confirmationText: null,
  };
}

/**
 * Hapus kegiatan (M8, satu tindakan):
 * - DRAF belum pernah dipublikasikan & tanpa catatan → hapus PERMANEN konfigurasi draf (anak dihapus eksplisit).
 * - Selain itu, bila tidak ada catatan AKTIF, bukan FINAL, dan tanpa job aktif → hapus LOGIS (tombstone permanen):
 *   akses isi ulang yang masih terbuka DICABUT dalam transaksi yang sama; QR/tautan publik, unduhan PDF dinamis,
 *   Monitoring & daftar menyaring tombstone. Catatan (termasuk VOIDED), TTD, snapshot, audit, dan arsip final
 *   versi lama TETAP tersimpan (tidak ada hapus fisik bukti).
 * Kunci `FOR UPDATE` (lockActivity) menserialkan hapus dengan submit publik (`FOR SHARE`), hapus TTD, gate, grant,
 * dan permintaan finalisasi; seluruh syarat dihitung ulang di bawah kunci. `confirmText` lama diabaikan.
 */
export async function deleteActivity(id: string, version: number, reason: string, _confirmText: string | null, actor: Actor): Promise<{ mode: "PERMANENT" | "LOGICAL" }> {
  const why = requireReason(reason, "Alasan penghapusan");
  return db().$transaction(async (tx) => {
    const locked = await lockActivity(tx, id, version, { allowFinal: true });
    const f = await deleteFacts(tx, id);
    if (f.mode === "PROTECTED") throw new AppError("IN_USE", { message: `${f.reasons.join(" ")}`, fields: { delete: f.blockers.map((b) => b.code).join(",") } });
    if (f.mode === "PERMANENT") {
      const [roster, sessions] = await Promise.all([tx.rosterEntry.count({ where: { activityId: id } }), tx.session.count({ where: { activityId: id } })]);
      await deleteDraftChildren(tx, id);
      await tx.activity.delete({ where: { id } });
      await audit(tx, actor, { action: "activity.delete_permanent", activityId: id, entityType: "activity", entityId: id, reason: why, changes: { status: locked.status, roster, sessions } });
      return { mode: "PERMANENT" as const };
    }
    const now = await dbNow(tx);
    const revoked = await tx.correctionGrant.updateMany({
      where: { activityId: id, revokedAt: null, usedAt: null },
      data: { revokedAt: now, revokedReason: "Kegiatan dihapus", revokedBySession: actor.sessionId },
    });
    await tx.activity.update({ where: { id }, data: { deletedAt: now, deletedReason: why, deletedBySession: actor.sessionId, version: { increment: 1 } } });
    await audit(tx, actor, {
      action: "activity.delete_logical",
      activityId: id,
      entityType: "activity",
      entityId: id,
      reason: why,
      changes: { status: locked.status, forms: f.a._count.forms, qr: "dinonaktifkan", records: f.records, activeRecords: 0, archiveVersions: f.archiveVersions, grantsRevoked: revoked.count },
    });
    return { mode: "LOGICAL" as const };
  }, TX_OPTS);
}

// ── Publikasi ───────────────────────────────────────────────────────────────

export async function publishSnapshot(client: Tx | ReturnType<typeof db>, id: string) {
  const a0 = await client.activity.findFirst({ where: { id, ...LIVE }, include: { organizer: { select: { id: true, isActive: true } }, forms: { select: { formType: true, enabled: true, openBeforeMin: true, closeAfterMin: true } } } });
  if (!a0) throw new AppError("NOT_FOUND", { message: "Kegiatan tidak ditemukan." });
  // M6.1 & M9.4.1: kesiapan publikasi hanya menilai daftar hadir UTAMA yang aktif (`enabled: true`).
  const a = { ...a0, forms: a0.forms.filter((f) => !isAuxForm(f.formType) && f.enabled) };
  const sessions = await client.session.findMany({
    where: { activityId: id, status: "ACTIVE", ...LEARNING },
    select: { id: true, localDate: true, endLocalDate: true, startTime: true, endTime: true, startsAt: true, endsAt: true, title: true, titleKey: true, _count: { select: { teachers: { where: { status: "ACTIVE" } } } }, policies: { select: { openBeforeMin: true, closeAfterMin: true } } },
  });
  const participants = await client.rosterEntry.count({ where: { activityId: id, status: "ACTIVE", formType: a.kind === "PELATIHAN" ? "PESERTA" : "UMUM" } });
  const speakers = a.forms.some((f) => f.formType === "NARASUMBER")
    ? await client.rosterEntry.count({ where: { activityId: id, status: "ACTIVE", formType: "NARASUMBER" } })
    : 0;
  const tolB = Math.max(0, ...a.forms.map((f) => f.openBeforeMin), ...sessions.flatMap((s) => s.policies.map((p) => p.openBeforeMin ?? 0)));
  const tolA = Math.max(0, ...a.forms.map((f) => f.closeAfterMin), ...sessions.flatMap((s) => s.policies.map((p) => p.closeAfterMin ?? 0)));
  const cat = await client.activityCategory.findUniqueOrThrow({ where: { id: a.categoryId }, select: { code: true } });
  const disp = displayCategory(cat.code, a.activityForm);
  return evaluatePublish({
    kind: a.kind,
    categoryCode: disp.code,
    name: a.name,
    activityFormRequired: disp.code === "LAINNYA" && !disp.form,
    organizer: a.organizer ? { id: a.organizer.id, active: a.organizer.isActive } : null,
    startDate: dateOnly(a.startDate),
    endDate: dateOnly(a.endDate),
    attendanceMode: a.attendanceMode,
    allowOther: a.allowOther,
    datesReviewed: a.datesReviewed,
    forms: a.forms.map((f) => f.formType as MainFormType),
    sessions: sessions.map((s) => ({ id: s.id, localDate: dateOnly(s.localDate)!, endLocalDate: dateOnly(s.endLocalDate)!, startTime: s.startTime, endTime: s.endTime, startsAt: s.startsAt, endsAt: s.endsAt, title: s.title, titleKey: s.titleKey })),
    participants,
    speakers,
    sessionsWithoutTeacher: a.kind === "PELATIHAN" ? sessions.filter((s) => s._count.teachers === 0).map((s) => s.id) : [],
    maxTolerance: { before: tolB, after: tolA },
    auxKitOverLimit: await auxKitOverLimit(client, id),
  });
}

export async function publishCheck(id: string): Promise<PublishEvaluation> {
  return publishSnapshot(db(), id);
}

export async function publish(id: string, version: number, ackKey: string | null, actor: Actor): Promise<{ status: "PUBLISHED" | "ALREADY"; version: number }> {
  return db().$transaction(async (tx) => {
    const a = await lockActivity(tx, id);
    // Idempoten: klik ganda/permintaan ulang setelah berhasil tidak mengubah apa pun.
    if (a.status === "DIPUBLIKASIKAN") return { status: "ALREADY" as const, version: a.version };
    if (a.version !== version) throw new AppError("VERSION_CONFLICT", { message: "Kegiatan telah diubah. Tinjau ulang ringkasan sebelum mempublikasikan." });
    const ev = await publishSnapshot(tx, id);
    if (ev.errors.length) throw new AppError("VALIDATION_FAILED", { message: "Kegiatan belum dapat dipublikasikan. Perbaiki hal yang ditandai.", fields: { publish: "BLOCKED" } });
    if (ev.warnings.length && ackKey !== ev.ackKey) throw new AppError("VALIDATION_FAILED", { message: "Peringatan berubah atau belum diakui. Tinjau peringatan lalu centang konfirmasi.", fields: { publish: "ACK_REQUIRED" } });
    const org = await tx.activity.findUnique({ where: { id }, select: { organizer: { select: { name: true } } } });
    const now = await dbNow(tx);
    const r = await tx.activity.update({ where: { id }, data: { status: "DIPUBLIKASIKAN", publishedAt: now, organizerName: org?.organizer?.name ?? null, version: { increment: 1 } }, select: { version: true } });
    await audit(tx, actor, { action: "activity.publish", activityId: id, entityType: "activity", entityId: id, changes: { warnings: ev.warnings.map((w) => w.code) } });
    return { status: "PUBLISHED" as const, version: r.version };
  }, TX_OPTS);
}

// ── Daftar & dashboard ──────────────────────────────────────────────────────

export type ActivityListQuery = {
  q?: string | null;
  /** Kode baku atau kode lama (dipetakan); tak dikenal = diabaikan. */
  category?: string | null;
  status?: "DRAF" | "DIPUBLIKASIKAN" | "FINAL" | "TERJADWAL" | "BERLANGSUNG" | "SELESAI" | null;
  organizerId?: string | null;
  from?: string | null;
  to?: string | null;
  page?: number;
  pageSize?: number;
};

export type ActivityListItem = {
  id: string;
  name: string;
  kind: ActivityKind;
  category: string;
  organizerName: string | null;
  startDate: string | null;
  endDate: string | null;
  status: "DRAF" | "DIPUBLIKASIKAN" | "FINAL";
  timeLabel: TimeLabel | null;
  participants: number;
  teachers: number;
  sessions: number;
  updatedAt: string;
  version: number;
  /** M7: label UJI COBA (null = operasional). */
  trial: "UJI_COBA" | "UJI_COBA_LAMA" | null;
  cleared: boolean;
};

export const ACTIVITY_PAGE_SIZE = 20;

export async function listActivities(query: ActivityListQuery) {
  const now = await dbNow();
  const today = toDbDate(wibDate(now));
  const where: Prisma.ActivityWhereInput = {};
  const and: Prisma.ActivityWhereInput[] = [{ ...LIVE }];
  const q = (query.q ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
  if (q) and.push({ OR: [{ name: { contains: q, mode: "insensitive" } }, { organizerName: { contains: q, mode: "insensitive" } }, { activityForm: { contains: q, mode: "insensitive" } }] });
  const catCodes = categoryFilterCodes(query.category);
  if (catCodes) and.push({ category: { code: { in: catCodes } } });
  if (query.organizerId) and.push({ organizerId: query.organizerId });
  switch (query.status) {
    case "DRAF":
    case "DIPUBLIKASIKAN":
    case "FINAL":
      and.push({ status: query.status });
      break;
    case "TERJADWAL":
      and.push({ status: { not: "DRAF" }, startDate: { gt: today } });
      break;
    case "BERLANGSUNG":
      and.push({ status: { not: "DRAF" }, startDate: { lte: today }, endDate: { gte: today } });
      break;
    case "SELESAI":
      and.push({ status: { not: "DRAF" }, endDate: { lt: today } });
      break;
  }
  if (query.from && isValidDate(query.from)) and.push({ endDate: { gte: toDbDate(query.from) } });
  if (query.to && isValidDate(query.to)) and.push({ startDate: { lte: toDbDate(query.to) } });
  if (and.length) where.AND = and;
  const pageSize = query.pageSize && query.pageSize <= 100 ? query.pageSize : ACTIVITY_PAGE_SIZE;
  const total = await db().activity.count({ where });
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(1, Math.floor(query.page ?? 1)), pageCount);
  const rows = await db().activity.findMany({
    where,
    orderBy: [{ startDate: { sort: "desc", nulls: "first" } }, { createdAt: "desc" }, { id: "asc" }],
    skip: (page - 1) * pageSize,
    take: pageSize,
    include: { category: { select: { code: true } }, _count: { select: { sessions: { where: { status: "ACTIVE" } } } } },
  });
  const ids = rows.map((r) => r.id);
  const roster = ids.length ? await db().rosterEntry.groupBy({ by: ["activityId", "formType"], where: { activityId: { in: ids }, status: "ACTIVE", origin: { not: "LAINNYA" } }, _count: { _all: true } }) : [];
  const cnt = (id: string, t: FormType) => roster.find((r) => r.activityId === id && r.formType === t)?._count._all ?? 0;
  const todayIso = wibDate(now);
  const items: ActivityListItem[] = rows.map((r) => ({
    id: r.id,
    name: r.name,
    kind: r.kind,
    category: categoryLabel(r.category.code, r.activityForm),
    organizerName: r.organizerName,
    startDate: dateOnly(r.startDate),
    endDate: dateOnly(r.endDate),
    status: r.status,
    timeLabel: r.status === "DRAF" ? null : timeLabel({ start: dateOnly(r.startDate), end: dateOnly(r.endDate) }, todayIso),
    participants: r.kind === "PELATIHAN" ? cnt(r.id, "PESERTA") : cnt(r.id, "UMUM"),
    teachers: cnt(r.id, "PENGAJAR"),
    sessions: r._count.sessions,
    updatedAt: r.updatedAt.toISOString(),
    version: r.version,
    trial: r.trialMarkedAt ? (r.trialSource === "PO_AUTHORIZATION" ? "UJI_COBA_LAMA" : "UJI_COBA") : null,
    cleared: !!r.documentsClearedAt,
  }));
  return { items, total, page, pageSize, pageCount };
}

export async function activitySummary() {
  const now = await dbNow();
  const today = toDbDate(wibDate(now));
  // M7: KPI resmi TIDAK menghitung kegiatan uji coba (dihitung terpisah).
  const OPS = { ...LIVE, trialMarkedAt: null };
  const [total, drafts, scheduled, ongoing, done, trials] = await Promise.all([
    db().activity.count({ where: OPS }),
    db().activity.count({ where: { ...OPS, status: "DRAF" } }),
    db().activity.count({ where: { ...OPS, status: { not: "DRAF" }, startDate: { gt: today } } }),
    db().activity.count({ where: { ...OPS, status: { not: "DRAF" }, startDate: { lte: today }, endDate: { gte: today } } }),
    db().activity.count({ where: { ...OPS, status: { not: "DRAF" }, endDate: { lt: today } } }),
    db().activity.count({ where: { ...LIVE, trialMarkedAt: { not: null } } }),
  ]);
  const recent = await listActivities({ page: 1, pageSize: 5 });
  return { total, drafts, scheduled, ongoing, done, trials, recent: recent.items };
}

export async function organizerOptions() {
  return db().organizerUnit.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { id: true, name: true } });
}

export function categoryOptions() {
  return CATEGORIES.map((c) => ({ code: c.code, name: c.name, kind: c.kind }));
}

// ── Duplikasi ───────────────────────────────────────────────────────────────

export type DuplicateException = { type: "PERSON_INACTIVE" | "PERSON_MISSING" | "ORGANIZER_INACTIVE" | "TEACHER_NOT_COPIED"; formType?: FormType; name?: string; nip?: string | null; detail?: string };

/**
 * Duplikasi (DEC-062): salin konfigurasi, roster (snapshot master TERKINI untuk orang aktif; manual disalin),
 * jadwal + penugasan (di-remap) ke DRAF baru dengan ID/token baru. Tidak menyalin kehadiran/TTD/arsip/log/override.
 * Tanggal wajib ditinjau sebelum publikasi (`dates_reviewed = false`).
 */
export async function duplicateActivity(sourceId: string, opts: { createKey: string; name: string; shiftDays: number | null }, actor: Actor): Promise<{ id: string; exceptions: DuplicateException[]; created: boolean }> {
  const existing = await db().activity.findUnique({ where: { createKey: opts.createKey }, select: { id: true } });
  if (existing) return { id: existing.id, exceptions: [], created: false };
  const name = opts.name.replace(/\s+/g, " ").trim();
  if (!name) throw new AppError("VALIDATION_FAILED", { message: "Nama kegiatan wajib diisi.", fields: { name: "Nama kegiatan wajib diisi." } });
  if (name.length > NAME_MAX) throw new AppError("VALIDATION_FAILED", { message: `Nama kegiatan maksimal ${NAME_MAX} karakter.`, fields: { name: "Terlalu panjang." } });
  const shift = opts.shiftDays ?? 0;
  if (!Number.isInteger(shift) || Math.abs(shift) > 3660) throw new AppError("VALIDATION_FAILED", { message: "Pergeseran tanggal tidak valid.", fields: { shiftDays: "Tidak valid." } });
  return db().$transaction(async (tx) => {
    // Kunci baca (FOR SHARE): sumber tidak diubah; kegiatan FINAL pun boleh diduplikasi.
    await tx.$queryRaw`SELECT 1 FROM "activity" WHERE "id" = ${sourceId}::uuid FOR SHARE`;
    // Kegiatan yang dihapus logis tidak dapat diduplikasi (M5).
    const src = await tx.activity.findFirst({ where: { id: sourceId, ...LIVE }, include: { organizer: { select: { id: true, name: true, isActive: true } }, forms: true } });
    if (!src) throw new AppError("NOT_FOUND", { message: "Kegiatan tidak ditemukan." });
    const exceptions: DuplicateException[] = [];
    const organizerOk = src.organizer?.isActive ?? false;
    if (src.organizer && !organizerOk) exceptions.push({ type: "ORGANIZER_INACTIVE", name: src.organizer.name });
    const sd = dateOnly(src.startDate);
    const ed = dateOnly(src.endDate);
    // M8: duplikasi selalu memakai kategori AKTIF (kategori lama → kategori baku) dan bentuk kegiatan yang tampil.
    const srcCat = await tx.activityCategory.findUniqueOrThrow({ where: { id: src.categoryId }, select: { code: true } });
    const disp = displayCategory(srcCat.code, src.activityForm);
    const dupCat = await categoryId(tx, disp.code);
    const created = await tx.activity.create({
      data: {
        createKey: opts.createKey,
        categoryId: dupCat.id,
        activityForm: disp.form,
        kind: src.kind,
        name,
        organizerId: organizerOk ? src.organizerId : null,
        organizerName: organizerOk ? src.organizer!.name : null,
        startDate: sd ? toDbDate(addDays(sd, shift)) : null,
        endDate: ed ? toDbDate(addDays(ed, shift)) : null,
        location: src.location,
        attendanceMode: src.attendanceMode,
        allowOther: src.allowOther,
        datesReviewed: false,
        duplicatedFromId: src.id,
        wizardStep: 1,
      },
      select: { id: true },
    });
    const newId = created.id;
    const formMap = new Map<string, { id: string; type: FormType }>();
    for (const f of src.forms) {
      // M6.1: form pendukung ikut (status aktif, lokasi) dengan token BARU; tidak ada catatan/riwayat/bukti yang disalin.
      const nf = await tx.attendanceForm.create({ data: { activityId: newId, formType: f.formType, token: generateFormToken(), openBeforeMin: f.openBeforeMin, closeAfterMin: f.closeAfterMin, enabled: f.enabled, location: f.location }, select: { id: true } });
      formMap.set(f.id, { id: nf.id, type: f.formType });
    }
    // M6.1: konfigurasi kit terbaru → versi 1 kegiatan baru dengan ID barang baru (independen).
    await copyKitConfig(tx, sourceId, newId, formMap, actor);
    // Jadwal (sesi aktif saja) — ID baru, tanggal digeser bila diminta.
    const sessions = await tx.session.findMany({ where: { activityId: sourceId, status: "ACTIVE" }, orderBy: [{ startsAt: "asc" }, { id: "asc" }] });
    const sessionMap = new Map<string, string>();
    for (const s of sessions) {
      const ld = addDays(dateOnly(s.localDate)!, shift);
      const eld = addDays(dateOnly(s.endLocalDate)!, shift);
      const ns = await tx.session.create({
        data: { activityId: newId, localDate: toDbDate(ld), endLocalDate: toDbDate(eld), startTime: s.startTime, endTime: s.endTime, startsAt: wibInstant(ld, s.startTime), endsAt: wibInstant(eld, s.endTime), title: s.title, titleKey: s.titleKey, auxFormId: s.auxFormId ? (formMap.get(s.auxFormId)?.id ?? null) : null },
        select: { id: true },
      });
      sessionMap.set(s.id, ns.id);
    }
    // Roster: master aktif → snapshot terkini; nonaktif/hilang → pengecualian; manual → salinan snapshot.
    // Identitas Lainnya (diisi sendiri oleh pengisi pada kegiatan sumber) tidak ikut diduplikasi.
    const entries = await tx.rosterEntry.findMany({ where: { activityId: sourceId, status: "ACTIVE", origin: { not: "LAINNYA" } }, orderBy: { id: "asc" } });
    // (Form pendukung tidak memiliki roster sendiri — memakai roster PESERTA bersama.)
    const personIds = entries.map((e) => e.personId).filter(Boolean) as string[];
    const persons = personIds.length ? await tx.person.findMany({ where: { id: { in: personIds } }, select: PERSON_SNAPSHOT_SELECT }) : [];
    const personById = new Map(persons.map((p) => [p.id, p]));
    const entryMap = new Map<string, string>();
    for (const e of entries) {
      const form = formMap.get(e.formId)!;
      let data: Prisma.RosterEntryUncheckedCreateInput | null = null;
      if (e.origin === "MASTER") {
        const p = personById.get(e.personId!);
        if (!p) exceptions.push({ type: "PERSON_MISSING", formType: e.formType, name: e.snapName, nip: maskNip(e.snapNip) });
        else if (p.status !== "ACTIVE") exceptions.push({ type: "PERSON_INACTIVE", formType: e.formType, name: e.snapName, nip: maskNip(e.snapNip) });
        else data = { activityId: newId, formId: form.id, formType: form.type, origin: "MASTER", personId: p.id, ...snapshotFromPerson(p as Parameters<typeof snapshotFromPerson>[0]) };
      } else {
        data = {
          activityId: newId, formId: form.id, formType: form.type, origin: "MANUAL", personKind: e.personKind, workUnitId: e.workUnitId,
          snapName: e.snapName, snapNip: e.snapNip, snapPositionTitle: e.snapPositionTitle, snapUnitName: e.snapUnitName, snapPositionLevel: e.snapPositionLevel,
          snapLevelSource: e.snapLevelSource, snapRankScheme: e.snapRankScheme, snapRankGrade: e.snapRankGrade, snapBirthDate: e.snapBirthDate,
          sortKey: e.sortKey, nameSortKey: e.nameSortKey, sortKeyVersion: e.sortKeyVersion,
        };
      }
      if (data) {
        try {
          const ne = await tx.rosterEntry.create({ data, select: { id: true } });
          entryMap.set(e.id, ne.id);
        } catch (err) {
          if (!isUniqueViolation(err)) throw err;
          exceptions.push({ type: "PERSON_INACTIVE", formType: e.formType, name: e.snapName, nip: maskNip(e.snapNip), detail: "NIP bentrok dengan entri lain" });
        }
      }
    }
    // Penugasan pengajar di-remap ke ID baru; pengajar yang tidak tersalin → peringatan.
    const assigns = await tx.sessionTeacher.findMany({ where: { activityId: sourceId, status: "ACTIVE" }, include: { rosterEntry: { select: { snapName: true } } }, orderBy: [{ sessionId: "asc" }, { position: "asc" }] });
    for (const t of assigns) {
      const ns = sessionMap.get(t.sessionId);
      const ne = entryMap.get(t.rosterEntryId);
      if (!ns) continue;
      if (!ne) {
        exceptions.push({ type: "TEACHER_NOT_COPIED", formType: "PENGAJAR", name: t.rosterEntry.snapName });
        continue;
      }
      await tx.sessionTeacher.create({ data: { activityId: newId, sessionId: ns, rosterEntryId: ne, position: t.position } });
    }
    await audit(tx, actor, { action: "activity.duplicate", activityId: newId, entityType: "activity", entityId: newId, changes: { sourceId, shiftDays: shift, sessions: sessionMap.size, roster: entryMap.size, exceptions: exceptions.length } });
    await audit(tx, actor, { action: "activity.duplicated_to", activityId: sourceId, entityType: "activity", entityId: sourceId, changes: { targetId: newId } });
    return { id: newId, exceptions, created: true };
  }, TX_OPTS);
}

export { TOLERANCE_MAX_MINUTES };
