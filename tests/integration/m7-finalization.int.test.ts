/**
 * Integrasi M7 — finalisasi (job persisten), arsip privat berversi, Buka Kembali, pagar & pemulihan. DATA SINTETIS.
 * Render memakai mesin dokumen nyata (Chromium + worker merge), tanpa runner latar (`runFinalizationOnce`).
 */
import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { enableAuxForm, finalizationReadiness, getActivity, saveKitConfig, setAuxWindow, setCheckinLocation, setGatePolicy, updateInfo } from "@/modules/activities";
import { archiveCenter, archiveOverview, canonicalJson, cancelFinalization, downloadArchive, latestFinalizationJob, processJob, requestFinalization, runFinalizationOnce } from "@/modules/archive";
import { publicState, submitAttendance, voidAttendanceRecord } from "@/modules/attendance";
import { db } from "@/shared/db";
import { AppError } from "@/shared/errors";
import { actor, buildNonTraining, buildTraining, signatureDataUrl, wipeAll, type Built } from "../support/attendance-fixtures";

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
let seed = 9100;
const version = async (id: string) => (await getActivity(id)).version;
const finalize = async (id: string, key = randomUUID()) => requestFinalization(id, { version: await version(id), reason: "Kegiatan selesai", confirm: "FINAL", requestKey: key }, actor);

/** Pelatihan kemarin: 2 sesi, 3 peserta, 1 pengajar; TTD sebagian (bukan 100%); semua gate kembali mengikuti jadwal (tertutup). */
async function pastTraining(opts: { aux?: boolean } = {}): Promise<Built & { kitForm?: string }> {
  const b = await buildTraining({
    name: "Pelatihan Finalisasi Sintetis",
    start: wib(-2),
    end: wib(-1),
    participants: [{ key: "p1", name: "Peserta Final Satu" }, { key: "p2", name: "Peserta Final Dua" }, { key: "p3", name: "Peserta Final Tiga" }],
    teachers: [{ key: "g1", name: "Pengajar Final" }],
    sessions: [
      { key: "s1", date: wib(-2), start: "08:00", end: "10:00", title: "Mapel Satu", teachers: ["g1"] },
      { key: "s2", date: wib(-1), start: "08:00", end: "10:00", title: "Mapel Dua", teachers: ["g1"] },
    ],
    forceOpen: true,
  });
  let kitForm: string | undefined;
  if (opts.aux) {
    await enableAuxForm(b.id, "SEMINAR_KIT", actor);
    await enableAuxForm(b.id, "CHECKIN", actor);
    await saveKitConfig(b.id, null, [{ label: "Tas pelatihan" }, { label: "Pulpen" }], actor);
    await setCheckinLocation(b.id, "Wisma Sintetis", actor);
    const kw = await setAuxWindow(b.id, "SEMINAR_KIT", { startDate: wib(-2), startTime: "07:00", endDate: wib(-2), endTime: "09:00", reason: "Atur" }, actor);
    const cw = await setAuxWindow(b.id, "CHECKIN", { startDate: wib(-3), startTime: "14:00", endDate: wib(-2), endTime: "09:00", reason: "Atur" }, actor);
    const forms = await db().attendanceForm.findMany({ where: { activityId: b.id }, select: { id: true, formType: true, token: true } });
    const kit = forms.find((f) => f.formType === "SEMINAR_KIT")!;
    const chk = forms.find((f) => f.formType === "CHECKIN")!;
    kitForm = kit.id;
    await setGatePolicy(b.id, kw.sessionId, kit.id, { mode: "PAKSA_BUKA", reason: "Uji" }, actor);
    await setGatePolicy(b.id, cw.sessionId, chk.id, { mode: "PAKSA_BUKA", reason: "Uji" }, actor);
    const st = await publicState(kit.token);
    await submitAttendance({ token: kit.token, sessionId: kw.sessionId, entryId: b.entries.p1!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++), kit: { versionId: st.kit!.versionId, items: [st.kit!.items[0]!.id] } });
    await submitAttendance({ token: chk.token, sessionId: cw.sessionId, entryId: b.entries.p2!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
    for (const [s, f] of [[kw.sessionId, kit.id], [cw.sessionId, chk.id]] as const) await setGatePolicy(b.id, s, f, { mode: "IKUTI_JADWAL" }, actor);
  }
  for (const e of ["p1", "p2"]) await submitAttendance({ token: b.tokens.PESERTA!, sessionId: b.sessions.s1!, entryId: b.entries[e]!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
  await submitAttendance({ token: b.tokens.PESERTA!, sessionId: b.sessions.s2!, entryId: b.entries.p1!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
  await submitAttendance({ token: b.tokens.PENGAJAR!, sessionId: b.sessions.s1!, entryId: b.entries.g1!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
  for (const s of ["s1", "s2"]) for (const f of ["PESERTA", "PENGAJAR"]) await setGatePolicy(b.id, b.sessions[s]!, b.formIds[f]!, { mode: "IKUTI_JADWAL" }, actor);
  return { ...b, kitForm };
}
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

beforeEach(async () => {
  await wipeAll();
});
afterAll(async () => {
  await wipeAll();
  await db().$disconnect();
});

describe("Finalisasi — sukses, arsip byte-identik, buka kembali, versi ulang", () => {
  it("8 dokumen (P+L × Peserta/Pengajar/Kit/Check-in) dari satu snapshot; FINAL atomik; unduh = byte persis; manifest tanpa PII", async () => {
    const b = await pastTraining({ aux: true });
    const r = await finalizationReadiness(b.id);
    expect(r.blockers).toEqual([]);
    expect(r.docsTotal).toBe(8);
    // Tidak mensyaratkan 100%: Peserta 3 dari 6, Pengajar 1 dari 2.
    expect(r.forms.find((f) => f.formType === "PESERTA")).toMatchObject({ expected: 6, filled: 3 });
    expect(r.forms.find((f) => f.formType === "PENGAJAR")).toMatchObject({ expected: 2, filled: 1 });
    expect(await code(requestFinalization(b.id, { version: await version(b.id), reason: "Selesai", confirm: "final?", requestKey: randomUUID() }, actor))).toBe("VALIDATION_FAILED");
    const key = randomUUID();
    const job = await finalize(b.id, key);
    expect(job.status).toBe("QUEUED");
    // Klik ganda (kunci sama) → job yang sama; kunci baru saat aktif → ditolak.
    expect((await finalize(b.id, key)).id).toBe(job.id);
    expect(await code(finalize(b.id))).toBe("FINALIZATION_IN_PROGRESS");
    const run = await runFinalizationOnce("uji-runner");
    expect(run).toEqual({ jobId: job.id, outcome: "SUCCEEDED" });
    const a = await getActivity(b.id);
    expect(a.status).toBe("FINAL");
    const ov = await archiveOverview(b.id);
    expect(ov.versions).toHaveLength(1);
    expect(ov.versions[0]!.state).toBe("BERLAKU");
    expect(ov.versions[0]!.documents.map((d) => `${d.kind}-${d.orientation}`)).toEqual(["PESERTA-landscape", "PESERTA-portrait", "PENGAJAR-landscape", "PENGAJAR-portrait", "SEMINAR_KIT-landscape", "SEMINAR_KIT-portrait", "CHECKIN-landscape", "CHECKIN-portrait"].sort((x, y) => {
      const o = (s: string) => ["PESERTA", "PENGAJAR", "SEMINAR_KIT", "CHECKIN"].indexOf(s.split("-")[0]!) * 2 + (s.endsWith("portrait") ? 0 : 1);
      return o(x) - o(y);
    }));
    for (const d of ov.versions[0]!.documents) {
      const dl1 = await downloadArchive(b.id, d.id, actor);
      const dl2 = await downloadArchive(b.id, d.id, actor);
      expect(sha(dl1.pdf)).toBe(d.sha256);
      expect(dl1.pdf.equals(dl2.pdf)).toBe(true);
      expect(dl1.pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    }
    const v = await db().documentArchiveVersion.findFirstOrThrow({ where: { activityId: b.id } });
    const manifest = JSON.stringify(v.manifest);
    expect(manifest).not.toMatch(/Peserta Final|data:image|\d{18}/);
    expect(createHash("sha256").update(canonicalJson(v.manifest)).digest("hex")).toBe(v.manifestSha256);
    // Immutable di DB.
    await expect(db().$executeRaw`UPDATE "document_archive_blob" SET "pdf" = '\\x00'::bytea`).rejects.toThrow(/immutable/);
    await expect(db().$executeRaw`DELETE FROM "document_archive_version"`).rejects.toThrow(/immutable/);
    // FINAL: semua mutasi & submit ditolak; IDOR lintas kegiatan ditolak.
    expect(await code(updateInfo(b.id, a.version, { name: "Ubah" }, "Ubah nama", actor))).toBe("VALIDATION_FAILED");
    expect(await code(submitAttendance({ token: b.tokens.PESERTA!, sessionId: b.sessions.s2!, entryId: b.entries.p3!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) }))).not.toBe("OK");
    const other = await buildNonTraining({ name: "Lain", start: wib(0), end: wib(0), mode: "SEKALI", participants: [{ key: "u", name: "U" }] });
    expect(await code(downloadArchive(other.id, ov.versions[0]!.documents[0]!.id, actor))).toBe("NOT_FOUND");
    expect((await archiveCenter({ kind: "SEMINAR_KIT" })).total).toBe(2);
    expect(await db().finalizationStaging.count()).toBe(0);
  });

  it("Buka Kembali: alasan + BUKA; seluruh gate DITUTUP; arsip v1 utuh; finalisasi ulang → v2, v1 DIGANTIKAN dengan byte sama", async () => {
    const b = await pastTraining();
    await finalize(b.id);
    await runFinalizationOnce("r1");
    const v1 = (await archiveOverview(b.id)).versions[0]!;
    const bytes1 = await Promise.all(v1.documents.map(async (d) => sha((await downloadArchive(b.id, d.id, actor)).pdf)));
    expect(v1.docCount).toBe(4);
    const { reopenActivity } = await import("@/modules/activities");
    expect(await code(reopenActivity(b.id, await version(b.id), "Koreksi", "salah", actor))).toBe("VALIDATION_FAILED");
    expect(await code(reopenActivity(b.id, 1, "Koreksi", "BUKA", actor))).toBe("VERSION_CONFLICT");
    const re = await reopenActivity(b.id, await version(b.id), "Koreksi nama sesi", "BUKA", actor);
    expect(re.closedGates).toBe(4);
    expect((await getActivity(b.id)).status).toBe("DIPUBLIKASIKAN");
    const pols = await db().sessionFormPolicy.findMany({ where: { activityId: b.id } });
    expect(pols.every((p) => p.mode === "PAKSA_TUTUP")).toBe(true);
    expect((await archiveOverview(b.id)).versions[0]!.state).toBe("SEBELUMNYA");
    expect(await code(submitAttendance({ token: b.tokens.PESERTA!, sessionId: b.sessions.s2!, entryId: b.entries.p3!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) }))).toBe("SESSION_NOT_OPEN");
    await finalize(b.id);
    await runFinalizationOnce("r2");
    const ov = await archiveOverview(b.id);
    expect(ov.versions.map((v) => [v.versionNo, v.state])).toEqual([[2, "BERLAKU"], [1, "DIGANTIKAN"]]);
    const again1 = await Promise.all(ov.versions[1]!.documents.map(async (d) => sha((await downloadArchive(b.id, d.id, actor)).pdf)));
    expect(again1).toEqual(bytes1);
    const audits = (await db().auditLog.findMany({ where: { activityId: b.id, action: { startsWith: "activity." } }, select: { action: true } })).map((x) => x.action);
    expect(audits).toEqual(expect.arrayContaining(["activity.finalize.request", "activity.finalize", "activity.reopen"]));
  });

  it("nonpelatihan: 2 dokumen (P+L)", async () => {
    const n = await buildNonTraining({ name: "Rapat Final Sintetis", start: wib(-1), end: wib(-1), mode: "SEKALI", participants: [{ key: "u1", name: "Umum Satu" }, { key: "u2", name: "Umum Dua" }], forceOpen: true, startTime: "08:00", endTime: "10:00" });
    const sid = Object.values(n.sessions)[0]!;
    await submitAttendance({ token: n.tokens.UMUM!, sessionId: sid, entryId: n.entries.u1!, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });
    await setGatePolicy(n.id, sid, n.formIds.UMUM!, { mode: "IKUTI_JADWAL" }, actor);
    expect((await finalizationReadiness(n.id)).docsTotal).toBe(2);
    await finalize(n.id);
    expect((await runFinalizationOnce("r"))?.outcome).toBe("SUCCEEDED");
    expect((await archiveOverview(n.id)).versions[0]!.docCount).toBe(2);
  });
});

describe("Finalisasi — penghalang, pagar, kegagalan, pembatalan, pemulihan", () => {
  it("penghalang spesifik: sesi masih dibuka / belum berakhir / grant aktif; uji coba tidak dapat difinalisasi", async () => {
    const b = await pastTraining();
    await setGatePolicy(b.id, b.sessions.s1!, b.formIds.PESERTA!, { mode: "PAKSA_BUKA", reason: "Koreksi" }, actor);
    const r = await finalizationReadiness(b.id);
    expect(r.eligible).toBe(false);
    expect(r.blockers.map((x) => x.code)).toContain("OPEN");
    expect(await code(finalize(b.id))).toBe("VALIDATION_FAILED");
    const f = await buildNonTraining({ name: "Masa Depan", start: wib(3), end: wib(3), mode: "SEKALI", participants: [{ key: "u", name: "U" }] });
    expect((await finalizationReadiness(f.id)).blockers.map((x) => x.code)).toContain("NOT_ENDED");
    // M8: mode uji coba dipensiunkan; penanda LAMA (data historis, diset langsung di DB uji) tetap menghalangi finalisasi.
    const t = await buildNonTraining({ name: "Uji Coba Lama", start: wib(-1), end: wib(-1), mode: "SEKALI", participants: [{ key: "u", name: "U" }] });
    await db().$executeRaw`UPDATE "activity" SET "trial_marked_at" = now(), "trial_source" = 'ADMIN_NO_RECORDS', "trial_reason" = 'Data lama' WHERE "id" = ${t.id}::uuid`;
    expect((await finalizationReadiness(t.id)).blockers.map((x) => x.code)).toContain("TRIAL");
  });

  it("pagar selama job aktif: mutasi admin, submit, hapus TTD ditolak; job dibatalkan saat QUEUED → CANCELLED tanpa arsip", async () => {
    const b = await pastTraining();
    const job = await finalize(b.id);
    expect(await code(setGatePolicy(b.id, b.sessions.s1!, b.formIds.PESERTA!, { mode: "PAKSA_BUKA", reason: "x" }, actor))).toBe("FINALIZATION_IN_PROGRESS");
    const rec = await db().attendanceRecord.findFirstOrThrow({ where: { activityId: b.id, status: "ACTIVE" } });
    expect(await code(voidAttendanceRecord(b.id, { recordId: rec.id, reasonCode: "UJI_COBA" }, actor))).toBe("FINALIZATION_IN_PROGRESS");
    await expect(db().$executeRaw`INSERT INTO "attendance_void" ("id","record_id","activity_id","form_id","session_id","reason_code","voided_at") VALUES (gen_random_uuid(), ${rec.id}::uuid, ${b.id}::uuid, ${rec.formId}::uuid, ${rec.sessionId}::uuid, 'UJI_COBA', now())`).rejects.toThrow(/m7_finalization_fence/);
    const c = await cancelFinalization(b.id, job.id, actor);
    expect(c.status).toBe("CANCELLED");
    expect(await runFinalizationOnce("r")).toBeNull();
    expect((await getActivity(b.id)).status).toBe("DIPUBLIKASIKAN");
    expect(await db().documentArchiveVersion.count()).toBe(0);
  });

  it("batal di tengah render & kegagalan parsial: tidak ada arsip parsial, staging bersih, arsip versi sebelumnya utuh", async () => {
    const b = await pastTraining();
    await finalize(b.id);
    await runFinalizationOnce("r1");
    const v1 = (await archiveOverview(b.id)).versions[0]!;
    const { reopenActivity } = await import("@/modules/activities");
    await reopenActivity(b.id, await version(b.id), "Koreksi", "BUKA", actor);
    // Batal setelah dokumen ke-2.
    const j2 = await finalize(b.id);
    const out = await runFinalizationOnce("r2", { afterDocument: async (n) => { if (n === 2) await cancelFinalization(b.id, j2.id, actor); } });
    expect(out?.outcome).toBe("CANCELLED");
    // Gagal pada dokumen ke-3 (simulasi kegagalan render).
    await finalize(b.id);
    const out3 = await runFinalizationOnce("r3", { afterDocument: (n) => { if (n === 3) throw new Error("simulasi render gagal"); } });
    expect(out3?.outcome).toBe("FAILED");
    expect((await latestFinalizationJob(b.id))?.errorMessage).toMatch(/Tidak ada arsip final parsial/);
    expect(await db().finalizationStaging.count()).toBe(0);
    const ov = await archiveOverview(b.id);
    expect(ov.versions.map((v) => v.versionNo)).toEqual([1]);
    expect(ov.versions[0]!.documents.map((d) => d.sha256)).toEqual(v1.documents.map((d) => d.sha256));
    expect((await getActivity(b.id)).status).toBe("DIPUBLIKASIKAN");
  });

  it("pemulihan crash: lease kedaluwarsa diambil alih runner lain (attempt 2); pemilik lama kehilangan lease tidak menulis; input basi → FAILED", async () => {
    const b = await pastTraining();
    const job = await finalize(b.id);
    // Runner A mengklaim lalu "mati" (tidak memproses), staging sisa ditinggalkan.
    const claimedA = await db().$queryRaw<Array<{ id: string }>>`UPDATE "finalization_job" SET "status" = 'RUNNING', "lease_owner" = 'runner-mati', "lease_expires_at" = now() - interval '1 second', "attempt" = 1 WHERE "id" = ${job.id}::uuid RETURNING "id"`;
    expect(claimedA).toHaveLength(1);
    await db().$executeRaw`INSERT INTO "finalization_staging" VALUES (${job.id}::uuid, 'PESERTA', 'portrait', '\\x2550'::bytea, repeat('0', 64), 2, 1, 1, 0, 1)`;
    const r = await runFinalizationOnce("runner-b");
    expect(r?.outcome).toBe("SUCCEEDED");
    const j = await db().finalizationJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(j.attempt).toBe(2);
    expect((await archiveOverview(b.id)).versions[0]!.documents.every((d) => d.byteSize > 100)).toBe(true);
    // Pemilik lama mencoba melanjutkan → LEASE_LOST, tanpa tulis.
    const stale = await processJob({ id: job.id, activity_id: b.id, attempt: 1, source_fingerprint: j.sourceFingerprint, docs_total: 4, steps: [], reason: "x", requested_by_session: null }, "runner-mati");
    expect(["LEASE_LOST", "FAILED"]).toContain(stale);
    expect(await db().documentArchiveVersion.count({ where: { activityId: b.id } })).toBe(1);

    // Input basi: perubahan langsung DB (melewati pagar aplikasi) setelah permintaan → FAILED aman.
    const c = await pastTraining();
    await finalize(c.id);
    await db().$executeRaw`UPDATE "roster_entry" SET "version" = "version" + 1 WHERE "activity_id" = ${c.id}::uuid AND "id" = (SELECT "id" FROM "roster_entry" WHERE "activity_id" = ${c.id}::uuid LIMIT 1)`;
    expect((await runFinalizationOnce("r"))?.outcome).toBe("FAILED");
    expect((await latestFinalizationJob(c.id))?.errorMessage).toMatch(/berubah/);
    expect((await getActivity(c.id)).status).toBe("DIPUBLIKASIKAN");
  });
});
