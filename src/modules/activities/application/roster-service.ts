/**
 * Roster daftar hadir (FR-ACT-09..11, DEC-107, DEC-113, DEC-116; Master Prompt M3 §8–9).
 * - Snapshot identitas + kunci urut disimpan saat entri dibuat; perubahan master TIDAK memutasi roster.
 * - Satu orang sekali per daftar hadir aktif; NIP non-NULL sama dalam satu daftar hadir ditolak (indeks unik DB).
 * - Penambahan setelah publikasi: hanya INSERT (`added_after_publish`, `added_at`), token tidak berubah.
 * - Pemilihan massal per unit = sekali jalan (bukan grup tersimpan), dengan pratinjau & validasi ulang.
 */
import { createPerson, searchKey, tidyText, validatePerson, type PersonFormInput } from "@/modules/master-data";
import { db, Prisma } from "@/shared/db";
import { administrativeSortKey, nameSortKey, SORT_KEY_VERSION, type PersonKind, type PositionLevel } from "@/shared/domain/administrative-sort";
import { maskNip } from "@/shared/domain/nip";
import { AppError } from "@/shared/errors";
import { isAuxForm, type FormType, type MainFormType } from "../domain/categories";
import { auxStatusFor, progressFor, type AttendanceProgress, type AuxRowStatus } from "./progress";
import { assertLiveActivity, audit, bumpActivity, isUniqueViolation, lockActivity, requireReason, TX_OPTS, type Actor, type LockedActivity, type Tx } from "./common";

export const ROSTER_PAGE_SIZES = [25, 50, 100] as const;
export const MAX_SELECT_PER_REQUEST = 200;
export const MASS_ADD_LIMIT = 5_000;

export type Snapshot = {
  personKind: PersonKind;
  workUnitId: string | null;
  snapName: string;
  snapNip: string | null;
  snapPositionTitle: string;
  snapUnitName: string;
  snapPositionLevel: PositionLevel;
  snapLevelSource: "AUTO" | "MANUAL";
  snapRankScheme: "PNS" | "PPPK" | null;
  snapRankGrade: string | null;
  snapBirthDate: Date | null;
  sortKey: string;
  nameSortKey: string;
  sortKeyVersion: number;
};

type PersonRow = {
  id: string;
  kind: PersonKind;
  fullName: string;
  nip: string | null;
  positionTitle: string;
  workUnitId: string | null;
  workUnit: { name: string } | null;
  institution: string | null;
  rankScheme: "PNS" | "PPPK" | null;
  rankGrade: string | null;
  positionLevel: PositionLevel;
  positionLevelSource: "AUTO" | "MANUAL";
  birthDate: Date | null;
  status: "ACTIVE" | "INACTIVE";
};

export const PERSON_SNAPSHOT_SELECT = {
  id: true, kind: true, fullName: true, nip: true, positionTitle: true, workUnitId: true, workUnit: { select: { name: true } }, institution: true,
  rankScheme: true, rankGrade: true, positionLevel: true, positionLevelSource: true, birthDate: true, status: true,
} as const;

function finishSnapshot(base: Omit<Snapshot, "sortKey" | "nameSortKey" | "sortKeyVersion">): Snapshot {
  const birth = base.snapBirthDate ? base.snapBirthDate.toISOString().slice(0, 10) : null;
  return {
    ...base,
    // Fungsi pengurutan yang SAMA dengan master (DEC-047/101/102) — AC-30.
    sortKey: administrativeSortKey({ id: "", name: base.snapName, nip: base.snapNip, kind: base.personKind, positionTitle: base.snapPositionTitle, positionLevel: base.snapPositionLevel, rankGrade: base.snapRankGrade, birthDate: birth }),
    nameSortKey: nameSortKey(base.snapName),
    sortKeyVersion: SORT_KEY_VERSION,
  };
}

export function snapshotFromPerson(p: PersonRow): Snapshot {
  return finishSnapshot({
    personKind: p.kind,
    workUnitId: p.kind === "INTERNAL" ? p.workUnitId : null,
    snapName: p.fullName,
    snapNip: p.nip,
    snapPositionTitle: p.positionTitle,
    snapUnitName: (p.kind === "INTERNAL" ? p.workUnit?.name : p.institution) ?? "-",
    snapPositionLevel: p.positionLevel,
    snapLevelSource: p.positionLevelSource,
    snapRankScheme: p.rankScheme,
    snapRankGrade: p.rankGrade,
    snapBirthDate: p.birthDate,
  });
}

export type ManualInput = {
  kind: PersonKind;
  name: string;
  nip: string | null;
  positionTitle: string;
  workUnitId?: string | null;
  institution?: string | null;
  rank: string | null;
  positionLevelOverride?: PositionLevel | null;
};

/** Validasi manual = aturan master M2 (validatePerson) — NIP 6–32, golongan DEC-105, tingkat DEC-102. */
export async function snapshotFromManual(client: Tx | ReturnType<typeof db>, input: ManualInput): Promise<Snapshot> {
  let unitName: string | null = null;
  if (input.kind === "INTERNAL" && input.workUnitId) {
    const u = await client.workUnit.findUnique({ where: { id: input.workUnitId }, select: { name: true, isActive: true } });
    if (!u || !u.isActive) throw new AppError("VALIDATION_FAILED", { message: "Periksa kembali isian yang ditandai.", fields: { unit: "Unit kerja tidak ditemukan atau nonaktif." } });
    unitName = u.name;
  }
  const v = validatePerson({ kind: input.kind, name: input.name, nip: input.nip, positionTitle: input.positionTitle, unitName, institution: input.institution ?? null, rank: input.rank, positionLevelOverride: input.positionLevelOverride ?? null });
  if (!v.ok) throw new AppError("VALIDATION_FAILED", { message: "Periksa kembali isian yang ditandai.", fields: v.errors });
  const n = v.value;
  return finishSnapshot({
    personKind: input.kind,
    workUnitId: input.kind === "INTERNAL" ? (input.workUnitId ?? null) : null,
    snapName: n.name,
    snapNip: n.nip,
    snapPositionTitle: n.positionTitle,
    snapUnitName: (input.kind === "INTERNAL" ? n.unitName : n.institution) ?? "-",
    snapPositionLevel: n.positionLevel,
    snapLevelSource: n.positionLevelSource,
    snapRankScheme: n.rank?.scheme ?? null,
    snapRankGrade: n.rank?.grade ?? null,
    snapBirthDate: n.birthDate ? new Date(`${n.birthDate}T00:00:00Z`) : null,
  });
}

async function formOf(tx: Tx, activity: LockedActivity, formType: FormType) {
  if (isAuxForm(formType)) throw new AppError("VALIDATION_FAILED", { message: "Jenis daftar hadir tidak sesuai jenis kegiatan." });
  const form = await tx.attendanceForm.findUnique({ where: { activityId_formType: { activityId: activity.id, formType } }, select: { id: true, enabled: true } });
  if (!form || !form.enabled) throw new AppError("VALIDATION_FAILED", { message: "Daftar hadir tidak aktif atau tidak sesuai jenis kegiatan." });
  return form;
}

function assertEditable(a: LockedActivity) {
  if (a.status !== "DRAF" && a.status !== "DIPUBLIKASIKAN") throw new AppError("VALIDATION_FAILED", { message: "Kegiatan tidak dapat diubah." });
}

// ── Baca ────────────────────────────────────────────────────────────────────

export type RosterItem = {
  id: string;
  origin: "MASTER" | "MANUAL" | "LAINNYA";
  personId: string | null;
  personKind: PersonKind;
  name: string;
  nip: string | null;
  positionTitle: string;
  unitName: string;
  positionLevel: PositionLevel;
  rankScheme: "PNS" | "PPPK" | null;
  rankGrade: string | null;
  addedAt: string;
  addedAfterPublish: boolean;
  status: "ACTIVE" | "REMOVED";
  removedReason: string | null;
  version: number;
  /** Master orang sudah nonaktif (entri lama tetap ada). */
  personInactive: boolean;
  assignmentCount: number;
  /** M4: jumlah catatan kehadiran AKTIF entri ini (entri yang sudah mengisi tidak dapat dikeluarkan — koreksi M7). */
  attendanceCount: number;
  /** M4 Lainnya: flag privat admin. */
  otherMasterMatch: boolean;
  otherPossibleDuplicate: boolean;
  /** M6: Compact Attendance Progress (n/N dari seluruh sesi terjadwal aktif; bukan penanda absen). */
  progress: AttendanceProgress;
  /** M6.1: status administrasi pendukung (hanya bila form aktif). Tidak memengaruhi progres pembelajaran. */
  aux?: AuxRowStatus;
};

export type RosterQuery = { formType: FormType; q?: string | null; sort?: "admin" | "name"; status?: "ACTIVE" | "REMOVED"; page?: number; pageSize?: number };

export async function listRoster(activityId: string, query: RosterQuery) {
  await assertLiveActivity(db(), activityId);
  const form = await db().attendanceForm.findUnique({ where: { activityId_formType: { activityId, formType: query.formType } }, select: { id: true, formType: true, openBeforeMin: true, closeAfterMin: true, activity: { select: { status: true, kind: true, attendanceMode: true } } } });
  if (!form) throw new AppError("NOT_FOUND", { message: "Daftar hadir tidak ditemukan." });
  const pageSize = (ROSTER_PAGE_SIZES as readonly number[]).includes(query.pageSize ?? 25) ? (query.pageSize ?? 25) : 25;
  const q = tidyText(query.q ?? "").slice(0, 100);
  const where: Prisma.RosterEntryWhereInput = {
    formId: form.id,
    status: query.status ?? "ACTIVE",
    ...(q
      ? { OR: [{ snapName: { contains: q, mode: "insensitive" } }, { snapNip: { contains: q.replace(/\s+/g, "") } }, { snapPositionTitle: { contains: q, mode: "insensitive" } }, { snapUnitName: { contains: q, mode: "insensitive" } }] }
      : {}),
  };
  const total = await db().rosterEntry.count({ where });
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(1, Math.floor(query.page ?? 1)), pageCount);
  // Urutan administratif = sort_key snapshot dengan COLLATE "C" eksplisit (urutan kode titik = komparator domain),
  // penentu stabil id — sama dengan Database Pegawai (M2).
  const like = q ? `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  const nipLike = q ? `%${q.replace(/\s+/g, "").replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  const order = query.sort === "name" ? Prisma.sql`"name_sort_key" COLLATE "C", "id"` : Prisma.sql`"sort_key" COLLATE "C", "id"`;
  const pageIds = await db().$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "roster_entry"
    WHERE "form_id" = ${form.id}::uuid AND "status" = ${query.status ?? "ACTIVE"}::"entry_status"
      AND (${like}::text IS NULL OR "snap_name" ILIKE ${like} OR "snap_position_title" ILIKE ${like} OR "snap_unit_name" ILIKE ${like} OR coalesce("snap_nip", '') LIKE ${nipLike})
    ORDER BY ${order}
    LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`;
  const found = await db().rosterEntry.findMany({
    where: { id: { in: pageIds.map((r) => r.id) } },
    include: { person: { select: { status: true } }, _count: { select: { assignments: { where: { status: "ACTIVE" } }, attendance: { where: { status: "ACTIVE" } } } } },
  });
  const byId = new Map(found.map((r) => [r.id, r]));
  const rows = pageIds.map((r) => byId.get(r.id)!).filter(Boolean);
  const progress = await progressFor(
    { activityId, activityStatus: form.activity.status, kind: form.activity.kind, mode: form.activity.attendanceMode, form: { id: form.id, formType: form.formType as MainFormType, openBeforeMin: form.openBeforeMin, closeAfterMin: form.closeAfterMin } },
    rows.map((r) => ({ id: r.id, origin: r.origin })),
  );
  // M6.1: status ringkas Seminar Kit / Check-in (hanya roster PESERTA pelatihan & form aktif).
  const auxStatus = form.formType === "PESERTA" && form.activity.kind === "PELATIHAN" ? await auxStatusFor(activityId, rows.map((r) => r.id)) : new Map<string, AuxRowStatus>();
  const items: RosterItem[] = rows.map((r) => ({
    id: r.id,
    origin: r.origin,
    personId: r.personId,
    personKind: r.personKind,
    name: r.snapName,
    nip: r.snapNip,
    positionTitle: r.snapPositionTitle,
    unitName: r.snapUnitName,
    positionLevel: r.snapPositionLevel,
    rankScheme: r.snapRankScheme,
    rankGrade: r.snapRankGrade,
    addedAt: r.addedAt.toISOString(),
    addedAfterPublish: r.addedAfterPublish,
    status: r.status,
    removedReason: r.removedReason,
    version: r.version,
    personInactive: r.person?.status === "INACTIVE",
    assignmentCount: r._count.assignments,
    attendanceCount: r._count.attendance,
    otherMasterMatch: r.otherMasterMatch,
    otherPossibleDuplicate: r.otherPossibleDup,
    progress: progress.get(r.id) ?? { kind: "STATUS", status: "NA" },
    ...(auxStatus.has(r.id) ? { aux: auxStatus.get(r.id)! } : {}),
  }));
  const counts = await db().rosterEntry.groupBy({ by: ["origin", "personKind"], where: { formId: form.id, status: "ACTIVE" }, _count: { _all: true } });
  const breakdown = { total: 0, internal: 0, external: 0, manual: 0, other: 0 };
  for (const c of counts) {
    breakdown.total += c._count._all;
    if (c.origin === "MANUAL") breakdown.manual += c._count._all;
    else if (c.origin === "LAINNYA") breakdown.other += c._count._all;
    else if (c.personKind === "INTERNAL") breakdown.internal += c._count._all;
    else breakdown.external += c._count._all;
  }
  return { items, total, page, pageSize, pageCount, breakdown };
}

/** Orang (master) mana yang SUDAH aktif di daftar hadir — untuk penanda "Sudah terdaftar" di picker. */
export async function rosterMembership(activityId: string, formType: FormType, personIds: string[]): Promise<string[]> {
  if (personIds.length === 0) return [];
  await assertLiveActivity(db(), activityId);
  const rows = await db().rosterEntry.findMany({
    where: { activityId, formType, status: "ACTIVE", personId: { in: personIds.slice(0, 500) } },
    select: { personId: true },
  });
  return rows.map((r) => r.personId!).filter(Boolean);
}

// ── Tambah ──────────────────────────────────────────────────────────────────

export type AddResult = { added: number; skippedExisting: number; skippedInactive: number; skippedNipConflict: number; afterPublish: boolean };

async function insertFromPersons(tx: Tx, activity: LockedActivity, formId: string, formType: FormType, persons: PersonRow[]): Promise<Omit<AddResult, "skippedInactive" | "afterPublish">> {
  const existing = await tx.rosterEntry.findMany({ where: { formId, status: "ACTIVE" }, select: { personId: true, snapNip: true } });
  const havePerson = new Set(existing.map((e) => e.personId).filter(Boolean) as string[]);
  const haveNip = new Set(existing.map((e) => e.snapNip).filter(Boolean) as string[]);
  let skippedExisting = 0;
  let skippedNipConflict = 0;
  const data: Prisma.RosterEntryCreateManyInput[] = [];
  const afterPublish = activity.status === "DIPUBLIKASIKAN";
  for (const p of persons) {
    if (havePerson.has(p.id)) {
      skippedExisting++;
      continue;
    }
    if (p.nip && haveNip.has(p.nip)) {
      skippedNipConflict++;
      continue;
    }
    havePerson.add(p.id);
    if (p.nip) haveNip.add(p.nip);
    data.push({ activityId: activity.id, formId, formType, origin: "MASTER", personId: p.id, addedAfterPublish: afterPublish, ...snapshotFromPerson(p) });
  }
  for (let i = 0; i < data.length; i += 1000) await tx.rosterEntry.createMany({ data: data.slice(i, i + 1000) });
  return { added: data.length, skippedExisting, skippedNipConflict };
}

export async function addFromMaster(activityId: string, formType: FormType, personIds: string[], actor: Actor): Promise<AddResult> {
  const ids = [...new Set(personIds)];
  if (ids.length === 0) throw new AppError("VALIDATION_FAILED", { message: "Pilih minimal satu orang." });
  if (ids.length > MAX_SELECT_PER_REQUEST) throw new AppError("VALIDATION_FAILED", { message: `Maksimal ${MAX_SELECT_PER_REQUEST} orang per penambahan. Gunakan pemilihan per unit untuk jumlah besar.` });
  return db().$transaction(async (tx) => {
    const activity = await lockActivity(tx, activityId);
    assertEditable(activity);
    const form = await formOf(tx, activity, formType);
    const persons = (await tx.person.findMany({ where: { id: { in: ids } }, select: PERSON_SNAPSHOT_SELECT })) as PersonRow[];
    const active = persons.filter((p) => p.status === "ACTIVE");
    const res = await insertFromPersons(tx, activity, form.id, formType, active);
    const out: AddResult = { ...res, skippedInactive: ids.length - active.length, afterPublish: activity.status === "DIPUBLIKASIKAN" };
    if (res.added > 0) await bumpActivity(tx, activityId);
    await audit(tx, actor, { action: "activity.roster.add_master", activityId, entityType: "attendance_form", entityId: form.id, changes: { formType, requested: ids.length, ...out, after_publish: out.afterPublish } });
    return out;
  }, TX_OPTS);
}

export type UnitPreview = {
  unit: { id: string; name: string; isActive: boolean };
  totalActive: number;
  alreadyRegistered: number;
  netNew: number;
  items: Array<{ id: string; name: string; nip: string | null; positionTitle: string; registered: boolean }>;
  page: number;
  pageCount: number;
};

export async function previewUnitAdd(activityId: string, formType: FormType, workUnitId: string, page = 1): Promise<UnitPreview> {
  await assertLiveActivity(db(), activityId);
  const unit = await db().workUnit.findUnique({ where: { id: workUnitId }, select: { id: true, name: true, isActive: true } });
  if (!unit) throw new AppError("NOT_FOUND", { message: "Unit kerja tidak ditemukan." });
  const form = await db().attendanceForm.findUnique({ where: { activityId_formType: { activityId, formType } }, select: { id: true } });
  if (!form) throw new AppError("NOT_FOUND", { message: "Daftar hadir tidak ditemukan." });
  const where = { kind: "INTERNAL" as const, status: "ACTIVE" as const, workUnitId };
  const totalActive = await db().person.count({ where });
  const alreadyRegistered = await db().rosterEntry.count({ where: { formId: form.id, status: "ACTIVE", person: where } });
  const pageSize = 25;
  const pageCount = Math.max(1, Math.ceil(totalActive / pageSize));
  const p = Math.min(Math.max(1, page), pageCount);
  const persons = await db().person.findMany({ where, orderBy: [{ sortKey: "asc" }, { id: "asc" }], skip: (p - 1) * pageSize, take: pageSize, select: { id: true, fullName: true, nip: true, positionTitle: true } });
  const reg = new Set(await rosterMembership(activityId, formType, persons.map((x) => x.id)));
  return {
    unit,
    totalActive,
    alreadyRegistered,
    netNew: totalActive - alreadyRegistered,
    items: persons.map((x) => ({ id: x.id, name: x.fullName, nip: x.nip, positionTitle: x.positionTitle, registered: reg.has(x.id) })),
    page: p,
    pageCount,
  };
}

/** Tambah seluruh pegawai AKTIF satu unit (sekali jalan, bukan grup). `expectedNetNew` dari pratinjau — validasi ulang. */
export async function addUnit(activityId: string, formType: FormType, workUnitId: string, expectedNetNew: number, actor: Actor): Promise<AddResult & { unitName: string }> {
  return db().$transaction(async (tx) => {
    const activity = await lockActivity(tx, activityId);
    assertEditable(activity);
    const form = await formOf(tx, activity, formType);
    const unit = await tx.workUnit.findUnique({ where: { id: workUnitId }, select: { name: true } });
    if (!unit) throw new AppError("NOT_FOUND", { message: "Unit kerja tidak ditemukan." });
    const persons = (await tx.person.findMany({ where: { kind: "INTERNAL", status: "ACTIVE", workUnitId }, select: PERSON_SNAPSHOT_SELECT, orderBy: { id: "asc" }, take: MASS_ADD_LIMIT + 1 })) as PersonRow[];
    if (persons.length > MASS_ADD_LIMIT) throw new AppError("VALIDATION_FAILED", { message: `Unit memiliki lebih dari ${MASS_ADD_LIMIT} pegawai aktif. Tambahkan bertahap melalui pencarian.` });
    const registered = await tx.rosterEntry.count({ where: { formId: form.id, status: "ACTIVE", personId: { in: persons.map((p) => p.id) } } });
    if (persons.length - registered !== expectedNetNew) {
      throw new AppError("VERSION_CONFLICT", { message: "Jumlah pegawai aktif unit ini berubah sejak pratinjau. Tinjau ulang pratinjau sebelum menambahkan." });
    }
    const res = await insertFromPersons(tx, activity, form.id, formType, persons);
    const out = { ...res, skippedInactive: 0, afterPublish: activity.status === "DIPUBLIKASIKAN", unitName: unit.name };
    if (res.added > 0) await bumpActivity(tx, activityId);
    await audit(tx, actor, { action: "activity.roster.add_unit", activityId, entityType: "attendance_form", entityId: form.id, changes: { formType, workUnitId, unitName: unit.name, activeInUnit: persons.length, added: res.added, skippedExisting: res.skippedExisting, skippedNipConflict: res.skippedNipConflict, after_publish: out.afterPublish } });
    return out;
  }, TX_OPTS);
}

export async function addManual(activityId: string, formType: FormType, input: ManualInput & { confirmPossibleDuplicate?: boolean }, actor: Actor): Promise<{ id: string; afterPublish: boolean }> {
  try {
    return await db().$transaction(async (tx) => {
      const activity = await lockActivity(tx, activityId);
      assertEditable(activity);
      const form = await formOf(tx, activity, formType);
      const snap = await snapshotFromManual(tx, input);
      if (snap.snapNip) {
        const inForm = await tx.rosterEntry.findFirst({ where: { formId: form.id, status: "ACTIVE", snapNip: snap.snapNip }, select: { id: true } });
        if (inForm) throw new AppError("VALIDATION_FAILED", { message: "Periksa kembali isian yang ditandai.", fields: { nip: "NIP ini sudah terdaftar pada daftar hadir yang sama." } });
        const master = await tx.person.findFirst({ where: { nip: snap.snapNip }, select: { id: true, status: true } });
        if (master) {
          throw new AppError("VALIDATION_FAILED", {
            message: "Periksa kembali isian yang ditandai.",
            fields: { nip: master.status === "ACTIVE" ? "NIP ini sudah ada di master. Pilih orang tersebut melalui Pilih dari Master." : "NIP ini milik data master yang nonaktif. Aktifkan data master atau periksa NIP." },
          });
        }
      } else if (!input.confirmPossibleDuplicate) {
        const key = searchKey(snap.snapName);
        const similar = await tx.rosterEntry.findMany({ where: { formId: form.id, status: "ACTIVE", snapNip: null }, select: { snapName: true, snapPositionTitle: true, snapUnitName: true } });
        const hit = similar.find((s) => searchKey(s.snapName) === key);
        if (hit) throw new AppError("DUPLICATE", { message: `Sudah ada "${hit.snapName}" tanpa NIP pada daftar hadir ini (${hit.snapPositionTitle}, ${hit.snapUnitName}). Bila orangnya berbeda, centang konfirmasi lalu simpan kembali.` });
      }
      const afterPublish = activity.status === "DIPUBLIKASIKAN";
      const entry = await tx.rosterEntry.create({ data: { activityId, formId: form.id, formType, origin: "MANUAL", addedAfterPublish: afterPublish, ...snap }, select: { id: true } });
      await bumpActivity(tx, activityId);
      await audit(tx, actor, { action: "activity.roster.add_manual", activityId, entityType: "roster_entry", entityId: entry.id, changes: { formType, kind: input.kind, nip: maskNip(snap.snapNip), after_publish: afterPublish } });
      return { id: entry.id, afterPublish };
    }, TX_OPTS);
  } catch (err) {
    if (isUniqueViolation(err)) throw new AppError("VALIDATION_FAILED", { message: "Periksa kembali isian yang ditandai.", fields: { nip: "NIP ini sudah terdaftar pada daftar hadir yang sama." } });
    throw err;
  }
}

// ── Ubah status / snapshot ──────────────────────────────────────────────────

async function loadEntry(tx: Tx, activityId: string, entryId: string) {
  const e = await tx.rosterEntry.findFirst({ where: { id: entryId, activityId }, include: { _count: { select: { assignments: { where: { status: "ACTIVE" } }, attendance: { where: { status: "ACTIVE" } } } } } });
  if (!e) throw new AppError("NOT_FOUND", { message: "Entri tidak ditemukan pada kegiatan ini." });
  return e;
}

/** Keluarkan dari roster = status REMOVED (tidak dihapus). Setelah publikasi wajib alasan. */
export async function removeEntry(activityId: string, entryId: string, version: number, reason: string | null, actor: Actor): Promise<void> {
  await db().$transaction(async (tx) => {
    const activity = await lockActivity(tx, activityId);
    assertEditable(activity);
    const e = await loadEntry(tx, activityId, entryId);
    if (e.version !== version) throw new AppError("VERSION_CONFLICT");
    if (e.status !== "ACTIVE") return;
    if (e._count.assignments > 0) throw new AppError("IN_USE", { message: "Pengajar masih ditugaskan pada sesi. Lepaskan dari sesi terlebih dahulu." });
    const why = activity.status === "DIPUBLIKASIKAN" ? requireReason(reason) : (reason?.trim() || null);
    // Kontrak M4 (aktif): entri yang sudah memiliki catatan kehadiran tidak dapat dikeluarkan — koreksi = M7 (DEC-057).
    if (e._count.attendance > 0) throw new AppError("IN_USE", { message: "Orang ini sudah mengisi daftar hadir sehingga tidak dapat dikeluarkan. Koreksi kehadiran belum tersedia." });
    await tx.rosterEntry.update({ where: { id: entryId }, data: { status: "REMOVED", removedAt: new Date(), removedReason: why, version: { increment: 1 } } });
    await bumpActivity(tx, activityId);
    await audit(tx, actor, { action: "activity.roster.remove", activityId, entityType: "roster_entry", entityId: entryId, reason: why, changes: { formType: e.formType, after_publish: activity.status === "DIPUBLIKASIKAN" } });
  }, TX_OPTS);
}

type SnapshotView = { name: string; nip: string | null; positionTitle: string; unitName: string; positionLevel: PositionLevel; rank: string | null };
function view(s: Pick<Snapshot, "snapName" | "snapNip" | "snapPositionTitle" | "snapUnitName" | "snapPositionLevel" | "snapRankScheme" | "snapRankGrade">): SnapshotView {
  return { name: s.snapName, nip: s.snapNip, positionTitle: s.snapPositionTitle, unitName: s.snapUnitName, positionLevel: s.snapPositionLevel, rank: s.snapRankGrade ? `${s.snapRankScheme === "PPPK" ? "PPPK " : ""}${s.snapRankGrade}` : null };
}

/** Pratinjau "Refresh dari Master" (OD-20 → DEC-116): sebelum/sesudah, tanpa menulis. */
export async function refreshPreview(activityId: string, entryId: string) {
  await assertLiveActivity(db(), activityId);
  const e = await db().rosterEntry.findFirst({ where: { id: entryId, activityId } });
  if (!e) throw new AppError("NOT_FOUND", { message: "Entri tidak ditemukan pada kegiatan ini." });
  if (e.origin !== "MASTER" || !e.personId) throw new AppError("VALIDATION_FAILED", { message: "Entri manual tidak memiliki data master." });
  const p = (await db().person.findUnique({ where: { id: e.personId }, select: PERSON_SNAPSHOT_SELECT })) as PersonRow | null;
  if (!p) throw new AppError("NOT_FOUND", { message: "Data master tidak ditemukan." });
  const after = snapshotFromPerson(p);
  const before = view(e);
  const next = view(after);
  const changed = (Object.keys(before) as Array<keyof SnapshotView>).filter((k) => before[k] !== next[k]);
  return { before, after: next, changed, version: e.version, personInactive: p.status === "INACTIVE" };
}

export async function refreshFromMaster(activityId: string, entryId: string, version: number, reason: string, actor: Actor): Promise<void> {
  const why = requireReason(reason);
  await db().$transaction(async (tx) => {
    const activity = await lockActivity(tx, activityId);
    assertEditable(activity);
    const e = await loadEntry(tx, activityId, entryId);
    if (e.version !== version) throw new AppError("VERSION_CONFLICT");
    if (e.origin !== "MASTER" || !e.personId) throw new AppError("VALIDATION_FAILED", { message: "Entri manual tidak memiliki data master." });
    const p = (await tx.person.findUnique({ where: { id: e.personId }, select: PERSON_SNAPSHOT_SELECT })) as PersonRow | null;
    if (!p) throw new AppError("NOT_FOUND", { message: "Data master tidak ditemukan." });
    const snap = snapshotFromPerson(p);
    const changed = (Object.keys(view(e)) as Array<keyof SnapshotView>).filter((k) => view(e)[k] !== view(snap)[k]);
    try {
      await tx.rosterEntry.update({ where: { id: entryId }, data: { ...snap, snapshotAt: new Date(), version: { increment: 1 } } });
    } catch (err) {
      if (isUniqueViolation(err)) throw new AppError("VALIDATION_FAILED", { message: "NIP terbaru dari master sudah dipakai entri lain pada daftar hadir ini." });
      throw err;
    }
    await bumpActivity(tx, activityId);
    await audit(tx, actor, { action: "activity.roster.refresh_snapshot", activityId, entityType: "roster_entry", entityId: entryId, reason: why, changes: { changed, nipBefore: maskNip(e.snapNip), nipAfter: maskNip(snap.snapNip) } });
  }, TX_OPTS);
}

/** Masukkan entri manual ke master — tindakan admin TERPISAH, memakai deduplikasi master M2; entri lalu ditautkan. */
export async function promoteToMaster(activityId: string, entryId: string, version: number, confirmPossibleDuplicate: boolean, actor: Actor): Promise<{ personId: string }> {
  const e = await db().rosterEntry.findFirst({ where: { id: entryId, activityId } });
  if (!e) throw new AppError("NOT_FOUND", { message: "Entri tidak ditemukan pada kegiatan ini." });
  if (e.origin === "LAINNYA") throw new AppError("VALIDATION_FAILED", { message: "Identitas Lainnya belum dapat dimasukkan ke data master (menunggu alur yang aman)." });
  if (e.origin !== "MANUAL") throw new AppError("VALIDATION_FAILED", { message: "Entri sudah berasal dari master." });
  if (e.version !== version) throw new AppError("VERSION_CONFLICT");
  const input: PersonFormInput = {
    name: e.snapName,
    nip: e.snapNip,
    positionTitle: e.snapPositionTitle,
    workUnitId: e.workUnitId,
    institution: e.personKind === "EXTERNAL" ? e.snapUnitName : null,
    rank: e.snapRankGrade,
    positionLevelOverride: e.snapLevelSource === "MANUAL" ? e.snapPositionLevel : null,
    confirmPossibleDuplicate,
  };
  const person = await createPerson(e.personKind, input, actor);
  await db().$transaction(async (tx) => {
    await lockActivity(tx, activityId);
    const cur = await tx.rosterEntry.findUnique({ where: { id: entryId }, select: { version: true, origin: true } });
    if (!cur || cur.version !== version || cur.origin !== "MANUAL") throw new AppError("VERSION_CONFLICT");
    await tx.rosterEntry.update({ where: { id: entryId }, data: { origin: "MASTER", personId: person.id, version: { increment: 1 } } });
    await bumpActivity(tx, activityId);
    await audit(tx, actor, { action: "activity.roster.promote_master", activityId, entityType: "roster_entry", entityId: entryId, changes: { personId: person.id, nip: maskNip(e.snapNip) } });
  }, TX_OPTS);
  return { personId: person.id };
}

export function emptyBreakdown() {
  return { total: 0, internal: 0, external: 0, manual: 0, other: 0 };
}
