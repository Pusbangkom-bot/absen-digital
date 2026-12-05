/**
 * M7 §9 — pengelolaan identitas peserta "Lainnya" (nonpelatihan). Resolusi MANUAL oleh admin:
 * - VERIFIED_EXTERNAL: identitas eksternal dinyatakan benar (tanpa master);
 * - LINKED_MASTER: ditautkan ke data master yang DIPILIH admin (kandidat ditampilkan, tidak digabung otomatis);
 * - PROMOTED_MASTER: dibuat data master EKSTERNAL baru lewat validasi master (deduplikasi NIP/nama M2);
 * - REOPENED: resolusi sebelumnya dibatalkan (kembali "Perlu verifikasi").
 * Resolusi = baris append-only `other_identity_resolution`. Snapshot roster, catatan & TTD, roster/penyebut/statistik
 * TIDAK berubah. Salah pengisian ditangani lewat Hapus Tanda Tangan + pengisian ulang sah (bukan memindah TTD).
 */
import { randomUUID } from "node:crypto";
import { createPerson } from "@/modules/master-data";
import { db } from "@/shared/db";
import { nameSortKey } from "@/shared/domain/administrative-sort";
import { maskNip } from "@/shared/domain/nip";
import { AppError } from "@/shared/errors";
import { assertLiveActivity, audit, requireReason, TX_OPTS, type Actor } from "./common";

export type OtherResolutionAction = "VERIFIED_EXTERNAL" | "LINKED_MASTER" | "PROMOTED_MASTER" | "REOPENED";
export type OtherCandidate = { personId: string; name: string; kind: "INTERNAL" | "EXTERNAL"; nipMasked: string | null; unit: string; match: "NIP" | "NAMA" };
export type OtherEntryView = {
  entryId: string;
  name: string;
  nipMasked: string | null;
  positionTitle: string;
  institution: string;
  flags: { masterMatch: boolean; possibleDuplicate: boolean };
  status: "PERLU_VERIFIKASI" | "TERVERIFIKASI";
  resolution: { action: OtherResolutionAction; personId: string | null; personName: string | null; reason: string; at: string } | null;
  history: Array<{ action: OtherResolutionAction; reason: string; at: string }>;
  activeRecords: number;
};

async function nonTraining(activityId: string) {
  await assertLiveActivity(db(), activityId);
  const a = await db().activity.findUniqueOrThrow({ where: { id: activityId }, select: { kind: true } });
  if (a.kind !== "NONPELATIHAN") throw new AppError("VALIDATION_FAILED", { message: "Peserta Lainnya hanya ada pada kegiatan nonpelatihan." });
}

export async function listOtherEntries(activityId: string): Promise<OtherEntryView[]> {
  await nonTraining(activityId);
  const entries = await db().rosterEntry.findMany({
    where: { activityId, origin: "LAINNYA" },
    orderBy: [{ nameSortKey: "asc" }, { id: "asc" }],
    select: { id: true, snapName: true, snapNip: true, snapPositionTitle: true, snapUnitName: true, otherMasterMatch: true, otherPossibleDup: true },
    take: 500,
  });
  const res = await db().otherIdentityResolution.findMany({ where: { activityId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
  const persons = await db().person.findMany({ where: { id: { in: res.map((r) => r.personId).filter((x): x is string => !!x) } }, select: { id: true, fullName: true } });
  const counts = await db().attendanceRecord.groupBy({ by: ["rosterEntryId"], where: { activityId, status: "ACTIVE", rosterEntryId: { in: entries.map((e) => e.id) } }, _count: { _all: true } });
  return entries.map((e) => {
    const mine = res.filter((r) => r.rosterEntryId === e.id);
    const last = mine[0];
    const current = last && last.action !== "REOPENED" ? last : null;
    return {
      entryId: e.id,
      name: e.snapName,
      nipMasked: maskNip(e.snapNip),
      positionTitle: e.snapPositionTitle,
      institution: e.snapUnitName,
      flags: { masterMatch: e.otherMasterMatch, possibleDuplicate: e.otherPossibleDup },
      status: current ? "TERVERIFIKASI" : "PERLU_VERIFIKASI",
      resolution: current ? { action: current.action as OtherResolutionAction, personId: current.personId, personName: persons.find((p) => p.id === current.personId)?.fullName ?? null, reason: current.reason, at: current.createdAt.toISOString() } : null,
      history: mine.map((r) => ({ action: r.action as OtherResolutionAction, reason: r.reason, at: r.createdAt.toISOString() })),
      activeRecords: counts.find((c) => c.rosterEntryId === e.id)?._count._all ?? 0,
    };
  });
}

/** Kandidat master (NIP sama persis, atau nama sama) — untuk dipilih MANUAL; tidak ada penggabungan otomatis. */
export async function otherCandidates(activityId: string, entryId: string): Promise<OtherCandidate[]> {
  await nonTraining(activityId);
  const e = await db().rosterEntry.findFirst({ where: { id: entryId, activityId, origin: "LAINNYA" }, select: { snapName: true, snapNip: true } });
  if (!e) throw new AppError("NOT_FOUND", { message: "Identitas Lainnya tidak ditemukan." });
  const byNip = e.snapNip ? await db().person.findMany({ where: { nip: e.snapNip }, select: { id: true, fullName: true, kind: true, nip: true, institution: true, workUnit: { select: { name: true } } }, take: 5 }) : [];
  const byName = await db().person.findMany({ where: { nameSortKey: nameSortKey(e.snapName), id: { notIn: byNip.map((p) => p.id) } }, select: { id: true, fullName: true, kind: true, nip: true, institution: true, workUnit: { select: { name: true } } }, take: 5 });
  return [...byNip.map((p) => ({ p, match: "NIP" as const })), ...byName.map((p) => ({ p, match: "NAMA" as const }))].map(({ p, match }) => ({
    personId: p.id,
    name: p.fullName,
    kind: p.kind,
    nipMasked: maskNip(p.nip),
    unit: p.workUnit?.name ?? p.institution ?? "-",
    match,
  }));
}

export async function resolveOther(
  activityId: string,
  entryId: string,
  input: { action: OtherResolutionAction; personId?: string | null; reason: string; confirmPossibleDuplicate?: boolean },
  actor: Actor,
): Promise<OtherEntryView> {
  await nonTraining(activityId);
  const why = requireReason(input.reason, "Alasan");
  const e = await db().rosterEntry.findFirst({ where: { id: entryId, activityId, origin: "LAINNYA" }, select: { id: true, snapName: true, snapNip: true, snapPositionTitle: true, snapUnitName: true } });
  if (!e) throw new AppError("NOT_FOUND", { message: "Identitas Lainnya tidak ditemukan." });
  let personId: string | null = null;
  if (input.action === "LINKED_MASTER") {
    if (!input.personId) throw new AppError("VALIDATION_FAILED", { message: "Pilih data master yang akan ditautkan." });
    const p = await db().person.findUnique({ where: { id: input.personId }, select: { id: true, nip: true } });
    if (!p) throw new AppError("NOT_FOUND", { message: "Data master tidak ditemukan." });
    // Konflik NIP: NIP keduanya terisi dan berbeda → tangani manual (tidak ditautkan).
    if (p.nip && e.snapNip && p.nip !== e.snapNip) throw new AppError("VALIDATION_FAILED", { message: "NIP pada data master berbeda dengan NIP yang diisi. Periksa secara manual; penautan dibatalkan." });
    personId = p.id;
  } else if (input.action === "PROMOTED_MASTER") {
    // Validasi & deduplikasi master M2 (NIP unik, kemungkinan duplikat nama wajib dikonfirmasi).
    const person = await createPerson("EXTERNAL", { name: e.snapName, nip: e.snapNip, positionTitle: e.snapPositionTitle, workUnitId: null, institution: e.snapUnitName, rank: null, positionLevelOverride: null, confirmPossibleDuplicate: !!input.confirmPossibleDuplicate }, actor);
    personId = person.id;
  }
  await db().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM "roster_entry" WHERE "id" = ${entryId}::uuid FOR UPDATE`;
    const last = await tx.otherIdentityResolution.findFirst({ where: { rosterEntryId: entryId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
    const resolved = !!last && last.action !== "REOPENED";
    if (input.action === "REOPENED" ? !resolved : resolved) throw new AppError("VALIDATION_FAILED", { message: resolved ? "Identitas sudah diverifikasi. Batalkan verifikasi terlebih dahulu bila perlu mengubah." : "Identitas belum diverifikasi." });
    await tx.otherIdentityResolution.create({ data: { id: randomUUID(), activityId, rosterEntryId: entryId, action: input.action, personId, reason: why, createdBySession: actor.sessionId } });
    await audit(tx, actor, { action: "activity.other.resolve", activityId, entityType: "roster_entry", entityId: entryId, reason: why, changes: { resolution: input.action, personId, nip: maskNip(e.snapNip) } });
  }, TX_OPTS);
  return (await listOtherEntries(activityId)).find((x) => x.entryId === entryId)!;
}
