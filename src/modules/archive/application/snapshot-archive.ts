/**
 * M9.4 — Finalisasi berbasis Snapshot (tanpa rendering/penyimpanan binary PDF).
 *
 * Kontrak (WP-4):
 * - Hanya aktif pada mode `PDF_ENGINE=browser-print` (mode `local`/`worker`/`unavailable` tetap utuh).
 * - Seluruh validasi bisnis finalisasi existing (`finalizationReadiness`, versi optimistik, sidik sumber) dipertahankan.
 * - Transaksi atomik di bawah kunci baris kegiatan (`FOR UPDATE`):
 *   1) validasi idempotensi `requestKey`, versi, status, kesiapan, dan sidik sumber;
 *   2) baca & verifikasi seluruh snapshot kegiatan, sesi, roster, penugasan, catatan AKTIF, integritas tanda tangan
 *      (`attendance_signature.sha256` + `recordIntact`), validasi `DocumentModel` (tanpa anomali), dan kop baseline;
 *   3) simpan versi arsip immutable di `document_archive_version` (`manifest.schema = 2`, `archiveMode = "snapshot"`,
 *      dilindungi `manifest_sha256` & trigger immutable DB);
 *   4) ubah `activity.status = 'FINAL'`, `final_version_no = versionNo`, `version + 1` dan catat Audit Log;
 *   5) TIDAK membuat `finalization_staging`, TIDAK membuat `document_archive` (metadata PDF palsu), TIDAK membuat
 *      `document_archive_blob` (blob PDF kosong).
 * - Kegagalan di titik mana pun membatalkan seluruh transaksi (rollback atomik); tidak pernah menyisakan kegiatan FINAL
 *   tanpa arsip snapshot yang sah.
 */
import { createHash, randomUUID } from "node:crypto";
import { categoryLabel, currentKit, finalizationReadiness, sourceFingerprint, type DocKind, type FormSummary } from "@/modules/activities";
import { SignatureIntegrityError, verifyRecordSignaturesForSnapshot } from "@/modules/attendance";
import { recordAudit } from "@/modules/audit";
import {
  buildOperationalDocumentStepwise,
  DocumentBuildError,
  KOP_BASELINE,
  loadKop,
  SNAPSHOT_MAP_SLICE,
  SNAPSHOT_PAGE_ROWS,
  yieldToEventLoop,
  type DocAssignment,
  type DocEntry,
  type DocRecord,
  type DocSession,
  type DocumentKind,
  type DocumentSnapshot,
} from "@/modules/documents";
import { db, Prisma } from "@/shared/db";
import { AppError } from "@/shared/errors";
import { logger } from "@/shared/logging/logger";
import { canonicalJson } from "./archive-service";
import type { Actor, JobStep, JobView } from "./finalize-service";

type Tx = Prisma.TransactionClient;

export const SNAPSHOT_TEMPLATE_VERSION = "m9.4-browser-print-v1" as const;

export type SnapshotDocSummary = {
  kind: DocumentKind;
  orientations: ["portrait", "landscape"];
  sectionCount: number;
  rowCount: number;
  signatureCount: number;
};

export type SnapshotActivitySummary = {
  participants: number;
  teachers: number;
  /** M9.4.1: jumlah narasumber aktif pada FGD (opsional agar kompatibel dengan manifest snapshot M9.4). */
  speakers?: number;
  sessions: number;
  activeRecords: number;
  voidedRecords: number;
  forms: FormSummary[];
};

export type FrozenKindSnapshot = {
  sessions: DocSession[];
  entries: DocEntry[];
  assignments: DocAssignment[];
  /** Daftar ID catatan `attendance_record` yang AKTIF saat finalisasi (tabel append-only; data kolom & TTD immutable). */
  recordIds: string[];
  /** SHA-256 terurut atas `recordId:signatureId:signatureSha256:integritySha256` untuk verifikasi cetak ulang. */
  recordSigDigestsSha256: string;
  aux?: { location: string | null; currentKit: Array<{ label: string }> };
};

export type FrozenActivityInfo = {
  id: string;
  name: string;
  kind: "PELATIHAN" | "NONPELATIHAN";
  categoryCode: string;
  categoryLabel: string;
  activityForm: string | null;
  organizer: string | null;
  location: string | null;
  startDate: string | null;
  endDate: string | null;
  mode: "SEKALI" | "HARIAN" | null;
  allowOther: boolean;
};

export type ArchiveManifestV2 = {
  schema: 2;
  archiveMode: "snapshot";
  activityId: string;
  versionNo: number;
  jobId: string;
  snapshotAt: string;
  sourceFingerprint: string;
  finalizedBySession: string | null;
  reason: string;
  records: { active: number; voided: number; voidedRecordIds: string[] };
  summary: SnapshotActivitySummary;
  engine: {
    mode: "browser-print";
    templateVersion: typeof SNAPSHOT_TEMPLATE_VERSION;
    app: string;
    node: string;
    font: "Arial";
    kopBandSha256: string;
    kopSourceSha256: string;
  };
  documents: SnapshotDocSummary[];
  snapshot: {
    activity: FrozenActivityInfo;
    kinds: DocumentKind[];
    byKind: Partial<Record<DocumentKind, FrozenKindSnapshot>>;
  };
};

const iso = (d: Date) => d.toISOString().slice(0, 10);
const isAuxKind = (k: DocumentKind): k is "SEMINAR_KIT" | "CHECKIN" => k === "SEMINAR_KIT" || k === "CHECKIN";
const ACTIVE_JOB_STATUSES = ["QUEUED", "RUNNING", "VERIFYING"] as const;

export function computeRecordDigestsSha256(
  entries: Array<{ recordId: string; signatureId: string; signatureSha256: string; integritySha256: string }>,
): string {
  const sorted = [...entries]
    .sort((a, b) => (a.recordId < b.recordId ? -1 : a.recordId > b.recordId ? 1 : 0))
    .map((e) => `${e.recordId}:${e.signatureId}:${e.signatureSha256}:${e.integritySha256}`);
  return createHash("sha256").update(sorted.join("\n")).digest("hex");
}

export function isSnapshotManifest(raw: unknown): raw is ArchiveManifestV2 {
  if (!raw || typeof raw !== "object") return false;
  const o = raw as Record<string, unknown>;
  return o.schema === 2 && o.archiveMode === "snapshot" && typeof o.snapshot === "object" && o.snapshot !== null;
}

/** Verifikasi keutuhan manifest snapshot terhadap `manifest_sha256`. Gagal → `ARCHIVE_INTEGRITY`. */
export function parseSnapshotManifest(raw: unknown, expectedSha256: string): ArchiveManifestV2 {
  const actualSha = createHash("sha256").update(canonicalJson(raw)).digest("hex");
  if (actualSha !== expectedSha256 || !isSnapshotManifest(raw)) {
    throw new AppError("ARCHIVE_INTEGRITY", { message: "Snapshot arsip tidak lolos pemeriksaan keutuhan. Hubungi pengelola sistem." });
  }
  return raw;
}

const ANOMALY_MESSAGE: Partial<Record<string, string>> = {
  NO_SESSIONS: "Belum ada sesi aktif pada kegiatan ini.",
  NO_ASSIGNMENTS: "Belum ada pengajar yang ditugaskan pada sesi mana pun.",
  SEKALI_SESSION_COUNT: "Konfigurasi sesi kegiatan tidak sesuai mode Sekali.",
};

async function collectKindSnapshot(
  tx: Tx,
  activity: FrozenActivityInfo,
  kind: DocumentKind,
): Promise<{ frozen: FrozenKindSnapshot; docSummary: SnapshotDocSummary }> {
  const aux = isAuxKind(kind);
  const optional = aux || kind === "NARASUMBER";
  const form = await tx.attendanceForm.findFirst({
    where: { activityId: activity.id, formType: kind, ...(optional ? { enabled: true } : {}) },
    select: { id: true, location: true },
  });
  if (!form) throw new AppError(optional ? "DOCUMENT_UNAVAILABLE" : "NOT_FOUND", { message: kind === "NARASUMBER" ? "Daftar hadir Narasumber tidak aktif pada kegiatan ini." : aux ? "Form pendukung tidak aktif pada kegiatan ini." : "Daftar hadir tidak ditemukan." });
  const rosterForm = aux ? await tx.attendanceForm.findFirst({ where: { activityId: activity.id, formType: "PESERTA" }, select: { id: true } }) : form;
  if (!rosterForm) throw new AppError("NOT_FOUND", { message: "Daftar hadir tidak ditemukan." });
  if (kind === "CHECKIN" && !form.location) throw new AppError("DOCUMENT_UNAVAILABLE", { message: "Lokasi check-in belum diisi." });

  const sessionRows = await tx.session.findMany({
    where: { activityId: activity.id, auxFormId: aux ? form.id : null },
    select: { id: true, localDate: true, endLocalDate: true, startTime: true, endTime: true, title: true, status: true },
  });
  const sessions: DocSession[] = sessionRows.map((s) => ({
    id: s.id,
    date: iso(s.localDate),
    endDate: iso(s.endLocalDate),
    start: s.startTime,
    end: s.endTime,
    title: s.title,
    status: s.status,
  }));

  const entryRows = await tx.$queryRaw<
    Array<{
      id: string;
      origin: "MASTER" | "MANUAL" | "LAINNYA";
      status: "ACTIVE" | "REMOVED";
      snap_name: string;
      snap_nip: string | null;
      snap_position_title: string;
      snap_unit_name: string;
      admin_order: bigint;
      name_order: bigint;
    }>
  >`
    SELECT e."id", e."origin", e."status", e."snap_name", e."snap_nip", e."snap_position_title", e."snap_unit_name",
           row_number() OVER (ORDER BY e."sort_key" COLLATE "C", e."id") AS admin_order,
           row_number() OVER (ORDER BY e."name_sort_key" COLLATE "C", e."id") AS name_order
    FROM "roster_entry" e
    WHERE e."activity_id" = ${activity.id}::uuid AND e."form_id" = ${rosterForm.id}::uuid`;
  const entries: DocEntry[] = entryRows.map((e) => ({
    id: e.id,
    origin: e.origin,
    status: e.status,
    identity: { name: e.snap_name, nip: e.snap_nip, position: e.snap_position_title, unit: e.snap_unit_name },
    adminOrder: Number(e.admin_order),
    nameOrder: Number(e.name_order),
  }));

  const assignments: DocAssignment[] =
    kind === "PENGAJAR"
      ? (await tx.sessionTeacher.findMany({ where: { activityId: activity.id }, select: { id: true, sessionId: true, rosterEntryId: true, position: true, status: true } })).map((x) => ({
          id: x.id,
          sessionId: x.sessionId,
          entryId: x.rosterEntryId,
          position: x.position,
          status: x.status,
        }))
      : [];

  const REC_SELECT = {
    id: true,
    sessionId: true,
    rosterEntryId: true,
    assignmentId: true,
    snapName: true,
    snapNip: true,
    snapPositionTitle: true,
    snapUnitName: true,
    sessionDate: true,
    sessionEndDate: true,
    sessionStart: true,
    sessionEnd: true,
    sessionTitle: true,
    kitItems: { select: { itemId: true, label: true, position: true, checked: true } },
  } as const;
  type RecRow = Prisma.AttendanceRecordGetPayload<{ select: typeof REC_SELECT }>;
  const recRows: RecRow[] = [];
  for (let cursor: string | null = null; ; ) {
    const page: RecRow[] = await tx.attendanceRecord.findMany({
      where: { activityId: activity.id, formId: form.id, status: "ACTIVE", ...(cursor ? { id: { gt: cursor } } : {}) },
      orderBy: { id: "asc" },
      take: SNAPSHOT_PAGE_ROWS,
      select: REC_SELECT,
    });
    for (const r of page) recRows.push(r);
    if (page.length < SNAPSHOT_PAGE_ROWS) break;
    cursor = page[page.length - 1]!.id;
    await yieldToEventLoop();
  }

  const kitNow = kind === "SEMINAR_KIT" ? await currentKit(tx, form.id) : null;
  const recordIds = recRows.map((r) => r.id);
  const verified = await verifyRecordSignaturesForSnapshot(activity.id, recordIds, tx);

  const records: DocRecord[] = new Array<DocRecord>(recRows.length);
  const digestEntries: Array<{ recordId: string; signatureId: string; signatureSha256: string; integritySha256: string }> = new Array(recRows.length);
  for (let i = 0; i < recRows.length; i++) {
    const r = recRows[i]!;
    const ref = verified.get(r.id)!;
    digestEntries[i] = { recordId: r.id, signatureId: ref.signatureId, signatureSha256: ref.signatureSha256, integritySha256: ref.integritySha256 };
    records[i] = {
      id: r.id,
      sessionId: r.sessionId,
      entryId: r.rosterEntryId,
      assignmentId: r.assignmentId,
      identity: { name: r.snapName, nip: r.snapNip, position: r.snapPositionTitle, unit: r.snapUnitName },
      session: { date: iso(r.sessionDate), endDate: iso(r.sessionEndDate), start: r.sessionStart, end: r.sessionEnd, title: r.sessionTitle },
      signatureRef: r.id,
      ...(kind === "SEMINAR_KIT" ? { kit: r.kitItems } : {}),
    };
    if ((i + 1) % SNAPSHOT_MAP_SLICE === 0) await yieldToEventLoop();
  }

  const auxMeta = aux ? { location: form.location, currentKit: (kitNow?.items ?? []).map((i) => ({ label: i.label })) } : undefined;
  const docSnapshot: DocumentSnapshot = {
    activity: { id: activity.id, name: activity.name, kind: activity.kind, categoryCode: activity.categoryCode, activityForm: activity.activityForm, organizer: activity.organizer, mode: activity.mode },
    kind,
    sessions,
    entries,
    assignments,
    records,
    ...(auxMeta ? { aux: auxMeta } : {}),
  };
  // Validasi model dokumen penuh sebelum commit (menangkap anomali tanpa meninggalkan FINAL parsial).
  const built = await buildOperationalDocumentStepwise(docSnapshot, "portrait");

  return {
    frozen: {
      sessions,
      entries,
      assignments,
      recordIds,
      recordSigDigestsSha256: computeRecordDigestsSha256(digestEntries),
      ...(auxMeta ? { aux: auxMeta } : {}),
    },
    docSummary: {
      kind,
      orientations: ["portrait", "landscape"],
      sectionCount: built.model.sections.length,
      rowCount: built.rows,
      signatureCount: built.signatures,
    },
  };
}

function toJobView(
  j: { id: string; status: "QUEUED" | "RUNNING" | "VERIFYING" | "SUCCEEDED" | "FAILED" | "CANCELLED"; docsTotal: number; docsDone: number; steps: unknown; requestedAt: Date; finishedAt: Date | null; errorMessage: string | null; cancelRequestedAt: Date | null },
  versionNo: number | null,
): JobView {
  return {
    id: j.id,
    status: j.status,
    docsTotal: j.docsTotal,
    docsDone: j.docsDone,
    steps: Array.isArray(j.steps) ? (j.steps as JobStep[]) : [],
    requestedAt: j.requestedAt.toISOString(),
    finishedAt: j.finishedAt?.toISOString() ?? null,
    errorMessage: j.errorMessage,
    cancelRequested: !!j.cancelRequestedAt,
    canCancel: false,
    archiveVersionNo: versionNo,
  };
}

/**
 * Finalisasi berbasis snapshot secara atomik (WP-4).
 * Tidak menjalankan Chromium, tidak membuat staging/blob PDF palsu, dan mempertahankan seluruh aturan bisnis M7.
 */
export async function finalizeActivitySnapshot(
  activityId: string,
  input: { version: number; reason: string; confirm: string; requestKey: string },
  actor: Actor,
  hooks: { beforeCommit?: () => Promise<void> | void } = {},
): Promise<JobView> {
  const why = String(input.reason ?? "").replace(/\s+/g, " ").trim();
  if (why.length < 3 || why.length > 500) {
    throw new AppError("VALIDATION_FAILED", { message: "Alasan finalisasi wajib diisi (3–500 karakter).", fields: { reason: "Alasan wajib diisi." } });
  }
  if (String(input.confirm ?? "").trim().toUpperCase() !== "FINAL") {
    throw new AppError("VALIDATION_FAILED", { message: 'Ketik "FINAL" untuk mengonfirmasi.', fields: { confirm: 'Ketik "FINAL".' } });
  }

  const existing = async (): Promise<JobView | null> => {
    const same = await db().finalizationJob.findUnique({ where: { requestKey: input.requestKey } });
    if (!same) return null;
    if (same.activityId !== activityId) throw new AppError("VALIDATION_FAILED");
    const v = same.archiveVersionId ? await db().documentArchiveVersion.findUnique({ where: { id: same.archiveVersionId }, select: { versionNo: true } }) : null;
    return toJobView(same, v?.versionNo ?? null);
  };

  const prior = await existing();
  if (prior) return prior;

  // Verifikasi aset kop baseline fail-closed sebelum transaksi tulis.
  const kop = await loadKop();

  try {
    const created = await db().$transaction(
      async (tx) => {
        // Kunci kegiatan FOR UPDATE: serialisasi dengan submitAttendance (FOR SHARE), void, reopen, dan klik ganda.
        const locked = await tx.$queryRaw<Array<{ status: string; version: number; final_version_no: number | null }>>`
          SELECT "status"::text AS "status", "version", "final_version_no"
          FROM "activity" WHERE "id" = ${activityId}::uuid AND "deleted_at" IS NULL FOR UPDATE`;
        const a = locked[0];
        if (!a) throw new AppError("NOT_FOUND", { message: "Kegiatan tidak ditemukan." });
        if (await tx.finalizationJob.findUnique({ where: { requestKey: input.requestKey }, select: { id: true } })) {
          return "DUPLICATE" as const;
        }
        if (a.version !== input.version) {
          throw new AppError("VERSION_CONFLICT", { message: "Data kegiatan berubah sejak dialog dibuka. Tinjau ulang ringkasan lalu coba lagi." });
        }
        if (await tx.finalizationJob.count({ where: { activityId, status: { in: [...ACTIVE_JOB_STATUSES] } } })) {
          throw new AppError("FINALIZATION_IN_PROGRESS");
        }
        const readiness = await finalizationReadiness(activityId, tx);
        if (!readiness.eligible) {
          throw new AppError("VALIDATION_FAILED", {
            message: `Kegiatan belum dapat difinalisasi: ${readiness.blockers.map((b) => b.message).join(" ")}`,
            fields: { finalize: "BLOCKED" },
          });
        }
        const fingerprint = await sourceFingerprint(activityId, tx);
        const now = (await tx.$queryRaw<Array<{ now: Date }>>`SELECT now() AS now`)[0]!.now;

        const actRow = await tx.activity.findUniqueOrThrow({
          where: { id: activityId },
          select: {
            id: true,
            name: true,
            kind: true,
            activityForm: true,
            organizerName: true,
            organizer: { select: { name: true } },
            location: true,
            startDate: true,
            endDate: true,
            attendanceMode: true,
            allowOther: true,
            category: { select: { code: true } },
          },
        });
        const activityInfo: FrozenActivityInfo = {
          id: actRow.id,
          name: actRow.name,
          kind: actRow.kind,
          categoryCode: actRow.category.code,
          categoryLabel: categoryLabel(actRow.category.code, actRow.activityForm),
          activityForm: actRow.activityForm,
          organizer: actRow.organizerName ?? actRow.organizer?.name ?? null,
          location: actRow.location,
          startDate: actRow.startDate ? iso(actRow.startDate) : null,
          endDate: actRow.endDate ? iso(actRow.endDate) : null,
          mode: actRow.attendanceMode,
          allowOther: actRow.allowOther,
        };

        const byKind: Partial<Record<DocumentKind, FrozenKindSnapshot>> = {};
        const docSummaries: SnapshotDocSummary[] = [];
        for (const kind of readiness.kinds as DocKind[]) {
          const collected = await collectKindSnapshot(tx, activityInfo, kind);
          byKind[kind] = collected.frozen;
          docSummaries.push(collected.docSummary);
        }

        const [prevAgg, voidedRows, activeCount, rosterCounts, activeSessionCount] = await Promise.all([
          tx.documentArchiveVersion.aggregate({ where: { activityId }, _max: { versionNo: true } }),
          tx.attendanceRecord.findMany({ where: { activityId, status: "VOIDED" }, select: { id: true }, orderBy: { id: "asc" } }),
          tx.attendanceRecord.count({ where: { activityId, status: "ACTIVE" } }),
          tx.rosterEntry.groupBy({ by: ["formType"], where: { activityId, status: "ACTIVE", origin: { not: "LAINNYA" } }, _count: { _all: true } }),
          tx.session.count({ where: { activityId, status: "ACTIVE", auxFormId: null } }),
        ]);

        const versionNo = (prevAgg._max.versionNo ?? 0) + 1;
        const jobId = randomUUID();
        const versionId = randomUUID();
        const rc = (ft: string) => rosterCounts.find((r) => r.formType === ft)?._count._all ?? 0;

        const manifest: ArchiveManifestV2 = {
          schema: 2,
          archiveMode: "snapshot",
          activityId,
          versionNo,
          jobId,
          snapshotAt: now.toISOString(),
          sourceFingerprint: fingerprint,
          finalizedBySession: actor.sessionId,
          reason: why,
          records: { active: activeCount, voided: voidedRows.length, voidedRecordIds: voidedRows.map((v) => v.id) },
          summary: {
            participants: actRow.kind === "PELATIHAN" ? rc("PESERTA") : rc("UMUM"),
            teachers: rc("PENGAJAR"),
            ...(readiness.kinds.includes("NARASUMBER") ? { speakers: rc("NARASUMBER") } : {}),
            sessions: activeSessionCount,
            activeRecords: activeCount,
            voidedRecords: voidedRows.length,
            forms: readiness.forms,
          },
          engine: {
            mode: "browser-print",
            templateVersion: SNAPSHOT_TEMPLATE_VERSION,
            app: process.env.npm_package_version ?? "absen-digital",
            node: process.version,
            font: "Arial",
            kopBandSha256: kop.sha256,
            kopSourceSha256: KOP_BASELINE.sha256,
          },
          documents: docSummaries,
          snapshot: {
            activity: activityInfo,
            kinds: readiness.kinds as DocumentKind[],
            byKind,
          },
        };

        const manifestJson = canonicalJson(manifest);
        const manifestSha256 = createHash("sha256").update(manifestJson).digest("hex");

        // Hook pengujian kegagalan & rollback atomik (no-op di produksi).
        await hooks.beforeCommit?.();

        const steps: JobStep[] = readiness.kinds.flatMap((kind) =>
          (["portrait", "landscape"] as const).map((orientation) => ({ kind, orientation, state: "done" as const })),
        );
        const docsTotal = steps.length;

        // Catat finalisasi snapshot pada `finalization_job` (diperlukan FK `document_archive_version.job_id` & idempotensi `request_key`).
        // Tidak ada antrean PDF worker, tidak ada `finalization_staging`, tidak ada `document_archive`/`document_archive_blob`.
        await tx.finalizationJob.create({
          data: {
            id: jobId,
            activityId,
            requestKey: input.requestKey,
            status: "VERIFYING",
            reason: why,
            requestedBySession: actor.sessionId,
            requestedAt: now,
            startedAt: now,
            sourceFingerprint: fingerprint,
            docsTotal,
            docsDone: docsTotal,
            steps,
          },
        });
        await tx.documentArchiveVersion.create({
          data: {
            id: versionId,
            activityId,
            versionNo,
            jobId,
            finalizedAt: now,
            finalizedBySession: actor.sessionId,
            reason: why,
            snapshotAt: now,
            sourceFingerprint: fingerprint,
            docCount: docsTotal,
            manifest: manifest as unknown as Prisma.InputJsonValue,
            manifestSha256,
          },
        });
        await tx.activity.update({
          where: { id: activityId },
          data: { status: "FINAL", finalVersionNo: versionNo, version: { increment: 1 } },
        });
        const finishedJob = await tx.finalizationJob.update({
          where: { id: jobId },
          data: { status: "SUCCEEDED", archiveVersionId: versionId, finishedAt: now, docsDone: docsTotal },
        });
        await recordAudit(
          {
            actorKind: "ADMIN",
            actorSessionId: actor.sessionId,
            action: "activity.finalize",
            entityType: "document_archive_version",
            entityId: versionId,
            activityId,
            reason: why,
            changes: {
              mode: "snapshot",
              templateVersion: SNAPSHOT_TEMPLATE_VERSION,
              versionNo,
              kinds: readiness.kinds,
              documents: docSummaries.map((d) => ({ kind: d.kind, sections: d.sectionCount, rows: d.rowCount, signatures: d.signatureCount })),
              activeRecords: activeCount,
              voidedReferenced: voidedRows.length,
              manifestSha256,
            },
            requestId: actor.requestId ?? null,
          },
          tx,
        );
        return toJobView(finishedJob, versionNo);
      },
      { timeout: 120_000, maxWait: 15_000 },
    );

    if (created === "DUPLICATE") return (await existing())!;
    logger.info("finalization.snapshot.succeeded", { activityId, versionNo: created.archiveVersionNo });
    return created;
  } catch (err) {
    const e = err as { code?: string; message?: string };
    if (e?.code === "P2002" || String(e?.message ?? "").includes("finalization_job_one_active")) {
      const dup = await existing();
      if (dup) return dup;
      throw new AppError("FINALIZATION_IN_PROGRESS");
    }
    let out: unknown = err;
    if (err instanceof SignatureIntegrityError) {
      logger.error("finalization.snapshot.signature_integrity", { activityId, missing: err.missing, mismatched: err.mismatched });
      out = new AppError("DOCUMENT_INCONSISTENT", { message: "Finalisasi dibatalkan karena ada tanda tangan yang tidak lolos pemeriksaan integritas. Hubungi pengelola sistem." });
    } else if (err instanceof DocumentBuildError) {
      const known = err.anomalies.length === 1 ? ANOMALY_MESSAGE[err.anomalies[0]!.code] : undefined;
      out = known ? new AppError("DOCUMENT_UNAVAILABLE", { message: known }) : new AppError("DOCUMENT_INCONSISTENT");
      if (!known) logger.error("finalization.snapshot.anomaly", { activityId, anomalies: err.anomalies });
    }
    const code = out instanceof AppError ? out.code : "INTERNAL";
    if (code !== "NOT_FOUND") {
      await recordAudit({
        actorKind: "ADMIN",
        actorSessionId: actor.sessionId,
        action: "activity.finalize.failed",
        entityType: "activity",
        entityId: activityId,
        activityId,
        reason: why,
        changes: { mode: "snapshot", code, archive: "rollback atomik; tidak ada status FINAL parsial" },
        requestId: actor.requestId ?? null,
      }).catch(() => undefined);
    }
    throw out;
  }
}
