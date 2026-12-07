/**
 * M7 §4 — pelaksana job finalisasi (di proses server Node; satu job sekaligus per proses).
 *
 * Protokol:
 * 1. KLAIM (`FOR UPDATE SKIP LOCKED`): job QUEUED, atau RUNNING/VERIFYING dengan lease kedaluwarsa (pemulihan setelah
 *    crash/restart). Lease 60 s, detak 10 s; pemilik lease = token fencing — setiap tulis memeriksa `lease_owner`.
 * 2. Validasi sidik sumber = sidik saat permintaan (input basi → FAILED aman).
 * 3. SATU snapshot REPEATABLE READ untuk semua jenis; render berurutan per jenis × orientasi di LUAR transaksi tulis
 *    (renderer & worker merge global yang sama, batas konkurensi tetap); setiap PDF diverifikasi lalu disimpan ke
 *    staging privat; buffer dilepas.
 * 4. VERIFYING: hash SHA-256 dihitung ulang oleh DB atas byte staging.
 * 5. COMMIT atomik (kunci kegiatan + job): validasi ulang status, pembatalan, kesiapan, sidik; versi arsip + metadata +
 *    byte + status FINAL + job SUCCEEDED dalam SATU transaksi. Gagal di titik mana pun → tidak ada arsip parsial,
 *    kegiatan tidak FINAL, staging job itu dihapus; arsip versi sebelumnya tidak pernah disentuh.
 * Batas percobaan pemulihan: 3 (lalu FAILED). Tidak ada persentase palsu: kemajuan = dokumen yang benar-benar selesai.
 */
import { createHash, randomUUID } from "node:crypto";
import os from "node:os";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { finalizationReadiness, sourceFingerprint } from "@/modules/activities";
import { recordAudit } from "@/modules/audit";
import { KOP_BASELINE, loadDocumentSnapshots, renderLoadedSnapshot, type DocumentKind } from "@/modules/documents";
import { db } from "@/shared/db";
import { logger } from "@/shared/logging/logger";
import { canonicalJson, originalArchiveBytes } from "./archive-service";
import { registerFinalizationKick, type JobStep } from "./finalize-service";

export const RUNNER_LIMITS = { leaseMs: 60_000, heartbeatMs: 10_000, maxAttempts: 3, sweepMs: 30_000 } as const;
/**
 * M8 §8 — representasi penyimpanan arsip BARU: gzip lossless level 1 (bukti: level 1/3/6/9 → 19,3/19,4/19,9/20,0 %
 * penghematan; level 1 CPU terendah — docs/milestones/M8). Kompresi asinkron (threadpool libuv), bukan di event loop.
 * Arsip lama tetap `raw` dan tidak pernah dikompresi ulang. SHA-256 & ukuran ASLI tetap menjadi identitas dokumen.
 */
export const ARCHIVE_STORAGE: { codec: "gzip" | "raw"; level: number } =
  // ABSEN_ARCHIVE_CODEC=raw hanya untuk pembanding uji/benchmark (bukan konfigurasi produk).
  process.env.ABSEN_ARCHIVE_CODEC === "raw" ? { codec: "raw", level: 0 } : { codec: "gzip", level: 1 };
const gzipAsync = promisify(gzip);
const OWNER = `${os.hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;

class JobStop extends Error {
  constructor(
    readonly outcome: "CANCELLED" | "FAILED" | "LEASE_LOST",
    readonly code: string,
    readonly userMessage: string,
  ) {
    super(code);
  }
}

type Claimed = { id: string; activity_id: string; attempt: number; source_fingerprint: string; docs_total: number; steps: JobStep[]; reason: string; requested_by_session: string | null };

/** Klaim satu job (baru atau lease kedaluwarsa). */
async function claim(owner: string): Promise<Claimed | null> {
  const rows = await db().$queryRaw<Claimed[]>`
    UPDATE "finalization_job" j SET
      "status" = 'RUNNING', "lease_owner" = ${owner}, "lease_expires_at" = now() + make_interval(secs => ${RUNNER_LIMITS.leaseMs / 1000}),
      "heartbeat_at" = now(), "attempt" = j."attempt" + 1, "started_at" = COALESCE(j."started_at", now()), "docs_done" = 0
    WHERE j."id" = (
      SELECT "id" FROM "finalization_job"
      WHERE "status" = 'QUEUED' OR ("status" IN ('RUNNING', 'VERIFYING') AND "lease_expires_at" < now())
      ORDER BY "requested_at" FOR UPDATE SKIP LOCKED LIMIT 1)
    RETURNING j."id", j."activity_id", j."attempt", j."source_fingerprint", j."docs_total", j."steps", j."reason", j."requested_by_session"`;
  return rows[0] ?? null;
}

/** Perpanjang lease bila masih pemilik. false = lease hilang (fencing) → hentikan tanpa menulis. */
async function heartbeat(jobId: string, owner: string): Promise<{ ok: boolean; cancel: boolean }> {
  const rows = await db().$queryRaw<Array<{ cancel: boolean }>>`
    UPDATE "finalization_job" SET "lease_expires_at" = now() + make_interval(secs => ${RUNNER_LIMITS.leaseMs / 1000}), "heartbeat_at" = now()
    WHERE "id" = ${jobId}::uuid AND "lease_owner" = ${owner} AND "status" IN ('RUNNING', 'VERIFYING')
    RETURNING ("cancel_requested_at" IS NOT NULL) AS "cancel"`;
  return rows[0] ? { ok: true, cancel: rows[0].cancel } : { ok: false, cancel: false };
}

async function progress(jobId: string, owner: string, data: { steps: JobStep[]; docsDone: number; status?: "RUNNING" | "VERIFYING" }): Promise<void> {
  const n = await db().$executeRaw`
    UPDATE "finalization_job" SET "steps" = ${JSON.stringify(data.steps)}::jsonb, "docs_done" = ${data.docsDone}, "status" = COALESCE(${data.status ?? null}::"FinalizationJobStatus", "status")
    WHERE "id" = ${jobId}::uuid AND "lease_owner" = ${owner} AND "status" IN ('RUNNING', 'VERIFYING')`;
  if (n !== 1) throw new JobStop("LEASE_LOST", "LEASE_LOST", "");
}

/** Akhiri job gagal/batal secara aman (hanya bila masih pemilik lease); staging job dihapus. */
async function finish(jobId: string, activityId: string, owner: string, outcome: "FAILED" | "CANCELLED", code: string, message: string, sessionId: string | null): Promise<void> {
  await db().$transaction(async (tx) => {
    const n = await tx.$executeRaw`
      UPDATE "finalization_job" SET "status" = ${outcome}::"FinalizationJobStatus", "finished_at" = now(), "error_code" = ${code}, "error_message" = ${message}, "lease_owner" = NULL, "lease_expires_at" = NULL
      WHERE "id" = ${jobId}::uuid AND "lease_owner" = ${owner} AND "status" IN ('RUNNING', 'VERIFYING')`;
    if (n !== 1) return;
    await tx.finalizationStaging.deleteMany({ where: { jobId } });
    await recordAudit({ actorKind: "SYSTEM", actorSessionId: sessionId, action: outcome === "CANCELLED" ? "activity.finalize.cancelled" : "activity.finalize.failed", entityType: "finalization_job", entityId: jobId, activityId, changes: { code, archive: "tidak ada versi parsial" }, requestId: null }, tx);
  });
}


/** Proses satu job yang sudah diklaim. Dipakai runner & uji (`runFinalizationOnce`). */
export async function processJob(job: Claimed, owner: string = OWNER, hooks: { afterDocument?: (done: number) => Promise<void> | void } = {}): Promise<"SUCCEEDED" | "FAILED" | "CANCELLED" | "LEASE_LOST"> {
  const ac = new AbortController();
  let cancel = false;
  let leaseLost = false;
  const hb = setInterval(() => {
    void heartbeat(job.id, owner)
      .then((r) => {
        if (!r.ok) leaseLost = true;
        if (r.cancel) cancel = true;
        if (!r.ok || r.cancel) ac.abort();
      })
      .catch(() => undefined);
  }, RUNNER_LIMITS.heartbeatMs);
  hb.unref?.();
  const check = async () => {
    const r = await heartbeat(job.id, owner);
    if (!r.ok || leaseLost) throw new JobStop("LEASE_LOST", "LEASE_LOST", "");
    if (r.cancel || cancel) throw new JobStop("CANCELLED", "CANCELLED", "Finalisasi dibatalkan. Tidak ada arsip final parsial.");
  };
  try {
    if (job.attempt > RUNNER_LIMITS.maxAttempts) throw new JobStop("FAILED", "TOO_MANY_ATTEMPTS", "Proses finalisasi berhenti berulang kali. Silakan coba lagi.");
    // Pemulihan: hasil sementara percobaan sebelumnya dibuang; mulai ulang dari awal (deterministik dari snapshot).
    await db().finalizationStaging.deleteMany({ where: { jobId: job.id } });
    const steps: JobStep[] = job.steps.map((s) => ({ ...s, state: "pending" }));
    await progress(job.id, owner, { steps, docsDone: 0, status: "RUNNING" });
    const a = await db().activity.findUnique({ where: { id: job.activity_id }, select: { status: true, deletedAt: true, trialMarkedAt: true, documentsClearedAt: true } });
    if (!a || a.deletedAt || a.status !== "DIPUBLIKASIKAN" || a.trialMarkedAt || a.documentsClearedAt) throw new JobStop("FAILED", "NOT_ELIGIBLE", "Kegiatan tidak lagi memenuhi syarat finalisasi.");
    if ((await sourceFingerprint(job.activity_id)) !== job.source_fingerprint) throw new JobStop("FAILED", "STALE_INPUT", "Data kegiatan berubah setelah finalisasi diminta. Tinjau ulang lalu finalisasi kembali.");
    await check();

    const kinds = [...new Set(steps.map((s) => s.kind))] as DocumentKind[];
    let snap: Awaited<ReturnType<typeof loadDocumentSnapshots>> | null = await loadDocumentSnapshots(job.activity_id, kinds);
    const snapshotAt = snap.asOf;
    let done = 0;
    for (const step of steps) {
      await check();
      step.state = "running";
      await progress(job.id, owner, { steps, docsDone: done });
      const loaded = snap.byKind.get(step.kind as DocumentKind)!;
      const r = await renderLoadedSnapshot(loaded, step.orientation, ac.signal);
      if (r.pdf.subarray(0, 5).toString("latin1") !== "%PDF-" || r.pages < 1) throw new JobStop("FAILED", "PDF_INVALID", "Salah satu dokumen gagal diverifikasi. Silakan coba lagi.");
      const sha256 = createHash("sha256").update(r.pdf).digest("hex");
      const stored = ARCHIVE_STORAGE.codec === "gzip" ? await gzipAsync(r.pdf, { level: ARCHIVE_STORAGE.level }) : r.pdf;
      const storedSha = ARCHIVE_STORAGE.codec === "gzip" ? createHash("sha256").update(stored).digest("hex") : null;
      await db().$executeRaw`
        INSERT INTO "finalization_staging" ("job_id", "kind", "orientation", "pdf", "sha256", "byte_size", "page_count", "row_count", "signature_count", "render_ms", "codec", "stored_sha256")
        SELECT ${job.id}::uuid, ${step.kind}, ${step.orientation}, ${stored}, ${sha256}, ${r.pdf.length}, ${r.pages}, ${r.rows}, ${r.signatures}, ${r.renderMs}, ${ARCHIVE_STORAGE.codec}, ${storedSha}
        WHERE EXISTS (SELECT 1 FROM "finalization_job" WHERE "id" = ${job.id}::uuid AND "lease_owner" = ${owner})`;
      done++;
      step.state = "done";
      await progress(job.id, owner, { steps, docsDone: done });
      await hooks.afterDocument?.(done);
    }
    snap = null; // lepas snapshot (PNG TTD) sebelum verifikasi/commit

    // Verifikasi byte staging oleh DB (hash ulang) sebelum commit.
    await progress(job.id, owner, { steps, docsDone: done, status: "VERIFYING" });
    // 1) DB menghitung ulang SHA-256 byte TERSIMPAN (raw: = SHA asli; gzip: = SHA terkompresi).
    const verify = await db().$queryRaw<Array<{ kind: string; orientation: string; codec: string; ok: boolean }>>`
      SELECT "kind", "orientation", "codec",
        (CASE WHEN "codec" = 'raw' THEN encode(sha256("pdf"), 'hex') = "sha256" AND octet_length("pdf") = "byte_size"
              ELSE encode(sha256("pdf"), 'hex') = "stored_sha256" END) AS "ok"
      FROM "finalization_staging" WHERE "job_id" = ${job.id}::uuid`;
    if (verify.length !== job.docs_total || verify.some((v) => !v.ok)) throw new JobStop("FAILED", "VERIFY_FAILED", "Verifikasi arsip gagal. Tidak ada arsip yang disimpan; silakan coba lagi.");
    // 2) gzip: dekompresi (terbatas ukuran asli) satu per satu → SHA-256 & ukuran ASLI harus sama persis.
    for (const v of verify.filter((x) => x.codec !== "raw")) {
      await check();
      const row = (await db().$queryRaw<Array<{ pdf: Uint8Array; sha256: string; byte_size: number; codec: string; stored_sha256: string | null }>>`
        SELECT "pdf", "sha256", "byte_size", "codec", "stored_sha256" FROM "finalization_staging" WHERE "job_id" = ${job.id}::uuid AND "kind" = ${v.kind} AND "orientation" = ${v.orientation}`)[0];
      const original = row ? await originalArchiveBytes({ pdf: row.pdf, codec: row.codec, storedSize: row.pdf.length, storedSha256: row.stored_sha256 }, row.byte_size) : null;
      if (!row || !original || original.length !== row.byte_size || createHash("sha256").update(original).digest("hex") !== row.sha256) {
        throw new JobStop("FAILED", "VERIFY_FAILED", "Verifikasi arsip gagal. Tidak ada arsip yang disimpan; silakan coba lagi.");
      }
    }
    await check();
    return await commit(job, owner, snapshotAt);
  } catch (err) {
    const stop = err instanceof JobStop ? err : cancel ? new JobStop("CANCELLED", "CANCELLED", "Finalisasi dibatalkan. Tidak ada arsip final parsial.") : leaseLost ? new JobStop("LEASE_LOST", "LEASE_LOST", "") : null;
    if (stop?.outcome === "LEASE_LOST") return "LEASE_LOST"; // pemilik baru yang melanjutkan; jangan menulis apa pun
    const outcome = stop?.outcome ?? "FAILED";
    if (!stop) logger.error("finalization.failed", { jobId: job.id, error: err instanceof Error ? err.name : "unknown" });
    await finish(job.id, job.activity_id, owner, outcome as "FAILED" | "CANCELLED", stop?.code ?? "RENDER_FAILED", stop?.userMessage ?? "Dokumen gagal dibentuk. Tidak ada arsip final parsial; silakan coba lagi.", job.requested_by_session).catch(() => undefined);
    return outcome as "FAILED" | "CANCELLED";
  } finally {
    clearInterval(hb);
  }
}

/** Commit atomik: versi arsip + metadata + byte + FINAL + SUCCEEDED, atau tidak sama sekali. */
async function commit(job: Claimed, owner: string, snapshotAt: Date): Promise<"SUCCEEDED" | "FAILED" | "CANCELLED" | "LEASE_LOST"> {
  const result = await db().$transaction(
    async (tx) => {
      const act = (await tx.$queryRaw<Array<{ status: string; version: number }>>`SELECT "status"::text AS "status", "version" FROM "activity" WHERE "id" = ${job.activity_id}::uuid AND "deleted_at" IS NULL FOR UPDATE`)[0];
      const j = (await tx.$queryRaw<Array<{ status: string; lease_owner: string | null; cancel: boolean }>>`SELECT "status"::text AS "status", "lease_owner", ("cancel_requested_at" IS NOT NULL) AS "cancel" FROM "finalization_job" WHERE "id" = ${job.id}::uuid FOR UPDATE`)[0];
      if (!j || j.lease_owner !== owner || j.status !== "VERIFYING") return { stop: new JobStop("LEASE_LOST", "LEASE_LOST", "") };
      if (j.cancel) return { stop: new JobStop("CANCELLED", "CANCELLED", "Finalisasi dibatalkan. Tidak ada arsip final parsial.") };
      if (!act || act.status !== "DIPUBLIKASIKAN") return { stop: new JobStop("FAILED", "NOT_ELIGIBLE", "Kegiatan tidak lagi memenuhi syarat finalisasi.") };
      if ((await sourceFingerprint(job.activity_id, tx)) !== job.source_fingerprint) return { stop: new JobStop("FAILED", "STALE_INPUT", "Data kegiatan berubah selama finalisasi. Tinjau ulang lalu finalisasi kembali.") };
      const ready = await finalizationReadiness(job.activity_id, tx);
      const blockers = ready.blockers.filter((b) => b.code !== "JOB");
      if (blockers.length) return { stop: new JobStop("FAILED", "NOT_ELIGIBLE", `Kegiatan tidak lagi memenuhi syarat: ${blockers.map((b) => b.message).join(" ")}`) };
      const staged = await tx.finalizationStaging.findMany({ where: { jobId: job.id }, select: { kind: true, orientation: true, sha256: true, byteSize: true, pageCount: true, rowCount: true, signatureCount: true, renderMs: true } });
      if (staged.length !== job.docs_total) return { stop: new JobStop("FAILED", "INCOMPLETE", "Dokumen arsip belum lengkap. Tidak ada arsip yang disimpan.") };
      const prev = await tx.documentArchiveVersion.aggregate({ where: { activityId: job.activity_id }, _max: { versionNo: true } });
      const versionNo = (prev._max.versionNo ?? 0) + 1;
      const voided = await tx.attendanceRecord.findMany({ where: { activityId: job.activity_id, status: "VOIDED" }, select: { id: true }, orderBy: { id: "asc" } });
      const active = await tx.attendanceRecord.count({ where: { activityId: job.activity_id, status: "ACTIVE" } });
      const order = (k: string) => ["PESERTA", "PENGAJAR", "UMUM", "NARASUMBER", "SEMINAR_KIT", "CHECKIN"].indexOf(k);
      const docs = staged.sort((x, y) => order(x.kind) - order(y.kind) || x.orientation.localeCompare(y.orientation)).map((d) => ({ kind: d.kind, orientation: d.orientation, sha256: d.sha256, bytes: d.byteSize, pages: d.pageCount, rows: d.rowCount, signatures: d.signatureCount, renderMs: d.renderMs }));
      // Manifest privat (tanpa NIP/nama/TTD): versi sumber, hash input/output, referensi catatan dibatalkan (tidak dicetak).
      const manifest = {
        schema: 1,
        activityId: job.activity_id,
        versionNo,
        jobId: job.id,
        snapshotAt: snapshotAt.toISOString(),
        sourceFingerprint: job.source_fingerprint,
        records: { active, voided: voided.length, voidedRecordIds: voided.map((v) => v.id) },
        engine: { app: process.env.npm_package_version ?? "absen-digital", node: process.version, renderer: "Chromium (Playwright)", merge: "pdf-lib@1.17.1 (worker)", font: "Arial", kopBandSha256: KOP_BASELINE.bandSha256, storage: ARCHIVE_STORAGE },
        documents: docs,
      };
      const manifestJson = canonicalJson(manifest);
      const versionId = randomUUID();
      const now = (await tx.$queryRaw<Array<{ now: Date }>>`SELECT now() AS now`)[0]!.now;
      await tx.documentArchiveVersion.create({
        data: { id: versionId, activityId: job.activity_id, versionNo, jobId: job.id, finalizedAt: now, finalizedBySession: job.requested_by_session, reason: job.reason, snapshotAt, sourceFingerprint: job.source_fingerprint, docCount: docs.length, manifest, manifestSha256: createHash("sha256").update(manifestJson).digest("hex") },
      });
      for (const d of staged) {
        const archiveId = randomUUID();
        await tx.$executeRaw`
          INSERT INTO "document_archive" ("id", "version_id", "activity_id", "kind", "orientation", "sha256", "byte_size", "page_count", "row_count", "signature_count", "created_at")
          SELECT ${archiveId}::uuid, ${versionId}::uuid, ${job.activity_id}::uuid, "kind", "orientation", "sha256", "byte_size", "page_count", "row_count", "signature_count", ${now}
          FROM "finalization_staging" WHERE "job_id" = ${job.id}::uuid AND "kind" = ${d.kind} AND "orientation" = ${d.orientation}`;
        await tx.$executeRaw`
          INSERT INTO "document_archive_blob" ("archive_id", "pdf", "codec", "stored_size", "stored_sha256")
          SELECT ${archiveId}::uuid, "pdf", "codec", CASE WHEN "codec" = 'raw' THEN NULL ELSE octet_length("pdf") END, "stored_sha256"
          FROM "finalization_staging" WHERE "job_id" = ${job.id}::uuid AND "kind" = ${d.kind} AND "orientation" = ${d.orientation}`;
      }
      await tx.activity.update({ where: { id: job.activity_id }, data: { status: "FINAL", finalVersionNo: versionNo, version: { increment: 1 } } });
      await tx.$executeRaw`
        UPDATE "finalization_job" SET "status" = 'SUCCEEDED', "archive_version_id" = ${versionId}::uuid, "finished_at" = now(), "docs_done" = "docs_total", "lease_owner" = NULL, "lease_expires_at" = NULL
        WHERE "id" = ${job.id}::uuid`;
      await tx.finalizationStaging.deleteMany({ where: { jobId: job.id } });
      await recordAudit({ actorKind: "SYSTEM", actorSessionId: job.requested_by_session, action: "activity.finalize", entityType: "document_archive_version", entityId: versionId, activityId: job.activity_id, reason: job.reason, changes: { versionNo, documents: docs.length, bytes: docs.reduce((n, d) => n + d.bytes, 0), voidedReferenced: voided.length }, requestId: null }, tx);
      return { stop: null };
    },
    { timeout: 120_000, maxWait: 15_000 },
  );
  if (!result.stop) return "SUCCEEDED";
  if (result.stop.outcome === "LEASE_LOST") return "LEASE_LOST";
  await finish(job.id, job.activity_id, owner, result.stop.outcome as "FAILED" | "CANCELLED", result.stop.code, result.stop.userMessage, job.requested_by_session);
  return result.stop.outcome as "FAILED" | "CANCELLED";
}

/** Proses satu job bila ada (uji integrasi & sapuan pemulihan). */
export async function runFinalizationOnce(owner: string = OWNER, hooks?: Parameters<typeof processJob>[2]): Promise<{ jobId: string; outcome: string } | null> {
  const job = await claim(owner);
  if (!job) return null;
  return { jobId: job.id, outcome: await processJob(job, owner, hooks) };
}

// ── Runner proses server ──────────────────────────────────────────────────────
let running = false;
let again = false;
let started = false;

async function loop(): Promise<void> {
  if (running) {
    again = true;
    return;
  }
  running = true;
  try {
    for (let i = 0; i < 20; i++) {
      const r = await runFinalizationOnce(OWNER);
      if (!r) break;
      logger.info("finalization.job", { jobId: r.jobId, outcome: r.outcome });
    }
  } catch (err) {
    logger.error("finalization.runner", { error: err instanceof Error ? err.name : "unknown" });
  } finally {
    running = false;
    if (again) {
      again = false;
      setImmediate(() => void loop());
    }
  }
}

/** Dipanggil sekali dari `instrumentation.ts` (runtime Node). Sapuan berkala memulihkan job dengan lease kedaluwarsa. */
export function startFinalizationRunner(): void {
  if (started || process.env.FINALIZATION_RUNNER === "0") return;
  started = true;
  registerFinalizationKick(() => setImmediate(() => void loop()));
  const t = setInterval(() => void loop(), RUNNER_LIMITS.sweepMs);
  t.unref?.();
  setImmediate(() => void loop());
}
