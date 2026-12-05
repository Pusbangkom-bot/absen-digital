import { recordAudit } from "@/modules/audit";
import { db } from "@/shared/db";
import { administrativeSortKey, nameSortKey, type PersonKind, type PositionLevel } from "@/shared/domain/administrative-sort";
import { birthDateIsoFromNip, maskNip } from "@/shared/domain/nip";
import { AppError } from "@/shared/errors";
import { identityNameKey } from "../domain/import";
import { searchKey, validatePerson, type FieldErrors, type NormalizedPerson } from "../domain/identity";
import { POSITION_LEVELS, detectPositionLevel } from "../domain/position-level";
import { findReferences, isForeignKeyViolation, isUniqueViolation, queryPersonList, type PersonListRow, type Reference } from "../infrastructure/person-queries";

export type Actor = { sessionId: string | null; requestId?: string | null };

export const PAGE_SIZES = [25, 50, 100] as const;

export type PersonView = {
  id: string;
  kind: PersonKind;
  name: string;
  nip: string | null;
  positionTitle: string;
  workUnitId: string | null;
  workUnitName: string | null;
  institution: string | null;
  rankScheme: "PNS" | "PPPK" | null;
  rankGrade: string | null;
  positionLevel: PositionLevel;
  positionLevelSource: "AUTO" | "MANUAL";
  status: "ACTIVE" | "INACTIVE";
  version: number;
  updatedAt: string;
};

function toView(r: PersonListRow): PersonView {
  return {
    id: r.id,
    kind: r.kind,
    name: r.full_name,
    nip: r.nip,
    positionTitle: r.position_title,
    workUnitId: r.work_unit_id,
    workUnitName: r.work_unit_name,
    institution: r.institution,
    rankScheme: r.rank_scheme,
    rankGrade: r.rank_grade,
    positionLevel: r.position_level,
    positionLevelSource: r.position_level_source,
    status: r.status,
    version: r.version,
    updatedAt: r.updated_at.toISOString(),
  };
}

export type PersonListQuery = {
  kind: PersonKind;
  q?: string | null;
  status?: "ACTIVE" | "INACTIVE" | null;
  level?: PositionLevel | null;
  rank?: string | null;
  workUnitId?: string | null;
  sort?: "admin" | "name";
  page?: number;
  pageSize?: number;
};

export async function listPersons(query: PersonListQuery) {
  const pageSize = (PAGE_SIZES as readonly number[]).includes(query.pageSize ?? 25) ? (query.pageSize ?? 25) : 25;
  const search = query.q ? searchKey(query.q).slice(0, 100) : null;
  const level = query.level && POSITION_LEVELS.includes(query.level) ? query.level : null;
  const requestedPage = Math.max(1, Math.floor(query.page ?? 1));
  const run = (page: number) =>
    queryPersonList({
      kind: query.kind,
      search: search || null,
      status: query.status ?? null,
      level,
      rank: query.rank ?? null,
      workUnitId: query.workUnitId ?? null,
      sort: query.sort === "name" ? "name" : "admin",
      limit: pageSize,
      offset: (page - 1) * pageSize,
    });
  let page = requestedPage;
  let res = await run(page);
  const pageCount = Math.max(1, Math.ceil(res.total / pageSize));
  if (page > pageCount) {
    page = pageCount;
    res = await run(page);
  }
  return { items: res.rows.map(toView), total: res.total, page, pageSize, pageCount };
}

export async function getPerson(id: string): Promise<PersonView> {
  const p = await db().person.findUnique({ where: { id }, include: { workUnit: { select: { name: true } } } });
  if (!p) throw new AppError("NOT_FOUND");
  return {
    id: p.id,
    kind: p.kind,
    name: p.fullName,
    nip: p.nip,
    positionTitle: p.positionTitle,
    workUnitId: p.workUnitId,
    workUnitName: p.workUnit?.name ?? null,
    institution: p.institution,
    rankScheme: p.rankScheme,
    rankGrade: p.rankGrade,
    positionLevel: p.positionLevel,
    positionLevelSource: p.positionLevelSource,
    status: p.status,
    version: p.version,
    updatedAt: p.updatedAt.toISOString(),
  };
}

export async function personStats(kind: PersonKind) {
  const rows = await db().person.groupBy({ by: ["status", "rankScheme"], where: { kind }, _count: { _all: true } });
  const s = { total: 0, active: 0, inactive: 0, pns: 0, pppk: 0, noRank: 0 };
  for (const r of rows) {
    const n = r._count._all;
    s.total += n;
    if (r.status === "ACTIVE") s.active += n;
    else s.inactive += n;
    if (r.rankScheme === "PNS") s.pns += n;
    else if (r.rankScheme === "PPPK") s.pppk += n;
    else s.noRank += n;
  }
  return s;
}

/** Kolom turunan (dibentuk otomatis — admin tidak mengisinya). */
export function derivedColumns(kind: PersonKind, v: NormalizedPerson, id: string) {
  const sortable = {
    id,
    name: v.name,
    nip: v.nip,
    kind,
    positionTitle: v.positionTitle,
    positionLevel: v.positionLevel,
    rankGrade: v.rank?.grade ?? null,
    birthDate: v.birthDate,
  };
  return {
    // Unit kerja internal dicari lewat work_unit.name_search (join), sehingga ganti nama unit tidak menulis ulang person.
    searchText: searchKey([v.name, v.nip ?? "", v.positionTitle, kind === "EXTERNAL" ? (v.institution ?? "") : ""].join(" | ")),
    sortKey: administrativeSortKey(sortable),
    nameSortKey: nameSortKey(v.name),
    birthDate: v.birthDate ? new Date(`${v.birthDate}T00:00:00Z`) : null,
  };
}

export type PersonFormInput = {
  name: string;
  nip: string | null;
  positionTitle: string;
  workUnitId?: string | null;
  institution?: string | null;
  rank: string | null;
  positionLevelOverride?: PositionLevel | null;
  status?: "ACTIVE" | "INACTIVE";
  /** Konfirmasi admin untuk menyimpan meski ada kemungkinan ganda tanpa NIP. */
  confirmPossibleDuplicate?: boolean;
};

const KIND_LABEL: Record<PersonKind, string> = { INTERNAL: "Database Pegawai", EXTERNAL: "Database Eksternal" };

async function resolveUnit(kind: PersonKind, workUnitId: string | null | undefined, currentUnitId: string | null) {
  if (kind !== "INTERNAL") return { unit: null as null | { id: string; name: string }, errors: {} as FieldErrors };
  if (!workUnitId) return { unit: null, errors: { unit: "Unit Kerja wajib dipilih." } as FieldErrors };
  const unit = await db().workUnit.findUnique({ where: { id: workUnitId }, select: { id: true, name: true, isActive: true } });
  if (!unit) return { unit: null, errors: { unit: "Unit Kerja tidak ditemukan di referensi." } as FieldErrors };
  if (!unit.isActive && unit.id !== currentUnitId) return { unit: null, errors: { unit: "Unit Kerja berstatus nonaktif dan tidak dapat dipilih." } as FieldErrors };
  return { unit: { id: unit.id, name: unit.name }, errors: {} as FieldErrors };
}

async function validateInput(kind: PersonKind, input: PersonFormInput, current: { id: string; workUnitId: string | null } | null) {
  const { unit, errors: unitErrors } = await resolveUnit(kind, input.workUnitId, current?.workUnitId ?? null);
  const v = validatePerson({
    kind,
    name: input.name,
    nip: input.nip,
    positionTitle: input.positionTitle,
    unitName: kind === "INTERNAL" ? (unit?.name ?? (unitErrors.unit ? null : "")) : null,
    institution: input.institution ?? null,
    rank: input.rank,
    positionLevelOverride: input.positionLevelOverride ?? null,
  });
  const errors: FieldErrors = { ...(v.ok ? {} : v.errors) };
  if (unitErrors.unit) errors.unit = unitErrors.unit;
  if (!v.ok || Object.keys(errors).length > 0) throw new AppError("VALIDATION_FAILED", { message: "Periksa kembali isian yang ditandai.", fields: errors as Record<string, string> });
  const value = v.value;
  if (value.nip) {
    const owner = await db().person.findFirst({ where: { nip: value.nip }, select: { id: true, kind: true } });
    if (owner && owner.id !== current?.id) {
      throw new AppError("VALIDATION_FAILED", {
        message: "Periksa kembali isian yang ditandai.",
        fields: { nip: `NIP sudah terdaftar di ${KIND_LABEL[owner.kind]}. Satu NIP hanya untuk satu identitas.` },
      });
    }
  } else if (!input.confirmPossibleDuplicate) {
    const key = identityNameKey(value.name);
    // search_text diawali searchKey(nama); identityNameKey = searchKey tanpa karakter selain a-z0-9.
    const candidates = await db().$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "person"
      WHERE "kind" = ${kind}::"person_kind" AND "id" <> ${current?.id ?? "00000000-0000-0000-0000-000000000000"}::uuid
        AND regexp_replace(split_part("search_text", ' | ', 1), '[^a-z0-9]', '', 'g') = ${key}
      LIMIT 5`;
    if (candidates.length > 0) {
      throw new AppError("DUPLICATE", {
        message: `Sudah ada ${candidates.length} data dengan nama yang sama. Kecocokan nama bukan bukti orang yang sama — periksa terlebih dahulu, lalu konfirmasi bila memang orang berbeda.`,
      });
    }
  }
  return { value, unit };
}

function auditSnapshot(p: { fullName: string; nip: string | null; positionTitle: string; rankScheme: string | null; rankGrade: string | null; positionLevel: string; status: string; workUnitId: string | null; institution: string | null }) {
  return {
    name: p.fullName,
    nip: maskNip(p.nip),
    positionTitle: p.positionTitle,
    rank: p.rankGrade ? `${p.rankScheme}:${p.rankGrade}` : null,
    positionLevel: p.positionLevel,
    status: p.status,
    workUnitId: p.workUnitId,
    institution: p.institution,
  };
}

type JsonPrimitive = string | number | boolean | null;
function diff(before: Record<string, JsonPrimitive>, after: Record<string, JsonPrimitive>) {
  const out: Record<string, { from: JsonPrimitive; to: JsonPrimitive }> = {};
  for (const k of Object.keys(after)) if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) out[k] = { from: before[k] ?? null, to: after[k] ?? null };
  return out;
}

export async function createPerson(kind: PersonKind, input: PersonFormInput, actor: Actor): Promise<PersonView> {
  const { value, unit } = await validateInput(kind, input, null);
  const id = crypto.randomUUID();
  const derived = derivedColumns(kind, value, id);
  try {
    const created = await db().$transaction(async (tx) => {
      const p = await tx.person.create({
        data: {
          id,
          kind,
          fullName: value.name,
          nip: value.nip,
          positionTitle: value.positionTitle,
          workUnitId: unit?.id ?? null,
          institution: kind === "EXTERNAL" ? value.institution : null,
          rankScheme: value.rank?.scheme ?? null,
          rankGrade: value.rank?.grade ?? null,
          positionLevel: value.positionLevel,
          positionLevelSource: value.positionLevelSource,
          status: input.status ?? "ACTIVE",
          source: "MANUAL",
          ...derived,
        },
      });
      await recordAudit(
        { actorKind: "ADMIN", actorSessionId: actor.sessionId, action: "master.person.create", entityType: "person", entityId: p.id, changes: { kind, ...auditSnapshot(p) }, requestId: actor.requestId ?? null },
        tx,
      );
      return p;
    });
    return getPerson(created.id);
  } catch (err) {
    if (isUniqueViolation(err)) throw new AppError("VALIDATION_FAILED", { message: "Periksa kembali isian yang ditandai.", fields: { nip: "NIP sudah terdaftar. Satu NIP hanya untuk satu identitas." } });
    throw err;
  }
}

export async function updatePerson(id: string, version: number, input: PersonFormInput, actor: Actor): Promise<PersonView> {
  const current = await db().person.findUnique({ where: { id } });
  if (!current) throw new AppError("NOT_FOUND");
  if (current.version !== version) throw new AppError("VERSION_CONFLICT");
  const { value, unit } = await validateInput(current.kind, input, { id, workUnitId: current.workUnitId });
  const derived = derivedColumns(current.kind, value, id);
  try {
    await db().$transaction(async (tx) => {
      const res = await tx.person.updateMany({
        where: { id, version },
        data: {
          fullName: value.name,
          nip: value.nip,
          positionTitle: value.positionTitle,
          workUnitId: unit?.id ?? null,
          institution: current.kind === "EXTERNAL" ? value.institution : null,
          rankScheme: value.rank?.scheme ?? null,
          rankGrade: value.rank?.grade ?? null,
          positionLevel: value.positionLevel,
          positionLevelSource: value.positionLevelSource,
          ...(input.status ? { status: input.status } : {}),
          ...derived,
          version: { increment: 1 },
        },
      });
      if (res.count !== 1) throw new AppError("VERSION_CONFLICT");
      const after = await tx.person.findUniqueOrThrow({ where: { id } });
      const changes = diff(auditSnapshot(current), auditSnapshot(after));
      if (Object.keys(changes).length > 0) {
        await recordAudit({ actorKind: "ADMIN", actorSessionId: actor.sessionId, action: "master.person.update", entityType: "person", entityId: id, changes, requestId: actor.requestId ?? null }, tx);
      }
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new AppError("VALIDATION_FAILED", { message: "Periksa kembali isian yang ditandai.", fields: { nip: "NIP sudah terdaftar. Satu NIP hanya untuk satu identitas." } });
    throw err;
  }
  return getPerson(id);
}

export async function setPersonStatus(id: string, version: number, status: "ACTIVE" | "INACTIVE", reason: string | null, actor: Actor): Promise<PersonView> {
  await db().$transaction(async (tx) => {
    const res = await tx.person.updateMany({ where: { id, version }, data: { status, version: { increment: 1 } } });
    if (res.count !== 1) {
      const exists = await tx.person.count({ where: { id } });
      throw new AppError(exists ? "VERSION_CONFLICT" : "NOT_FOUND");
    }
    await recordAudit(
      {
        actorKind: "ADMIN",
        actorSessionId: actor.sessionId,
        action: status === "ACTIVE" ? "master.person.activate" : "master.person.deactivate",
        entityType: "person",
        entityId: id,
        ...(reason ? { reason: reason.slice(0, 500) } : {}),
        changes: { status },
        requestId: actor.requestId ?? null,
      },
      tx,
    );
  });
  return getPerson(id);
}

export async function personUsage(id: string): Promise<{ references: Reference[]; deletable: boolean }> {
  const exists = await db().person.count({ where: { id } });
  if (!exists) throw new AppError("NOT_FOUND");
  const references = await findReferences(db(), "person", id);
  return { references, deletable: references.length === 0 };
}

/**
 * Hapus permanen HANYA untuk data yang belum pernah dirujuk (DEC-100): pemeriksaan referensi
 * di server, diulang di dalam transaksi dengan baris terkunci, FK RESTRICT sebagai pengaman akhir, dan audit.
 */
export async function deletePerson(id: string, version: number, actor: Actor): Promise<void> {
  try {
    await db().$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string; version: number; kind: PersonKind; full_name: string; nip: string | null }>>`
        SELECT "id", "version", "kind", "full_name", "nip" FROM "person" WHERE "id" = ${id}::uuid FOR UPDATE`;
      const row = locked[0];
      if (!row) throw new AppError("NOT_FOUND");
      if (row.version !== version) throw new AppError("VERSION_CONFLICT");
      const refs = await findReferences(tx, "person", id);
      if (refs.length > 0) throw new AppError("IN_USE");
      await tx.person.delete({ where: { id } });
      await recordAudit(
        {
          actorKind: "ADMIN",
          actorSessionId: actor.sessionId,
          action: "master.person.delete",
          entityType: "person",
          entityId: id,
          changes: { kind: row.kind, name: row.full_name, nip: maskNip(row.nip) },
          requestId: actor.requestId ?? null,
        },
        tx,
      );
    });
  } catch (err) {
    if (isForeignKeyViolation(err)) throw new AppError("IN_USE");
    throw err;
  }
}

export type RecomputeSummary = { scanned: number; updated: number; levelChanged: number; sortKeyChanged: number };

/**
 * Menghitung ulang kolom TURUNAN seluruh person dengan fungsi domain yang sama dengan input/impor
 * (setelah aturan berubah — mis. SORT_KEY_VERSION 2 pada closeout M2):
 *  - `position_level` hanya untuk sumber AUTO (koreksi MANUAL admin tidak pernah ditimpa);
 *  - `sort_key`, `name_sort_key`, `birth_date` (dari NIP berstruktur 18 digit saja).
 * Identitas (nama, NIP, jabatan, unit, golongan, status) TIDAK diubah; `version` tidak dinaikkan karena
 * tidak ada perubahan isian admin. Idempoten; satu entri audit ringkasan (agregat, tanpa NIP).
 */
export async function recomputeDerivedColumns(actor: Actor & { kind?: "ADMIN" | "SYSTEM" } = { sessionId: null }): Promise<RecomputeSummary> {
  return db().$transaction(
    async (tx) => {
      await tx.$executeRaw`LOCK TABLE "person" IN SHARE ROW EXCLUSIVE MODE`;
      const rows = await tx.person.findMany({
        select: { id: true, kind: true, fullName: true, nip: true, positionTitle: true, rankGrade: true, positionLevel: true, positionLevelSource: true, sortKey: true, nameSortKey: true, birthDate: true },
        orderBy: { id: "asc" },
      });
      const summary: RecomputeSummary = { scanned: rows.length, updated: 0, levelChanged: 0, sortKeyChanged: 0 };
      for (const r of rows) {
        const level = r.positionLevelSource === "AUTO" ? detectPositionLevel(r.positionTitle).level : r.positionLevel;
        const birthIso = birthDateIsoFromNip(r.nip);
        const sortKey = administrativeSortKey({ id: r.id, name: r.fullName, nip: r.nip, kind: r.kind, positionTitle: r.positionTitle, positionLevel: level, rankGrade: r.rankGrade, birthDate: birthIso });
        const nameKey = nameSortKey(r.fullName);
        const birthDate = birthIso ? new Date(`${birthIso}T00:00:00Z`) : null;
        const birthSame = (r.birthDate?.getTime() ?? null) === (birthDate?.getTime() ?? null);
        if (level === r.positionLevel && sortKey === r.sortKey && nameKey === r.nameSortKey && birthSame) continue;
        await tx.person.update({ where: { id: r.id }, data: { positionLevel: level, sortKey, nameSortKey: nameKey, birthDate } });
        summary.updated++;
        if (level !== r.positionLevel) summary.levelChanged++;
        if (sortKey !== r.sortKey) summary.sortKeyChanged++;
      }
      await recordAudit(
        { actorKind: actor.kind ?? "SYSTEM", actorSessionId: actor.sessionId, action: "master.person.recompute_derived", entityType: "person", changes: { ...summary }, requestId: actor.requestId ?? null },
        tx,
      );
      return summary;
    },
    { timeout: 120_000, maxWait: 10_000 },
  );
}
