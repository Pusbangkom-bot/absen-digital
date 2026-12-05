import { recordAudit } from "@/modules/audit";
import { db } from "@/shared/db";
import { AppError } from "@/shared/errors";
import { searchKey, tidyText, unitNameKey } from "../domain/identity";
import { findReferences, isForeignKeyViolation, isUniqueViolation } from "../infrastructure/person-queries";
import type { Actor } from "./person-service";

// ── Referensi Unit Kerja internal (DEC-099) ────────────────────────────────

export type WorkUnitView = { id: string; name: string; isActive: boolean; source: "IMPORT" | "MANUAL"; version: number; personCount: number };

function validateUnitName(raw: string, max: number, label: string): string {
  const name = tidyText(raw);
  if (!name) throw new AppError("VALIDATION_FAILED", { message: "Periksa kembali isian.", fields: { name: `Nama ${label} wajib diisi.` } });
  if (name.length > max) throw new AppError("VALIDATION_FAILED", { message: "Periksa kembali isian.", fields: { name: `Nama ${label} maksimal ${max} karakter.` } });
  return name;
}

export async function listWorkUnits(opts: { q?: string | null; status?: "ACTIVE" | "INACTIVE" | null; limit?: number } = {}): Promise<WorkUnitView[]> {
  const q = opts.q ? searchKey(opts.q) : "";
  const units = await db().workUnit.findMany({
    where: {
      ...(q ? { nameSearch: { contains: q } } : {}),
      ...(opts.status ? { isActive: opts.status === "ACTIVE" } : {}),
    },
    orderBy: [{ nameKey: "asc" }],
    take: Math.min(opts.limit ?? 500, 500),
    include: { _count: { select: { persons: true } } },
  });
  return units.map((u) => ({ id: u.id, name: u.name, isActive: u.isActive, source: u.source, version: u.version, personCount: u._count.persons }));
}

/** Untuk dropdown searchable: hanya unit aktif (+ unit saat ini bila nonaktif), maks 30 hasil. */
export async function searchWorkUnitOptions(q: string | null, includeId?: string | null): Promise<Array<{ id: string; name: string; isActive: boolean }>> {
  const key = q ? searchKey(q) : "";
  const units = await db().workUnit.findMany({
    where: { isActive: true, ...(key ? { nameSearch: { contains: key } } : {}) },
    orderBy: { nameKey: "asc" },
    take: 30,
    select: { id: true, name: true, isActive: true },
  });
  if (includeId && !units.some((u) => u.id === includeId)) {
    const cur = await db().workUnit.findUnique({ where: { id: includeId }, select: { id: true, name: true, isActive: true } });
    if (cur) units.unshift(cur);
  }
  return units;
}

export async function createWorkUnit(rawName: string, actor: Actor, source: "MANUAL" | "IMPORT" = "MANUAL"): Promise<WorkUnitView> {
  const name = validateUnitName(rawName, 300, "unit kerja");
  const nameKey = unitNameKey(name);
  const existing = await db().workUnit.findUnique({ where: { nameKey }, select: { name: true } });
  if (existing) throw new AppError("VALIDATION_FAILED", { message: "Periksa kembali isian.", fields: { name: `Unit kerja "${existing.name}" sudah ada di referensi.` } });
  try {
    const u = await db().$transaction(async (tx) => {
      const created = await tx.workUnit.create({ data: { name, nameKey, nameSearch: searchKey(name), source } });
      await recordAudit({ actorKind: "ADMIN", actorSessionId: actor.sessionId, action: "master.work_unit.create", entityType: "work_unit", entityId: created.id, changes: { name }, requestId: actor.requestId ?? null }, tx);
      return created;
    });
    return { id: u.id, name: u.name, isActive: u.isActive, source: u.source, version: u.version, personCount: 0 };
  } catch (err) {
    if (isUniqueViolation(err)) throw new AppError("VALIDATION_FAILED", { message: "Periksa kembali isian.", fields: { name: "Unit kerja dengan nama yang sama sudah ada." } });
    throw err;
  }
}

export async function updateWorkUnit(id: string, version: number, patch: { name?: string; isActive?: boolean }, actor: Actor): Promise<void> {
  const current = await db().workUnit.findUnique({ where: { id } });
  if (!current) throw new AppError("NOT_FOUND");
  if (current.version !== version) throw new AppError("VERSION_CONFLICT");
  const data: { name?: string; nameKey?: string; nameSearch?: string; isActive?: boolean } = {};
  const changes: Record<string, { from: string | number | boolean | null; to: string | number | boolean | null }> = {};
  if (patch.name !== undefined) {
    const name = validateUnitName(patch.name, 300, "unit kerja");
    const nameKey = unitNameKey(name);
    if (nameKey !== current.nameKey) {
      const clash = await db().workUnit.findUnique({ where: { nameKey }, select: { id: true, name: true } });
      if (clash && clash.id !== id) throw new AppError("VALIDATION_FAILED", { message: "Periksa kembali isian.", fields: { name: `Unit kerja "${clash.name}" sudah ada di referensi.` } });
    }
    if (name !== current.name) {
      Object.assign(data, { name, nameKey, nameSearch: searchKey(name) });
      changes.name = { from: current.name, to: name };
    }
  }
  if (patch.isActive !== undefined && patch.isActive !== current.isActive) {
    data.isActive = patch.isActive;
    changes.isActive = { from: current.isActive, to: patch.isActive };
  }
  if (Object.keys(data).length === 0) return;
  try {
    await db().$transaction(async (tx) => {
      const res = await tx.workUnit.updateMany({ where: { id, version }, data: { ...data, version: { increment: 1 } } });
      if (res.count !== 1) throw new AppError("VERSION_CONFLICT");
      const action = changes.name ? "master.work_unit.update" : data.isActive ? "master.work_unit.activate" : "master.work_unit.deactivate";
      await recordAudit({ actorKind: "ADMIN", actorSessionId: actor.sessionId, action, entityType: "work_unit", entityId: id, changes, requestId: actor.requestId ?? null }, tx);
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new AppError("VALIDATION_FAILED", { message: "Periksa kembali isian.", fields: { name: "Unit kerja dengan nama yang sama sudah ada." } });
    throw err;
  }
}

export async function deleteWorkUnit(id: string, version: number, actor: Actor): Promise<void> {
  try {
    await db().$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ version: number; name: string }>>`SELECT "version", "name" FROM "work_unit" WHERE "id" = ${id}::uuid FOR UPDATE`;
      const row = rows[0];
      if (!row) throw new AppError("NOT_FOUND");
      if (row.version !== version) throw new AppError("VERSION_CONFLICT");
      if ((await findReferences(tx, "work_unit", id)).length > 0) throw new AppError("IN_USE", { message: "Unit kerja masih dirujuk data pegawai sehingga tidak dapat dihapus. Nonaktifkan sebagai gantinya." });
      await tx.workUnit.delete({ where: { id } });
      await recordAudit({ actorKind: "ADMIN", actorSessionId: actor.sessionId, action: "master.work_unit.delete", entityType: "work_unit", entityId: id, changes: { name: row.name }, requestId: actor.requestId ?? null }, tx);
    });
  } catch (err) {
    if (isForeignKeyViolation(err)) throw new AppError("IN_USE", { message: "Unit kerja masih dirujuk data pegawai sehingga tidak dapat dihapus. Nonaktifkan sebagai gantinya." });
    throw err;
  }
}

// ── Master Unit Penyelenggara (DEC-060, DEC-097) ───────────────────────────

export type OrganizerView = { id: string; name: string; shortName: string | null; sortOrder: number; isActive: boolean; version: number; references: number };

export async function listOrganizers(opts: { q?: string | null; status?: "ACTIVE" | "INACTIVE" | null } = {}): Promise<OrganizerView[]> {
  const q = opts.q ? unitNameKey(opts.q) : "";
  const units = await db().organizerUnit.findMany({
    where: {
      ...(q ? { OR: [{ nameKey: { contains: q } }, { shortName: { contains: opts.q!.trim(), mode: "insensitive" } }] } : {}),
      ...(opts.status ? { isActive: opts.status === "ACTIVE" } : {}),
    },
    orderBy: [{ sortOrder: "asc" }, { nameKey: "asc" }],
    take: 500,
  });
  const out: OrganizerView[] = [];
  for (const u of units) {
    const refs = await findReferences(db(), "organizer_unit", u.id);
    out.push({ id: u.id, name: u.name, shortName: u.shortName, sortOrder: u.sortOrder, isActive: u.isActive, version: u.version, references: refs.reduce((a, r) => a + r.count, 0) });
  }
  return out;
}

/** Pilihan untuk kegiatan BARU (M3): hanya unit aktif. */
export async function activeOrganizerOptions() {
  return db().organizerUnit.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: "asc" }, { nameKey: "asc" }], select: { id: true, name: true, shortName: true } });
}

export type OrganizerInput = { name: string; shortName?: string | null; sortOrder?: number | null };

function validateOrganizer(input: OrganizerInput) {
  const name = validateUnitName(input.name, 200, "unit penyelenggara");
  const shortName = tidyText(input.shortName ?? "") || null;
  if (shortName && shortName.length > 30) throw new AppError("VALIDATION_FAILED", { message: "Periksa kembali isian.", fields: { shortName: "Singkatan maksimal 30 karakter." } });
  const sortOrder = input.sortOrder ?? 0;
  if (!Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 9999) throw new AppError("VALIDATION_FAILED", { message: "Periksa kembali isian.", fields: { sortOrder: "Urutan tampil berupa bilangan 0–9999." } });
  return { name, nameKey: unitNameKey(name), shortName, sortOrder };
}

export async function createOrganizer(input: OrganizerInput, actor: Actor): Promise<void> {
  const v = validateOrganizer(input);
  const clash = await db().organizerUnit.findUnique({ where: { nameKey: v.nameKey }, select: { name: true } });
  if (clash) throw new AppError("VALIDATION_FAILED", { message: "Periksa kembali isian.", fields: { name: `Unit penyelenggara "${clash.name}" sudah ada.` } });
  try {
    await db().$transaction(async (tx) => {
      const u = await tx.organizerUnit.create({ data: v });
      await recordAudit({ actorKind: "ADMIN", actorSessionId: actor.sessionId, action: "master.organizer.create", entityType: "organizer_unit", entityId: u.id, changes: { name: v.name, shortName: v.shortName, sortOrder: v.sortOrder }, requestId: actor.requestId ?? null }, tx);
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new AppError("VALIDATION_FAILED", { message: "Periksa kembali isian.", fields: { name: "Unit penyelenggara dengan nama yang sama sudah ada." } });
    throw err;
  }
}

/**
 * Ubah nama/singkatan/urutan/aktif. Nama penyelenggara pada PDF final tidak ikut berubah:
 * arsip final menyimpan byte PDF & snapshot nama (DEC-051; diterapkan penuh di M6).
 */
export async function updateOrganizer(id: string, version: number, input: Partial<OrganizerInput> & { isActive?: boolean }, actor: Actor): Promise<void> {
  const current = await db().organizerUnit.findUnique({ where: { id } });
  if (!current) throw new AppError("NOT_FOUND");
  if (current.version !== version) throw new AppError("VERSION_CONFLICT");
  const v = validateOrganizer({
    name: input.name ?? current.name,
    shortName: input.shortName === undefined ? current.shortName : input.shortName,
    sortOrder: input.sortOrder ?? current.sortOrder,
  });
  if (v.nameKey !== current.nameKey) {
    const clash = await db().organizerUnit.findUnique({ where: { nameKey: v.nameKey }, select: { id: true, name: true } });
    if (clash && clash.id !== id) throw new AppError("VALIDATION_FAILED", { message: "Periksa kembali isian.", fields: { name: `Unit penyelenggara "${clash.name}" sudah ada.` } });
  }
  const isActive = input.isActive ?? current.isActive;
  const changes: Record<string, { from: string | number | boolean | null; to: string | number | boolean | null }> = {};
  if (v.name !== current.name) changes.name = { from: current.name, to: v.name };
  if (v.shortName !== current.shortName) changes.shortName = { from: current.shortName, to: v.shortName };
  if (v.sortOrder !== current.sortOrder) changes.sortOrder = { from: current.sortOrder, to: v.sortOrder };
  if (isActive !== current.isActive) changes.isActive = { from: current.isActive, to: isActive };
  if (Object.keys(changes).length === 0) return;
  try {
    await db().$transaction(async (tx) => {
      const res = await tx.organizerUnit.updateMany({ where: { id, version }, data: { ...v, isActive, version: { increment: 1 } } });
      if (res.count !== 1) throw new AppError("VERSION_CONFLICT");
      const onlyStatus = Object.keys(changes).length === 1 && changes.isActive;
      const action = onlyStatus ? (isActive ? "master.organizer.activate" : "master.organizer.deactivate") : "master.organizer.update";
      await recordAudit({ actorKind: "ADMIN", actorSessionId: actor.sessionId, action, entityType: "organizer_unit", entityId: id, changes, requestId: actor.requestId ?? null }, tx);
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new AppError("VALIDATION_FAILED", { message: "Periksa kembali isian.", fields: { name: "Unit penyelenggara dengan nama yang sama sudah ada." } });
    throw err;
  }
}

export async function deleteOrganizer(id: string, version: number, actor: Actor): Promise<void> {
  try {
    await db().$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ version: number; name: string }>>`SELECT "version", "name" FROM "organizer_unit" WHERE "id" = ${id}::uuid FOR UPDATE`;
      const row = rows[0];
      if (!row) throw new AppError("NOT_FOUND");
      if (row.version !== version) throw new AppError("VERSION_CONFLICT");
      if ((await findReferences(tx, "organizer_unit", id)).length > 0) throw new AppError("IN_USE");
      await tx.organizerUnit.delete({ where: { id } });
      await recordAudit({ actorKind: "ADMIN", actorSessionId: actor.sessionId, action: "master.organizer.delete", entityType: "organizer_unit", entityId: id, changes: { name: row.name }, requestId: actor.requestId ?? null }, tx);
    });
  } catch (err) {
    if (isForeignKeyViolation(err)) throw new AppError("IN_USE");
    throw err;
  }
}
