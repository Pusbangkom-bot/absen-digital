/**
 * Integrasi M7 — pengisian ulang individual (grant), Otorisasi Uji Coba Lama via UI (bukti PO), Lainnya, retensi JRA,
 * Riwayat Aktivitas, label/KPI uji coba. DATA SINTETIS (DB uji).
 */
import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { listOtherEntries, otherCandidates, resolveOther, setGatePolicy } from "@/modules/activities";
import { correctionState, createGrant, listGrants, publicState, revokeGrant, submitAttendance, submitCorrection, voidAttendanceRecord } from "@/modules/attendance";
import { activityLog, retentionOverview, saveRetentionPolicy, setHold, holdStatus } from "@/modules/governance";
import { db } from "@/shared/db";
import { AppError } from "@/shared/errors";
import { actor, buildNonTraining, buildTraining, signatureDataUrl, wipeAll } from "../support/attendance-fixtures";

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    if (err instanceof AppError) return err.code;
    throw err;
  }
  return "OK";
}
const wib = (d: number) => new Date(Date.now() + 7 * 3600_000 + d * 86_400_000).toISOString().slice(0, 10);
let seed = 9700;
const tokenOf = (link: string) => new URL(link).pathname.split("/").pop()!;
const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));

/** Pelatihan kemarin; sesi tertutup; p1 bertanda tangan pada s1 lalu dibatalkan. */
async function voidedTraining() {
  const b = await buildTraining({
    name: "Pelatihan Koreksi Sintetis",
    start: wib(-1),
    end: wib(-1),
    participants: [{ key: "p1", name: "Peserta Koreksi Satu" }, { key: "p2", name: "Peserta Koreksi Dua" }],
    teachers: [{ key: "g1", name: "Pengajar Koreksi" }],
    sessions: [{ key: "s1", date: wib(-1), start: "08:00", end: "10:00", title: "Mapel Koreksi", teachers: ["g1"] }],
    forceOpen: true,
  });
  await submitAttendance({ token: b.tokens.PESERTA!, sessionId: b.sessions.s1!, entryId: b.entries.p1!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
  await submitAttendance({ token: b.tokens.PESERTA!, sessionId: b.sessions.s1!, entryId: b.entries.p2!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
  for (const f of ["PESERTA", "PENGAJAR"]) await setGatePolicy(b.id, b.sessions.s1!, b.formIds[f]!, { mode: "IKUTI_JADWAL" }, actor);
  const rec = await db().attendanceRecord.findFirstOrThrow({ where: { activityId: b.id, rosterEntryId: b.entries.p1! } });
  await voidAttendanceRecord(b.id, { recordId: rec.id, reasonCode: "SALAH_SESI" }, actor);
  return { ...b, voidedId: rec.id };
}

beforeEach(async () => {
  await wipeAll();
  await db().poAuthorizationCredential.deleteMany({});
  await db().rateLimitBucket.deleteMany({});
});
afterAll(async () => {
  await wipeAll();
  await db().poAuthorizationCredential.deleteMany({});
  await db().adminSession.deleteMany({});
  await db().adminAccount.deleteMany({});
  await db().$disconnect();
});

describe("Pengisian ulang individual (grant)", () => {
  it("hanya setelah pembatalan; sasaran persis tanpa membuka sesi umum; TTD baru; satu pemakaian; catatan baru menaut grant; token hanya digest", async () => {
    const b = await voidedTraining();
    const input = { formType: "PESERTA", sessionId: b.sessions.s1!, rosterEntryId: b.entries.p1!, reason: "Salah sesi, isi ulang", validHours: 24 };
    // p2 masih aktif → tidak boleh; p1 dibatalkan → boleh.
    expect(await code(createGrant(b.id, { ...input, rosterEntryId: b.entries.p2! }, actor))).toBe("ALREADY_SIGNED");
    // TD-M7-03 (keputusan PO): hanya 1, 6, 12, 24 jam.
    for (const h of [200, 168, 72, 4, 0.5, 25, 0]) expect(await code(createGrant(b.id, { ...input, validHours: h }, actor))).toBe("VALIDATION_FAILED");
    const { grant, link } = await createGrant(b.id, input, actor);
    expect(link).toMatch(/\/k\/[A-Za-z0-9_-]{43}$/);
    const token = tokenOf(link);
    const row = await db().correctionGrant.findUniqueOrThrow({ where: { id: grant.id } });
    expect(row.tokenSha256).toBe(createHash("sha256").update(token).digest("hex"));
    expect(json(await db().auditLog.findMany({ where: { activityId: b.id } }))).not.toContain(token);
    // Sesi umum tetap tertutup.
    expect((await publicState(b.tokens.PESERTA!)).status).toBe("DITUTUP");
    expect(await code(submitAttendance({ token: b.tokens.PESERTA!, sessionId: b.sessions.s1!, entryId: b.entries.p1!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) }))).toBe("SESSION_NOT_OPEN");
    const st = await correctionState(token);
    expect(st).toMatchObject({ status: "AKTIF", person: { name: "Peserta Koreksi Satu" }, formType: "PESERTA" });
    const key = randomUUID();
    const sig = signatureDataUrl(seed++);
    const r1 = await submitCorrection({ token, idempotencyKey: key, signature: sig });
    expect(r1.replayed).toBe(false);
    // Kirim ulang identik → kuitansi awal; kunci baru → grant sudah terpakai.
    expect((await submitCorrection({ token, idempotencyKey: key, signature: sig })).replayed).toBe(true);
    expect(await code(submitCorrection({ token, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) }))).toBe("GRANT_UNAVAILABLE");
    const recs = await db().attendanceRecord.findMany({ where: { activityId: b.id, rosterEntryId: b.entries.p1! }, orderBy: { recordedAt: "asc" } });
    expect(recs.map((r) => r.status)).toEqual(["VOIDED", "ACTIVE"]);
    expect(recs[1]!.correctionGrantId).toBe(grant.id);
    expect(recs[1]!.signatureId).not.toBe(recs[0]!.signatureId);
    expect((await listGrants(b.id))[0]!.status).toBe("TERPAKAI");
    expect((await correctionState(token)).status).toBe("TERPAKAI");
    expect(await code(correctionState("x".repeat(43)))).toBe("GRANT_UNAVAILABLE");
  });

  it("cabut vs pakai, kedaluwarsa, balapan dua kiriman (hanya satu berhasil), grant memblokir finalisasi", async () => {
    const b = await voidedTraining();
    const input = { formType: "PESERTA", sessionId: b.sessions.s1!, rosterEntryId: b.entries.p1!, reason: "Koreksi", validHours: 1 };
    const g1 = await createGrant(b.id, input, actor);
    const { finalizationReadiness } = await import("@/modules/activities");
    expect((await finalizationReadiness(b.id)).blockers.map((x) => x.code)).toContain("GRANT");
    await revokeGrant(b.id, g1.grant.id, "Salah orang", actor);
    expect(await code(submitCorrection({ token: tokenOf(g1.link), idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) }))).toBe("GRANT_UNAVAILABLE");
    expect((await correctionState(tokenOf(g1.link))).status).toBe("DICABUT");
    // Kedaluwarsa (dimundurkan langsung di DB uji melalui grant baru dengan masa berlaku lewat).
    const g2 = await createGrant(b.id, input, actor);
    await db().$executeRaw`ALTER TABLE "correction_grant" DISABLE TRIGGER "correction_grant_guard"`;
    await db().$executeRaw`UPDATE "correction_grant" SET "created_at" = now() - interval '2 hours', "valid_until" = now() - interval '1 hour' WHERE "id" = ${g2.grant.id}::uuid`;
    await db().$executeRaw`ALTER TABLE "correction_grant" ENABLE TRIGGER "correction_grant_guard"`;
    expect((await correctionState(tokenOf(g2.link))).status).toBe("KEDALUWARSA");
    expect(await code(submitCorrection({ token: tokenOf(g2.link), idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) }))).toBe("GRANT_UNAVAILABLE");
    // Grant baru menggantikan yang kedaluwarsa (ditutup otomatis); balapan dua kiriman.
    const g3 = await createGrant(b.id, input, actor);
    expect((await db().correctionGrant.findUniqueOrThrow({ where: { id: g2.grant.id } })).revokedReason).toMatch(/Kedaluwarsa/);
    const outs = await Promise.all([1, 2, 3].map(() => code(submitCorrection({ token: tokenOf(g3.link), idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) }))));
    expect(outs.filter((o) => o === "OK")).toHaveLength(1);
    expect(await db().attendanceRecord.count({ where: { activityId: b.id, rosterEntryId: b.entries.p1!, status: "ACTIVE" } })).toBe(1);
    // DB: grant tidak dapat diubah selain cabut/pakai sekali.
    await expect(db().$executeRaw`UPDATE "correction_grant" SET "reason" = 'ubah' WHERE "id" = ${g3.grant.id}::uuid`).rejects.toThrow(/correction_grant/);
  });
});

describe("Lainnya, retensi, Riwayat Aktivitas", () => {
  it("Lainnya: kandidat NIP/nama tanpa gabung otomatis; verifikasi/tautkan/promosi append-only; snapshot & TTD tetap; konflik NIP ditolak", async () => {
    const n = await buildNonTraining({ name: "Rapat Lainnya", start: wib(0), end: wib(0), mode: "SEKALI", participants: [{ key: "u", name: "Terdaftar" }], allowOther: true, forceOpen: true });
    const sid = Object.values(n.sessions)[0]!;
    await submitAttendance({ token: n.tokens.UMUM!, sessionId: sid, other: { name: "Tamu Sintetis Satu", nip: null, positionTitle: "Narasumber", institution: "Instansi Fiktif" }, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
    const [e] = await listOtherEntries(n.id);
    expect(e!.status).toBe("PERLU_VERIFIKASI");
    const snap0 = await db().rosterEntry.findUniqueOrThrow({ where: { id: e!.entryId } });
    const rec0 = await db().attendanceRecord.findFirstOrThrow({ where: { rosterEntryId: e!.entryId } });
    expect(await otherCandidates(n.id, e!.entryId)).toEqual([]);
    const v = await resolveOther(n.id, e!.entryId, { action: "PROMOTED_MASTER", reason: "Narasumber tetap" }, actor);
    expect(v.status).toBe("TERVERIFIKASI");
    expect(v.resolution?.personName).toBe("Tamu Sintetis Satu");
    expect(await code(resolveOther(n.id, e!.entryId, { action: "VERIFIED_EXTERNAL", reason: "Ulang" }, actor))).toBe("VALIDATION_FAILED");
    await resolveOther(n.id, e!.entryId, { action: "REOPENED", reason: "Periksa ulang" }, actor);
    const cands = await otherCandidates(n.id, e!.entryId);
    expect(cands.map((c) => c.match)).toEqual(["NAMA"]);
    await resolveOther(n.id, e!.entryId, { action: "LINKED_MASTER", personId: cands[0]!.personId, reason: "Tautkan" }, actor);
    const snap1 = await db().rosterEntry.findUniqueOrThrow({ where: { id: e!.entryId } });
    expect([snap1.snapName, snap1.origin, snap1.version, snap1.personId]).toEqual([snap0.snapName, "LAINNYA", snap0.version, snap0.personId]);
    expect((await db().attendanceRecord.findUniqueOrThrow({ where: { id: rec0.id } })).integritySha256).toEqual(rec0.integritySha256);
    expect(await db().otherIdentityResolution.count({ where: { rosterEntryId: e!.entryId } })).toBe(3);
    await expect(db().$executeRaw`DELETE FROM "other_identity_resolution"`).rejects.toThrow(/immutable/);
  });

  it("retensi: belum ditetapkan tanpa default; terverifikasi wajib lengkap; versi append-only; hold; tidak ada pemusnahan otomatis", async () => {
    const r0 = await retentionOverview();
    expect([r0.current, r0.autoDestruction]).toEqual([null, false]);
    const draft = { classificationCode: null, classificationName: null, legalBasis: null, retentionTrigger: null, activePeriod: null, inactivePeriod: null, finalDisposition: "BELUM_DITETAPKAN" as const, verificationStatus: "TERVERIFIKASI" as const, notes: null, reason: "Uji lengkap" };
    expect(await code(saveRetentionPolicy(draft, actor))).toBe("VALIDATION_FAILED");
    const r1 = await saveRetentionPolicy({ ...draft, verificationStatus: "DRAF", classificationCode: "KP.00 (sintetis)", reason: "Draf awal" }, actor);
    expect(r1.current).toMatchObject({ versionNo: 1, verificationStatus: "DRAF", activePeriod: null });
    await expect(db().$executeRaw`UPDATE "retention_policy_version" SET "notes" = 'x'`).rejects.toThrow(/immutable/);
    const n = await buildNonTraining({ name: "Hold", start: wib(0), end: wib(0), mode: "SEKALI", participants: [{ key: "u", name: "U" }] });
    await setHold(n.id, true, "Pemeriksaan", actor);
    expect((await holdStatus(n.id)).held).toBe(true);
    expect(await code(setHold(n.id, true, "Ulang", actor))).toBe("VALIDATION_FAILED");
    expect((await retentionOverview()).heldActivities).toBe(1);
  });

  it("Riwayat Aktivitas: filter kelompok/hasil; redaksi (tanpa NIP/rahasia/token); pelaku = sesi admin, bukan nama", async () => {
    const b = await voidedTraining();
    await createGrant(b.id, { formType: "PESERTA", sessionId: b.sessions.s1!, rosterEntryId: b.entries.p1!, reason: "Koreksi", validHours: 6 }, { sessionId: "22222222-2222-4222-8222-222222222222", requestId: null });
    const log = await activityLog({ group: "KOREKSI" });
    expect(log.rows.map((r) => r.label)).toEqual(expect.arrayContaining(["Akses pengisian ulang dibuat", "Tanda tangan dihapus"]));
    const row = log.rows.find((r) => r.label === "Akses pengisian ulang dibuat")!;
    expect(row.sessionRef).toBe("Sesi …222222");
    expect(row.actor).toBe("Administrator");
    expect(JSON.stringify(log)).not.toMatch(/\d{18}|data:image|token/i);
    expect((await activityLog({ group: "KOREKSI", outcome: "GAGAL" })).total).toBe(0);
  });
});
