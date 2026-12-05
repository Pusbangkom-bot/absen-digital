/**
 * M6.1 — administrasi pendukung pelatihan (DEC-153): Penerimaan Seminar Kit & Check-in Bungalow/Wisma.
 * - Form tetap (bukan form builder), opsional, independen; aktif di draf atau setelah publikasi (INSERT, token lama utuh).
 * - SATU jendela logis per form = baris `session` dengan `aux_form_id` (gate/override/riwayat M3–M6 dipakai ulang).
 * - Konfigurasi kit berversi (append-only); ID barang stabil, tidak diturunkan dari label.
 * - Semua mutasi di bawah `lockActivity` (FOR UPDATE) → terserialisasi dengan submit publik (FOR SHARE).
 */
import { db, type Prisma } from "@/shared/db";
import { AppError } from "@/shared/errors";
import { auxReadiness, kitExceedsLimits, labelKey, normalizeLabel, LOCATION_MAX, validateKitItems, validateWindow, type AuxReadiness, type KitDraftItem, type WindowInput } from "../domain/auxiliary";
import { AUX_FORM_TITLE, isAuxForm, type AuxFormType } from "../domain/categories";
import { evaluateGate, type GateMode, type GateState } from "../domain/gate";
import { dateOnly, toDbDate, wibInstant } from "../domain/time";
import { generateFormToken } from "../infrastructure/token";
import { recordGateEvent } from "./gate-history";
import { audit, bumpActivity, dbNow, lockActivity, requireReason, TX_OPTS, type Actor, type Tx } from "./common";

type Client = Tx | ReturnType<typeof db>;

export type AuxFormSummary = {
  id: string;
  type: AuxFormType;
  title: string;
  enabled: boolean;
  location: string | null;
  locationLocked: boolean;
  window: { sessionId: string; startDate: string; startTime: string; endDate: string; endTime: string; version: number } | null;
  kit: { versionNo: number; versionId: string; items: Array<{ id: string; label: string; position: number }> } | null;
  readiness: AuxReadiness;
  /** Status buka/tutup efektif saat ini (form tidak siap = tidak pernah terbuka). */
  gate: { state: GateState; mode: GateMode; manual: boolean } | null;
  activeRecords: number;
  /** Ada catatan (aktif ATAU dibatalkan) → form dilindungi dari nonaktif/hapus. */
  hasEvidence: boolean;
  version: number;
};

export async function currentKit(client: Client, formId: string) {
  const v = await client.kitVersion.findFirst({ where: { formId }, orderBy: { versionNo: "desc" }, include: { items: { orderBy: { position: "asc" } } } });
  return v ? { versionId: v.id, versionNo: v.versionNo, items: v.items.map((i) => ({ id: i.itemId, label: i.label, position: i.position })) } : null;
}

export async function auxSummaries(client: Client, activityId: string): Promise<AuxFormSummary[]> {
  const forms = await client.attendanceForm.findMany({
    where: { activityId, formType: { in: ["SEMINAR_KIT", "CHECKIN"] } },
    include: { activity: { select: { status: true } }, auxWindows: { select: { id: true, localDate: true, endLocalDate: true, startTime: true, endTime: true, version: true, status: true, startsAt: true, endsAt: true, policies: true } } },
    orderBy: { formType: "asc" },
  });
  const out: AuxFormSummary[] = [];
  const now = forms.length ? await dbNow(client) : new Date();
  for (const f of forms) {
    const type = f.formType as AuxFormType;
    const w = f.auxWindows[0] ?? null;
    const [kit, active, any] = await Promise.all([
      type === "SEMINAR_KIT" ? currentKit(client, f.id) : Promise.resolve(null),
      client.attendanceRecord.count({ where: { formId: f.id, status: "ACTIVE" } }),
      client.attendanceRecord.count({ where: { formId: f.id } }),
    ]);
    const kitOverLimit = !!kit && kitExceedsLimits(kit.items.map((i) => i.label));
    const readiness = auxReadiness({ type, enabled: f.enabled, hasWindow: !!w, location: f.location, kitItemCount: kit?.items.length ?? 0, kitOverLimit });
    let gate: AuxFormSummary["gate"] = null;
    if (w) {
      const policy = w.policies.find((p) => p.formId === f.id) ?? null;
      const g = evaluateGate({ activityStatus: f.activity.status, sessionStatus: w.status, startsAt: w.startsAt, endsAt: w.endsAt, formOpenBefore: f.openBeforeMin, formCloseAfter: f.closeAfterMin, policy }, now);
      gate = { state: !readiness.ready && g.state === "TERBUKA" ? "BELUM_DIBUKA" : g.state, mode: (policy?.mode as GateMode | undefined) ?? "IKUTI_JADWAL", manual: g.manual };
    }
    out.push({
      id: f.id,
      type,
      title: AUX_FORM_TITLE[type],
      enabled: f.enabled,
      location: f.location,
      locationLocked: type === "CHECKIN" && any > 0,
      window: w ? { sessionId: w.id, startDate: dateOnly(w.localDate)!, startTime: w.startTime, endDate: dateOnly(w.endLocalDate)!, endTime: w.endTime, version: w.version } : null,
      kit,
      readiness,
      gate,
      activeRecords: active,
      hasEvidence: any > 0,
      version: f.version,
    });
  }
  return out.sort((a, b) => (a.type === "SEMINAR_KIT" ? -1 : 1) - (b.type === "SEMINAR_KIT" ? -1 : 1));
}

/** Kesiapan form pendukung untuk gate publik/admin (form utama selalu siap). */
export async function auxFormReady(client: Client, formId: string, formType: string): Promise<boolean> {
  if (!isAuxForm(formType)) return true;
  const f = await client.attendanceForm.findUnique({ where: { id: formId }, select: { enabled: true, location: true, _count: { select: { auxWindows: true } } } });
  if (!f) return false;
  const kit = formType === "SEMINAR_KIT" ? await currentKit(client, formId) : null;
  const kitOverLimit = !!kit && kitExceedsLimits(kit.items.map((i) => i.label));
  return auxReadiness({ type: formType, enabled: f.enabled, hasWindow: f._count.auxWindows > 0, location: f.location, kitItemCount: kit?.items.length ?? 0, kitOverLimit }).ready;
}

/** Publikasi: Seminar Kit AKTIF dengan daftar barang terkini di luar batas Closeout (konfigurasi lama) → galat. */
export async function auxKitOverLimit(client: Client, activityId: string): Promise<boolean> {
  const f = await client.attendanceForm.findFirst({ where: { activityId, formType: "SEMINAR_KIT", enabled: true }, select: { id: true } });
  if (!f) return false;
  const kit = await currentKit(client, f.id);
  return !!kit && kitExceedsLimits(kit.items.map((i) => i.label));
}

function requireTraining(a: { kind: string; status: string }) {
  if (a.kind !== "PELATIHAN") throw new AppError("VALIDATION_FAILED", { message: "Administrasi pendukung hanya tersedia untuk pelatihan." });
  if (a.status !== "DRAF" && a.status !== "DIPUBLIKASIKAN") throw new AppError("VALIDATION_FAILED", { message: "Kegiatan tidak dapat diubah." });
}

async function auxForm(tx: Tx, activityId: string, type: AuxFormType) {
  return tx.attendanceForm.findFirst({ where: { activityId, formType: type } });
}

/** Aktifkan (idempoten). Form yang pernah ada diaktifkan kembali dengan token yang SAMA; token tidak pernah didaur ulang. */
export async function enableAuxForm(activityId: string, type: AuxFormType, actor: Actor): Promise<{ formId: string; created: boolean }> {
  return db().$transaction(async (tx) => {
    const a = await lockActivity(tx, activityId);
    requireTraining(a);
    const f = await auxForm(tx, activityId, type);
    if (f?.enabled) return { formId: f.id, created: false };
    let formId: string;
    let created = false;
    if (f) {
      await tx.attendanceForm.update({ where: { id: f.id }, data: { enabled: true, version: { increment: 1 } } });
      formId = f.id;
    } else {
      const nf = await tx.attendanceForm.create({ data: { activityId, formType: type, token: generateFormToken() }, select: { id: true } });
      formId = nf.id;
      created = true;
    }
    await bumpActivity(tx, activityId);
    await audit(tx, actor, { action: "activity.aux.enable", activityId, entityType: "attendance_form", entityId: formId, changes: { formType: type, created, after_publish: a.status === "DIPUBLIKASIKAN" } });
    return { formId, created };
  }, TX_OPTS);
}

/** Nonaktifkan form tanpa bukti. Ada catatan (aktif/dibatalkan) → ditolak. Token dipertahankan (QR → tidak tersedia). */
export async function disableAuxForm(activityId: string, type: AuxFormType, actor: Actor): Promise<void> {
  await db().$transaction(async (tx) => {
    const a = await lockActivity(tx, activityId);
    requireTraining(a);
    const f = await auxForm(tx, activityId, type);
    if (!f || !f.enabled) return;
    if ((await tx.attendanceRecord.count({ where: { formId: f.id } })) > 0) {
      throw new AppError("IN_USE", { message: `${AUX_FORM_TITLE[type]} sudah memiliki catatan sehingga tidak dapat dinonaktifkan. Riwayat tetap tersimpan.` });
    }
    await tx.attendanceForm.update({ where: { id: f.id }, data: { enabled: false, version: { increment: 1 } } });
    await bumpActivity(tx, activityId);
    await audit(tx, actor, { action: "activity.aux.disable", activityId, entityType: "attendance_form", entityId: f.id, changes: { formType: type } });
  }, TX_OPTS);
}

/**
 * Jadwal SATU jendela logis (boleh sebelum/sesudah tanggal pelatihan, mis. H-1; boleh lintas hari).
 * Mengubah jadwal mempertahankan identitas jendela (kunci dedup sama). Setelah publikasi alasan wajib.
 */
export async function setAuxWindow(activityId: string, type: AuxFormType, input: WindowInput & { reason?: string | null }, actor: Actor): Promise<{ sessionId: string }> {
  const v = validateWindow(input);
  if (!v.ok) throw new AppError("VALIDATION_FAILED", { message: "Periksa kembali jadwal pengisian.", fields: v.errors });
  return db().$transaction(async (tx) => {
    const a = await lockActivity(tx, activityId);
    requireTraining(a);
    const f = await auxForm(tx, activityId, type);
    if (!f || !f.enabled) throw new AppError("VALIDATION_FAILED", { message: "Aktifkan form terlebih dahulu." });
    const published = a.status === "DIPUBLIKASIKAN";
    const existing = await tx.session.findFirst({ where: { activityId, auxFormId: f.id } });
    // Alasan wajib setelah publikasi atau bila sudah ada catatan (aktif maupun dibatalkan). Catatan lama TIDAK diubah:
    // waktu pengisian, snapshot identitas/sesi, TTD & checklist tetap; jadwal baru hanya menentukan kesempatan berikutnya.
    const records = existing ? await tx.attendanceRecord.count({ where: { formId: f.id } }) : 0;
    const why = published || records > 0 ? requireReason(input.reason, "Alasan perubahan jadwal") : null;
    const startsAt = wibInstant(input.startDate, input.startTime);
    const endsAt = wibInstant(input.endDate, input.endTime);
    const before = existing ? `${dateOnly(existing.localDate)} ${existing.startTime} – ${dateOnly(existing.endLocalDate)} ${existing.endTime}` : null;
    const data = { localDate: toDbDate(input.startDate), endLocalDate: toDbDate(input.endDate), startTime: input.startTime, endTime: input.endTime, startsAt, endsAt };
    let sessionId: string;
    if (existing) {
      await tx.session.update({ where: { id: existing.id }, data: { ...data, version: { increment: 1 } } });
      sessionId = existing.id;
      if (published) {
        const [policy, now] = await Promise.all([tx.sessionFormPolicy.findFirst({ where: { sessionId: existing.id, formId: f.id } }), dbNow(tx)]);
        await recordGateEvent(tx, { activity: a, before: { session: existing, form: f, policy }, after: { session: { ...existing, startsAt, endsAt }, form: f, policy }, source: "AUTO", action: "schedule_change", reason: why, actor, now });
      }
    } else {
      const s = await tx.session.create({ data: { activityId, auxFormId: f.id, ...data }, select: { id: true } });
      sessionId = s.id;
    }
    await bumpActivity(tx, activityId);
    await audit(tx, actor, { action: "activity.aux.window", activityId, entityType: "session", entityId: sessionId, reason: why, changes: { formType: type, before, after: `${input.startDate} ${input.startTime} – ${input.endDate} ${input.endTime}`, start: `${input.startDate} ${input.startTime}`, end: `${input.endDate} ${input.endTime}`, after_publish: published, records } });
    return { sessionId };
  }, TX_OPTS);
}

/** Lokasi Check-in: wajib sebelum dibuka; DIKUNCI setelah ada catatan (bukti historis tidak salah lokasi). */
export async function setCheckinLocation(activityId: string, location: string, actor: Actor): Promise<void> {
  const loc = normalizeLabel(location);
  if (!loc) throw new AppError("VALIDATION_FAILED", { message: "Lokasi wajib diisi.", fields: { location: "Lokasi wajib diisi." } });
  if (loc.length > LOCATION_MAX) throw new AppError("VALIDATION_FAILED", { message: `Lokasi maksimal ${LOCATION_MAX} karakter.`, fields: { location: "Terlalu panjang." } });
  await db().$transaction(async (tx) => {
    const a = await lockActivity(tx, activityId);
    requireTraining(a);
    const f = await auxForm(tx, activityId, "CHECKIN");
    if (!f || !f.enabled) throw new AppError("VALIDATION_FAILED", { message: "Aktifkan Check-in terlebih dahulu." });
    if (f.location === loc) return;
    if ((await tx.attendanceRecord.count({ where: { formId: f.id } })) > 0) {
      throw new AppError("IN_USE", { message: "Lokasi tidak dapat diubah karena sudah ada check-in yang tercatat." });
    }
    await tx.attendanceForm.update({ where: { id: f.id }, data: { location: loc, version: { increment: 1 } } });
    await bumpActivity(tx, activityId);
    await audit(tx, actor, { action: "activity.aux.location", activityId, entityType: "attendance_form", entityId: f.id, changes: { formType: "CHECKIN" } });
  }, TX_OPTS);
}

/**
 * Simpan konfigurasi kit → VERSI BARU (append-only) bila berbeda dari versi berlaku. `expectedVersionNo` = versi yang
 * dilihat admin (konflik → VERSION_CONFLICT, tanpa menimpa diam-diam). Item lama dirujuk dengan ID stabil; item baru
 * memperoleh ID baru. Bukti yang sudah ditandatangani tidak berubah.
 */
export async function saveKitConfig(activityId: string, expectedVersionNo: number | null, items: KitDraftItem[], actor: Actor): Promise<{ versionNo: number; changed: boolean }> {
  const v = validateKitItems(items);
  if (!v.ok) throw new AppError("VALIDATION_FAILED", { message: v.message, fields: v.errors });
  return db().$transaction(async (tx) => {
    const a = await lockActivity(tx, activityId);
    requireTraining(a);
    const f = await auxForm(tx, activityId, "SEMINAR_KIT");
    if (!f || !f.enabled) throw new AppError("VALIDATION_FAILED", { message: "Aktifkan Penerimaan Seminar Kit terlebih dahulu." });
    const cur = await currentKit(tx, f.id);
    if ((cur?.versionNo ?? null) !== expectedVersionNo) throw new AppError("VERSION_CONFLICT", { message: "Daftar barang telah diubah dari perangkat lain. Muat ulang untuk meninjau versi terbaru." });
    const knownIds = v.items.map((i) => i.id).filter((x): x is string => !!x);
    if (knownIds.length) {
      const found = await tx.kitItem.count({ where: { formId: f.id, id: { in: knownIds } } });
      if (found !== knownIds.length) throw new AppError("VALIDATION_FAILED", { message: "Barang tidak dikenal pada konfigurasi ini." });
    }
    const same = cur && cur.items.length === v.items.length && cur.items.every((x, i) => x.id === v.items[i]!.id && x.label === v.items[i]!.label);
    if (same) return { versionNo: cur.versionNo, changed: false };
    const versionNo = (cur?.versionNo ?? 0) + 1;
    const version = await tx.kitVersion.create({ data: { activityId, formId: f.id, versionNo, createdBySession: actor.sessionId }, select: { id: true } });
    for (const [i, it] of v.items.entries()) {
      const itemId = it.id ?? (await tx.kitItem.create({ data: { activityId, formId: f.id }, select: { id: true } })).id;
      await tx.kitVersionItem.create({ data: { versionId: version.id, formId: f.id, itemId, position: i + 1, label: it.label } });
    }
    await bumpActivity(tx, activityId);
    const signed = await tx.attendanceRecord.count({ where: { formId: f.id } });
    await audit(tx, actor, { action: "activity.aux.kit_version", activityId, entityType: "kit_version", entityId: version.id, changes: { versionNo, items: v.items.length, after_evidence: signed > 0 } });
    return { versionNo, changed: true };
  }, TX_OPTS);
}

export type KitHistory = Array<{ versionNo: number; createdAt: string; items: Array<{ id: string; label: string; position: number }>; receipts: number }>;

/** Riwayat konfigurasi (read-only, tanpa data pribadi/TTD). */
export async function kitHistory(activityId: string): Promise<KitHistory> {
  const f = await db().attendanceForm.findFirst({ where: { activityId, formType: "SEMINAR_KIT", activity: { deletedAt: null } }, select: { id: true } });
  if (!f) return [];
  const versions = await db().kitVersion.findMany({ where: { formId: f.id }, orderBy: { versionNo: "desc" }, include: { items: { orderBy: { position: "asc" } }, _count: { select: { records: { where: { status: "ACTIVE" } } } } } });
  return versions.map((v) => ({ versionNo: v.versionNo, createdAt: v.createdAt.toISOString(), items: v.items.map((i) => ({ id: i.itemId, label: i.label, position: i.position })), receipts: v._count.records }));
}

/** Duplikasi: versi kit terbaru → versi 1 kegiatan baru dengan ID barang BARU (independen). */
export async function copyKitConfig(tx: Tx, sourceId: string, newId: string, formMap: Map<string, { id: string; type: string }>, actor: Actor): Promise<void> {
  const src = await tx.attendanceForm.findFirst({ where: { activityId: sourceId, formType: "SEMINAR_KIT" }, select: { id: true } });
  const target = src ? formMap.get(src.id) : undefined;
  if (!src || !target) return;
  const cur = await currentKit(tx, src.id);
  if (!cur || !cur.items.length) return;
  // Closeout: konfigurasi sumber lama di luar batas tidak disalin diam-diam (dan tidak dipotong).
  const v = validateKitItems(cur.items.map((i) => ({ label: i.label })));
  if (!v.ok) throw new AppError("VALIDATION_FAILED", { message: "Daftar barang Seminar Kit kegiatan sumber melampaui batas (15 barang, 80 karakter, muat dicetak). Perbarui daftar barang pada kegiatan sumber sebagai versi baru, lalu duplikasi kembali." });
  const version = await tx.kitVersion.create({ data: { activityId: newId, formId: target.id, versionNo: 1, createdBySession: actor.sessionId }, select: { id: true } });
  for (const it of cur.items) {
    const item = await tx.kitItem.create({ data: { activityId: newId, formId: target.id }, select: { id: true } });
    await tx.kitVersionItem.create({ data: { versionId: version.id, formId: target.id, itemId: item.id, position: it.position, label: it.label } });
  }
}

export const KIT_LABEL_KEY = labelKey;
export type { Prisma };

/** Ringkasan untuk UI admin: form pendukung + riwayat kit (kegiatan hidup). */
export async function auxOverview(activityId: string): Promise<{ forms: AuxFormSummary[]; kitHistory: KitHistory }> {
  const a = await db().activity.findFirst({ where: { id: activityId, deletedAt: null }, select: { id: true } });
  if (!a) throw new AppError("NOT_FOUND", { message: "Kegiatan tidak ditemukan." });
  const [forms, history] = await Promise.all([auxSummaries(db(), activityId), kitHistory(activityId)]);
  return { forms, kitHistory: history };
}
