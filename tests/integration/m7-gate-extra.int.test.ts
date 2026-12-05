/**
 * Integrasi M7 (lanjutan validasi final) — celah yang diminta instruksi kelanjutan M7 §3/§5 dan belum diuji eksplisit:
 *  - permintaan finalisasi ganda (requestKey sama = job sama; dua permintaan bersamaan = satu job),
 *  - kegagalan PENYIMPANAN: byte staging rusak sebelum verifikasi, dan commit arsip gagal di DB → tanpa versi parsial,
 *  - grant: membuka halaman tidak mengonsumsi; manipulasi identitas lewat badan API ditolak; grant vs FINAL/legacy.
 * DATA SINTETIS (DB uji). Expected result tidak diturunkan.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { finalizationReadiness, getActivity, reopenActivity, setGatePolicy } from "@/modules/activities";
import { latestFinalizationJob, requestFinalization, runFinalizationOnce } from "@/modules/archive";
import { correctionState, createGrant, listGrants, submitAttendance, voidAttendanceRecord } from "@/modules/attendance";
import { db } from "@/shared/db";
import { AppError } from "@/shared/errors";
import { POST as correctionPOST } from "@/app/api/public/correction/route";
import { actor, buildTraining, signatureDataUrl, wipeAll } from "../support/attendance-fixtures";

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
let seed = 12_100;
const version = async (id: string) => (await getActivity(id)).version;
const tokenOf = (link: string) => new URL(link).pathname.split("/").pop()!;
const finalize = async (id: string, key = randomUUID()) => requestFinalization(id, { version: await version(id), reason: "Kegiatan selesai", confirm: "FINAL", requestKey: key }, actor);

/** Pelatihan kemarin (1 sesi, 2 peserta, 1 pengajar); p1 & p2 bertanda tangan; gate kembali mengikuti jadwal. */
async function past() {
  const b = await buildTraining({
    name: "Pelatihan Gate Tambahan Sintetis",
    start: wib(-1),
    end: wib(-1),
    participants: [{ key: "p1", name: "Peserta Tambahan Satu" }, { key: "p2", name: "Peserta Tambahan Dua" }],
    teachers: [{ key: "g1", name: "Pengajar Tambahan" }],
    sessions: [{ key: "s1", date: wib(-1), start: "08:00", end: "10:00", title: "Mapel Tambahan", teachers: ["g1"] }],
    forceOpen: true,
  });
  for (const e of ["p1", "p2"]) await submitAttendance({ token: b.tokens.PESERTA!, sessionId: b.sessions.s1!, entryId: b.entries[e]!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
  for (const f of ["PESERTA", "PENGAJAR"]) await setGatePolicy(b.id, b.sessions.s1!, b.formIds[f]!, { mode: "IKUTI_JADWAL" }, actor);
  return b;
}

beforeEach(async () => {
  await wipeAll();
  await db().poAuthorizationCredential.deleteMany({});
  await db().rateLimitBucket.deleteMany({});
});
afterAll(async () => {
  await db().$executeRawUnsafe(`DROP TRIGGER IF EXISTS "m7_test_fail_blob" ON "document_archive_blob"`);
  await db().$executeRawUnsafe(`DROP FUNCTION IF EXISTS "m7_test_fail_blob"()`);
  await wipeAll();
  await db().poAuthorizationCredential.deleteMany({});
  await db().$disconnect();
});

describe("Finalisasi — permintaan ganda & kegagalan penyimpanan", () => {
  it("requestKey sama → job sama (klik ganda); dua permintaan bersamaan berbeda kunci → tepat satu job aktif", async () => {
    const b = await past();
    const key = randomUUID();
    const v = await version(b.id);
    const req = () => requestFinalization(b.id, { version: v, reason: "Selesai", confirm: "FINAL", requestKey: key }, actor);
    const [j1, j2] = await Promise.all([req(), req()]);
    expect(j1.id).toBe(j2.id);
    expect(await db().finalizationJob.count({ where: { activityId: b.id } })).toBe(1);

    const c = await past();
    const vc = await version(c.id);
    const outs = await Promise.all([1, 2, 3].map(() => code(requestFinalization(c.id, { version: vc, reason: "Selesai", confirm: "FINAL", requestKey: randomUUID() }, actor))));
    expect(outs.filter((o) => o === "OK")).toHaveLength(1);
    expect(outs.filter((o) => o !== "OK").every((o) => o === "FINALIZATION_IN_PROGRESS" || o === "VERSION_CONFLICT")).toBe(true);
    expect(await db().finalizationJob.count({ where: { activityId: c.id, status: { in: ["QUEUED", "RUNNING", "VERIFYING"] } } })).toBe(1);
  });

  it("byte staging rusak sebelum verifikasi → FAILED (VERIFY_FAILED); tidak ada arsip; staging bersih; kegiatan tetap terpublikasi", async () => {
    const b = await past();
    const job = await finalize(b.id);
    const out = await runFinalizationOnce("r-verify", {
      afterDocument: async (n) => {
        // Simulasi kerusakan media penyimpanan sementara: byte dokumen terakhir berubah setelah hash dicatat.
        if (n === 4) await db().$executeRaw`UPDATE "finalization_staging" SET "pdf" = "pdf" || '\\x00'::bytea WHERE "job_id" = ${job.id}::uuid AND "kind" = 'PENGAJAR' AND "orientation" = 'landscape'`;
      },
    });
    expect(out?.outcome).toBe("FAILED");
    const j = await db().finalizationJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(j.errorCode).toBe("VERIFY_FAILED");
    expect(await db().documentArchiveVersion.count({ where: { activityId: b.id } })).toBe(0);
    expect(await db().documentArchive.count({ where: { activityId: b.id } })).toBe(0);
    expect(await db().finalizationStaging.count()).toBe(0);
    expect((await getActivity(b.id)).status).toBe("DIPUBLIKASIKAN");
    // Tidak ada progres palsu: docs_done = dokumen yang benar-benar dirender (4), status gagal.
    expect(j.docsDone).toBe(4);
  });

  it("commit arsip gagal di DB (penulisan blob ditolak) → transaksi batal utuh: tanpa versi/metadata/FINAL; retry sukses v1", async () => {
    const b = await past();
    const job = await finalize(b.id);
    try {
      const out = await runFinalizationOnce("r-store", {
        afterDocument: async (n) => {
          if (n !== 4) return;
          await db().$executeRawUnsafe(`CREATE OR REPLACE FUNCTION "m7_test_fail_blob"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'simulasi penyimpanan penuh'; END $$`);
          await db().$executeRawUnsafe(`CREATE TRIGGER "m7_test_fail_blob" BEFORE INSERT ON "document_archive_blob" FOR EACH ROW EXECUTE FUNCTION "m7_test_fail_blob"()`);
        },
      });
      expect(out?.outcome).toBe("FAILED");
    } finally {
      await db().$executeRawUnsafe(`DROP TRIGGER IF EXISTS "m7_test_fail_blob" ON "document_archive_blob"`);
      await db().$executeRawUnsafe(`DROP FUNCTION IF EXISTS "m7_test_fail_blob"()`);
    }
    const j = await latestFinalizationJob(b.id);
    expect(j?.status).toBe("FAILED");
    expect(j?.errorMessage).toMatch(/Tidak ada arsip final parsial/);
    expect(await db().documentArchiveVersion.count({ where: { activityId: b.id } })).toBe(0);
    expect(await db().documentArchive.count({ where: { activityId: b.id } })).toBe(0);
    expect(await db().documentArchiveBlob.count()).toBe(0);
    expect(await db().finalizationStaging.count({ where: { jobId: job.id } })).toBe(0);
    const a = await getActivity(b.id);
    expect(a.status).toBe("DIPUBLIKASIKAN");
    expect((await db().activity.findUniqueOrThrow({ where: { id: b.id } })).finalVersionNo).toBeNull();
    expect((await db().auditLog.findMany({ where: { activityId: b.id, action: "activity.finalize.failed" } })).length).toBe(1);
    // Retry aman setelah penyimpanan pulih.
    await finalize(b.id);
    expect((await runFinalizationOnce("r-retry"))?.outcome).toBe("SUCCEEDED");
    expect((await getActivity(b.id)).status).toBe("FINAL");
    expect(await db().documentArchive.count({ where: { activityId: b.id } })).toBe(4);
  });
});

describe("Pengisian ulang — halaman dibuka, manipulasi identitas, status kegiatan", () => {
  async function voided() {
    const b = await past();
    const rec = await db().attendanceRecord.findFirstOrThrow({ where: { activityId: b.id, rosterEntryId: b.entries.p1! } });
    await voidAttendanceRecord(b.id, { recordId: rec.id, reasonCode: "SALAH_SESI" }, actor);
    return b;
  }
  const base = process.env.APP_BASE_URL ?? "http://localhost:3100";
  const post = (body: unknown) =>
    correctionPOST(new Request(new URL("/api/public/correction", base), { method: "POST", headers: new Headers({ origin: new URL(base).origin, "content-type": "application/json", "x-forwarded-for": "10.77.0.1" }), body: JSON.stringify(body) }));

  it("membuka halaman (state berulang) tidak mengonsumsi grant; badan berisi entri/sesi lain ditolak (strict); token salah tidak membocorkan", async () => {
    const b = await voided();
    const { grant, link } = await createGrant(b.id, { formType: "PESERTA", sessionId: b.sessions.s1!, rosterEntryId: b.entries.p1!, reason: "Isi ulang", validHours: 1 }, actor);
    const token = tokenOf(link);
    for (let i = 0; i < 3; i++) expect((await correctionState(token)).status).toBe("AKTIF");
    const viaRoute = await post({ action: "state", token });
    expect(viaRoute.status).toBe(200);
    expect(viaRoute.headers.get("cache-control")).toContain("no-store");
    const g = await db().correctionGrant.findUniqueOrThrow({ where: { id: grant.id } });
    expect([g.usedAt, g.usedRecordId]).toEqual([null, null]);
    expect((await listGrants(b.id))[0]!.status).toBe("AKTIF");
    // Manipulasi identitas: mencoba menyisipkan entri p2 / sesi lain / form lain → skema strict menolak (400/422), tanpa catatan baru.
    const sig = signatureDataUrl(seed++);
    for (const extra of [{ entryId: b.entries.p2! }, { sessionId: randomUUID() }, { formType: "PENGAJAR" }, { rosterEntryId: b.entries.p2! }]) {
      const r = await post({ action: "submit", token, idempotencyKey: randomUUID(), signature: sig, ...extra });
      expect([400, 422]).toContain(r.status);
    }
    expect(await db().attendanceRecord.count({ where: { activityId: b.id, status: "ACTIVE", rosterEntryId: b.entries.p2! } })).toBe(1);
    expect(await db().attendanceRecord.count({ where: { activityId: b.id, status: "ACTIVE", rosterEntryId: b.entries.p1! } })).toBe(0);
    // Pengiriman sah hanya mencatat sasaran grant (p1, s1, PESERTA).
    const ok = await post({ action: "submit", token, idempotencyKey: randomUUID(), signature: sig });
    expect(ok.status).toBe(201);
    const recs = await db().attendanceRecord.findMany({ where: { activityId: b.id, status: "ACTIVE" }, select: { rosterEntryId: true, sessionId: true, formId: true, correctionGrantId: true } });
    const mine = recs.find((r) => r.correctionGrantId === grant.id)!;
    expect([mine.rosterEntryId, mine.sessionId, mine.formId]).toEqual([b.entries.p1!, b.sessions.s1!, b.formIds.PESERTA!]);
    // Token tidak dikenal → galat generik (tanpa nama/sesi).
    const bad = await post({ action: "state", token: "A".repeat(43) });
    expect(bad.status).toBe(404);
    expect(await bad.text()).not.toContain("Peserta Tambahan");
  });

  it("status kegiatan: grant tidak dapat dibuat saat FINAL; grant aktif setelah Buka Kembali memblokir finalisasi; dicabut → syarat kembali", async () => {
    const b = await voided();
    await finalize(b.id);
    expect((await runFinalizationOnce("r"))?.outcome).toBe("SUCCEEDED");
    const input = { formType: "PESERTA", sessionId: b.sessions.s1!, rosterEntryId: b.entries.p1!, reason: "Isi ulang", validHours: 6 };
    expect(await code(createGrant(b.id, input, actor))).toBe("VALIDATION_FAILED");
    await reopenActivity(b.id, await version(b.id), "Koreksi", "BUKA", actor);
    const { grant, link } = await createGrant(b.id, input, actor);
    expect((await finalizationReadiness(b.id)).blockers.map((x) => x.code)).toContain("GRANT");
    expect(await code(finalize(b.id))).not.toBe("OK");
    // Setelah dicabut, token tidak dapat dipakai dan finalisasi kembali tanpa penghalang GRANT.
    const { revokeGrant, submitCorrection } = await import("@/modules/attendance");
    await revokeGrant(b.id, grant.id, "Tidak jadi", actor);
    expect(await code(submitCorrection({ token: tokenOf(link), idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) }))).toBe("GRANT_UNAVAILABLE");
    expect((await finalizationReadiness(b.id)).blockers.map((x) => x.code)).not.toContain("GRANT");
  });
});

describe("TD-M7-03 — masa berlaku & tautan pengganti (keputusan PO)", () => {
  async function voided() {
    const b = await past();
    const rec = await db().attendanceRecord.findFirstOrThrow({ where: { activityId: b.id, rosterEntryId: b.entries.p1! } });
    await voidAttendanceRecord(b.id, { recordId: rec.id, reasonCode: "SALAH_SESI" }, actor);
    return b;
  }
  it("durasi 1/6/12/24 jam (maks. 24 jam, dihitung jam DB); tautan pengganti mencabut akses lama; satu akses terbuka; hanya satu pengisian berhasil", async () => {
    const b = await voided();
    const input = { formType: "PESERTA", sessionId: b.sessions.s1!, rosterEntryId: b.entries.p1!, reason: "Isi ulang", validHours: 24 };
    for (const h of [1, 6, 12, 24]) {
      const { grant } = await createGrant(b.id, { ...input, validHours: h }, actor);
      const row = await db().correctionGrant.findUniqueOrThrow({ where: { id: grant.id } });
      expect(Math.round((row.validUntil.getTime() - row.createdAt.getTime()) / 3600_000)).toBe(h);
    }
    // Empat penerbitan berturut-turut → 3 dicabut "Digantikan tautan pengganti", 1 terbuka.
    const all = await db().correctionGrant.findMany({ where: { activityId: b.id }, orderBy: { createdAt: "asc" } });
    expect(all.filter((g) => !g.revokedAt && !g.usedAt)).toHaveLength(1);
    expect(all.filter((g) => g.revokedReason === "Digantikan tautan pengganti")).toHaveLength(3);
    expect(await db().auditLog.count({ where: { activityId: b.id, action: "attendance.grant.revoke" } })).toBe(3);
    // Tautan lama tidak dapat dipakai; tautan pengganti dipakai sekali.
    const a = await createGrant(b.id, input, actor);
    const r = await createGrant(b.id, input, actor);
    const { submitCorrection } = await import("@/modules/attendance");
    expect((await correctionState(tokenOf(a.link))).status).toBe("DICABUT");
    expect(await code(submitCorrection({ token: tokenOf(a.link), idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) }))).toBe("GRANT_UNAVAILABLE");
    expect(await code(submitCorrection({ token: tokenOf(r.link), idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) }))).toBe("OK");
    expect(await code(submitCorrection({ token: tokenOf(r.link), idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) }))).toBe("GRANT_UNAVAILABLE");
    // Setelah terisi: tidak ada akses baru (sasaran sudah bertanda tangan aktif); peserta lain tetap tanpa akses.
    expect(await code(createGrant(b.id, input, actor))).toBe("ALREADY_SIGNED");
    expect(await db().attendanceRecord.count({ where: { activityId: b.id, rosterEntryId: b.entries.p1!, status: "ACTIVE" } })).toBe(1);
    expect(await code(createGrant(b.id, { ...input, rosterEntryId: b.entries.p2! }, actor))).toBe("ALREADY_SIGNED");
  });
});
