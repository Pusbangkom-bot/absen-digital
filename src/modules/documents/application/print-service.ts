/**
 * M9.4 — Layanan Browser Print (dokumen operasional aktif & cetak ulang arsip berbasis snapshot).
 *
 * Prinsip keamanan & skalabilitas (WP-2, WP-3, WP-7, WP-8):
 * - Hanya admin terautentikasi (dipanggil dari Server Component / Route Handler yang memanggil `requireAdmin*`).
 * - Tidak memuat Chromium dan tidak menghasilkan/menyimpan binary PDF di server.
 * - Menggunakan `buildOperationalDocumentStepwise` dan `documentPrintCss` yang SAMA dengan baseline M6/M7.
 * - Data diambil bertahap: metadata + bagian (section) + batch tanda tangan (maks. `PRINT_SIGNATURE_BATCH_MAX`
 *   per permintaan) sehingga setiap respons HTTP tetap jauh di bawah batas payload Netlify (~6 MB) dan tanpa N+1.
 * - Arsip snapshot (`source = "archive"`) SELALU membaca snapshot beku dari `document_archive_version.manifest`
 *   (terverifikasi `manifest_sha256` & `recordSigDigestsSha256`) dan tidak pernah mengambil identitas terbaru dari
 *   Master Data Pegawai maupun baris mutable kegiatan setelah dibuka kembali.
 * - Tindakan membuka/menyiapkan cetak diaudit tanpa PII dan tanpa mengklaim file PDF berhasil disimpan browser.
 */
import { currentKit } from "@/modules/activities";
import { SignatureIntegrityError, signaturesForArchiveSnapshot, signaturesForDocument } from "@/modules/attendance";
import { recordAudit } from "@/modules/audit";
import {
  computeRecordDigestsSha256,
  parseSnapshotManifest,
  SNAPSHOT_TEMPLATE_VERSION,
  type ArchiveManifestV2,
  type FrozenKindSnapshot,
} from "@/modules/archive/application/snapshot-archive";
import { pdfEngine } from "@/shared/config/deploy-target";
import { db, Prisma } from "@/shared/db";
import { AppError } from "@/shared/errors";
import { logger } from "@/shared/logging/logger";
import type { ColumnDef, DocumentRow, DocumentSection, IdentityRow, Orientation } from "../domain/model";
import {
  DocumentBuildError,
  type DocAssignment,
  type DocEntry,
  type DocRecord,
  type DocSession,
  type DocumentKind,
  type DocumentSnapshot,
} from "../domain/operational";
import { loadKop } from "../infrastructure/assets";
import { evaluateHistoricalVisualParity, pngDataUri, type HistoricalVisualParity } from "../infrastructure/html-template";
import { inkViewBox, type ViewBox } from "../infrastructure/signature-trim";
import {
  buildOperationalDocumentStepwise,
  DOCUMENT_KIND_LABEL,
  SNAPSHOT_MAP_SLICE,
  SNAPSHOT_PAGE_ROWS,
  yieldToEventLoop,
  type Actor,
} from "./document-service";

export const PRINT_SIGNATURE_BATCH_MAX = 150;
export const PRINT_RECOMMEND_SECTION_ROWS = 5_000;
export const PRINT_RECOMMEND_SECTION_SIGS = 3_500;
export const PRINT_SECTION_CHUNK_ROWS = 3_500;

export type PrintSource = "live" | "archive";

export type PrintSectionSummary = {
  index: number;
  key: string;
  label: string;
  rowCount: number;
  signatureCount: number;
};

export type PrintableRow = {
  no: number;
  cells: DocumentRow["cells"];
  kit?: DocumentRow["kit"];
  signatureRecordId?: string;
};

export type PrintableSection = {
  key: string;
  title?: string;
  note?: string;
  identity: IdentityRow[];
  columns: ColumnDef[];
  rows: PrintableRow[];
};

export type PrintMeta = {
  source: PrintSource;
  activity: {
    id: string;
    name: string;
    kind: "PELATIHAN" | "NONPELATIHAN";
    status: "DRAF" | "DIPUBLIKASIKAN" | "FINAL";
    organizer: string | null;
    startDate: string | null;
    endDate: string | null;
  };
  kind: DocumentKind;
  kindLabel: string;
  orientation: Orientation;
  documentTitle: string;
  versionId: string | null;
  versionNo: number | null;
  finalizedAt: string | null;
  templateVersion: string;
  kopDataUri: string;
  kopBandSha256: string;
  /** G2: Verifikasi kesesuaian template & hash kop historis vs runtime (khusus sumber `archive`). */
  visualParity: HistoricalVisualParity | null;
  sections: PrintSectionSummary[];
  totalRows: number;
  totalSignatures: number;
  recommendSectionMode: boolean;
  asOf: string;
};

export type PrintSectionsResult = {
  sections: PrintableSection[];
  signatureRecordIds: string[];
  totalRows: number;
};

export type PrintSignatureItem = {
  recordId: string;
  dataUri: string;
  viewBox: ViewBox | null;
};

const iso = (d: Date) => d.toISOString().slice(0, 10);
const isAuxKind = (k: string): k is "SEMINAR_KIT" | "CHECKIN" => k === "SEMINAR_KIT" || k === "CHECKIN";
const SNAPSHOT_TX = { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 120_000, maxWait: 10_000 } as const;

const ANOMALY_MESSAGE: Partial<Record<string, string>> = {
  NO_SESSIONS: "Belum ada sesi aktif pada kegiatan ini.",
  NO_ASSIGNMENTS: "Belum ada pengajar yang ditugaskan pada sesi mana pun.",
  SEKALI_SESSION_COUNT: "Konfigurasi sesi kegiatan tidak sesuai mode Sekali.",
};

function assertPrintAllowed(): void {
  if (pdfEngine() === "unavailable") throw new AppError("PDF_ENGINE_UNAVAILABLE");
}

function sectionLabelOf(s: DocumentSection, idx: number): string {
  const mapel = s.identity.find((i) => i.label === "Mata Pelatihan")?.value;
  const hari = s.identity.find((i) => i.label === "Hari & Tanggal")?.value;
  const waktu = s.identity.find((i) => i.label === "Waktu")?.value;
  const parts = [mapel && mapel !== "-" ? mapel : null, hari, waktu].filter(Boolean);
  return parts.length ? `Bagian ${idx + 1} — ${parts.join(" · ")}` : `Bagian ${idx + 1}`;
}

function toPrintableSection(s: DocumentSection): PrintableSection {
  return {
    key: s.key,
    ...(s.title ? { title: s.title } : {}),
    ...(s.note ? { note: s.note } : {}),
    identity: s.identity,
    columns: s.columns,
    rows: s.rows.map((r) => ({
      no: r.no,
      cells: r.cells,
      ...(r.kit ? { kit: r.kit } : {}),
      ...(r.signatureRef ? { signatureRecordId: r.signatureRef } : {}),
    })),
  };
}

/** Muat snapshot dokumen AKTIF tanpa byte PNG tanda tangan (ringan untuk metadata & bagian cetak). */
async function loadLiveSnapshotLight(
  activityId: string,
  kind: DocumentKind,
  onlySessionIds?: Set<string> | null,
): Promise<{
  snapshot: DocumentSnapshot;
  asOf: Date;
  activity: PrintMeta["activity"];
}> {
  return db().$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
      const now = (await tx.$queryRaw<Array<{ now: Date }>>`SELECT now() AS now`)[0]!.now;
      const a = await tx.activity.findFirst({
        where: { id: activityId, deletedAt: null },
        select: {
          id: true,
          name: true,
          kind: true,
          status: true,
          activityForm: true,
          category: { select: { code: true } },
          organizerName: true,
          organizer: { select: { name: true } },
          attendanceMode: true,
          startDate: true,
          endDate: true,
          documentsClearedAt: true,
        },
      });
      if (!a) throw new AppError("NOT_FOUND", { message: "Kegiatan tidak ditemukan." });
      if (a.status === "DRAF") throw new AppError("DOCUMENT_UNAVAILABLE", { message: "Dokumen tersedia setelah kegiatan dipublikasikan." });
      if (a.documentsClearedAt) throw new AppError("DOCUMENT_UNAVAILABLE", { message: "Dokumen kegiatan uji coba ini sudah dibersihkan dan tidak tersedia." });
      if (a.status === "FINAL") throw new AppError("DOCUMENT_UNAVAILABLE", { message: "Kegiatan sudah final. Cetak ulang dokumen melalui Arsip Final." });

      const allowed: DocumentKind[] = a.kind === "PELATIHAN" ? ["PESERTA", "PENGAJAR", "SEMINAR_KIT", "CHECKIN"] : ["UMUM", "NARASUMBER"];
      if (!allowed.includes(kind)) throw new AppError("VALIDATION_FAILED", { message: "Jenis dokumen tidak sesuai dengan kegiatan." });
      const aux = isAuxKind(kind);
      const optional = aux || kind === "NARASUMBER";
      const form = await tx.attendanceForm.findFirst({ where: { activityId, formType: kind, ...(optional ? { enabled: true } : {}) }, select: { id: true, location: true } });
      if (!form) throw new AppError(optional ? "DOCUMENT_UNAVAILABLE" : "NOT_FOUND", { message: kind === "NARASUMBER" ? "Daftar hadir Narasumber tidak aktif pada kegiatan ini." : aux ? "Form tidak aktif pada kegiatan ini." : "Daftar hadir tidak ditemukan." });
      const rosterForm = aux ? await tx.attendanceForm.findFirst({ where: { activityId, formType: "PESERTA" }, select: { id: true } }) : form;
      if (!rosterForm) throw new AppError("NOT_FOUND", { message: "Daftar hadir tidak ditemukan." });
      if (kind === "CHECKIN" && !form.location) throw new AppError("DOCUMENT_UNAVAILABLE", { message: "Lokasi check-in belum diisi." });

      const sessionRows = await tx.session.findMany({
        where: { activityId, auxFormId: aux ? form.id : null },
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
        WHERE e."activity_id" = ${activityId}::uuid AND e."form_id" = ${rosterForm.id}::uuid`;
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
          ? (await tx.sessionTeacher.findMany({ where: { activityId }, select: { id: true, sessionId: true, rosterEntryId: true, position: true, status: true } })).map((x) => ({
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
      const sessionFilter = onlySessionIds && onlySessionIds.size > 0 ? { sessionId: { in: [...onlySessionIds] } } : {};
      for (let cursor: string | null = null; ; ) {
        const page: RecRow[] = await tx.attendanceRecord.findMany({
          where: { activityId, formId: form.id, status: "ACTIVE", ...sessionFilter, ...(cursor ? { id: { gt: cursor } } : {}) },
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
      const records: DocRecord[] = new Array<DocRecord>(recRows.length);
      for (let i = 0; i < recRows.length; i++) {
        const r = recRows[i]!;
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

      const organizer = a.organizerName ?? a.organizer?.name ?? null;
      return {
        snapshot: {
          activity: { id: a.id, name: a.name, kind: a.kind, categoryCode: a.category.code, activityForm: a.activityForm, organizer, mode: a.attendanceMode },
          kind,
          sessions,
          entries,
          assignments,
          records,
          ...(aux ? { aux: { location: form.location, currentKit: (kitNow?.items ?? []).map((i) => ({ label: i.label })) } } : {}),
        },
        asOf: now,
        activity: {
          id: a.id,
          name: a.name,
          kind: a.kind,
          status: a.status,
          organizer,
          startDate: a.startDate ? iso(a.startDate) : null,
          endDate: a.endDate ? iso(a.endDate) : null,
        },
      };
    },
    SNAPSHOT_TX,
  );
}

/** Muat dan verifikasi arsip snapshot immutable dari `document_archive_version`. */
async function loadVerifiedArchiveVersion(
  activityId: string,
  versionId: string,
): Promise<{
  version: { id: string; versionNo: number; finalizedAt: Date; snapshotAt: Date };
  manifest: ArchiveManifestV2;
  activityStatus: "DRAF" | "DIPUBLIKASIKAN" | "FINAL";
}> {
  const [v, act] = await Promise.all([
    db().documentArchiveVersion.findFirst({
      where: { id: versionId, activityId },
      select: { id: true, versionNo: true, finalizedAt: true, snapshotAt: true, manifest: true, manifestSha256: true },
    }),
    db().activity.findUnique({ where: { id: activityId }, select: { status: true } }),
  ]);
  if (!v || !act) throw new AppError("NOT_FOUND", { message: "Versi arsip tidak ditemukan pada kegiatan ini." });
  const manifest = parseSnapshotManifest(v.manifest, v.manifestSha256);
  return { version: { id: v.id, versionNo: v.versionNo, finalizedAt: v.finalizedAt, snapshotAt: v.snapshotAt }, manifest, activityStatus: act.status };
}

/** Rekonstruksi `DocumentSnapshot` dari snapshot beku + baris `attendance_record` append-only yang direferensikan. */
async function buildDocumentSnapshotFromArchive(
  manifest: ArchiveManifestV2,
  kind: DocumentKind,
  onlySessionIds?: Set<string> | null,
): Promise<DocumentSnapshot> {
  const frozen: FrozenKindSnapshot | undefined = manifest.snapshot.byKind[kind];
  if (!frozen) throw new AppError("DOCUMENT_UNAVAILABLE", { message: "Jenis dokumen tidak tersedia pada versi arsip ini." });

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
    integritySha256: true,
    signature: { select: { id: true, sha256: true } },
    kitItems: { select: { itemId: true, label: true, position: true, checked: true } },
  } as const;
  type RecRow = Prisma.AttendanceRecordGetPayload<{ select: typeof REC_SELECT }>;

  const allIds = frozen.recordIds;
  const loadedRows: RecRow[] = [];
  for (let i = 0; i < allIds.length; i += SNAPSHOT_PAGE_ROWS) {
    const chunk = allIds.slice(i, i + SNAPSHOT_PAGE_ROWS);
    const rows: RecRow[] = await db().attendanceRecord.findMany({
      where: {
        activityId: manifest.activityId,
        id: { in: chunk },
        ...(onlySessionIds && onlySessionIds.size > 0 ? { sessionId: { in: [...onlySessionIds] } } : {}),
      },
      select: REC_SELECT,
    });
    for (const r of rows) loadedRows.push(r);
    await yieldToEventLoop();
  }

  // Bila memuat seluruh record (bukan subset sesi), verifikasi digest lengkap terhadap snapshot manifest.
  if (!onlySessionIds || onlySessionIds.size === 0) {
    if (loadedRows.length !== allIds.length) {
      throw new AppError("ARCHIVE_INTEGRITY", { message: "Sebagian catatan arsip tidak ditemukan. Hubungi pengelola sistem." });
    }
    const digest = computeRecordDigestsSha256(
      loadedRows.map((r) => ({
        recordId: r.id,
        signatureId: r.signature.id,
        signatureSha256: r.signature.sha256,
        integritySha256: r.integritySha256,
      })),
    );
    if (digest !== frozen.recordSigDigestsSha256) {
      throw new AppError("ARCHIVE_INTEGRITY", { message: "Pemeriksaan keutuhan referensi catatan arsip gagal." });
    }
  }

  const records: DocRecord[] = new Array<DocRecord>(loadedRows.length);
  for (let i = 0; i < loadedRows.length; i++) {
    const r = loadedRows[i]!;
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

  const act = manifest.snapshot.activity;
  return {
    activity: { id: act.id, name: act.name, kind: act.kind, categoryCode: act.categoryCode, activityForm: act.activityForm, organizer: act.organizer, mode: act.mode },
    kind,
    sessions: frozen.sessions,
    entries: frozen.entries,
    assignments: frozen.assignments,
    records,
    ...(frozen.aux ? { aux: frozen.aux } : {}),
  };
}

function mapBuildError(err: unknown, activityId: string, kind: DocumentKind): never {
  if (err instanceof DocumentBuildError) {
    const known = err.anomalies.length === 1 ? ANOMALY_MESSAGE[err.anomalies[0]!.code] : undefined;
    if (!known) logger.error("document.print.anomaly", { activityId, kind, anomalies: err.anomalies });
    throw known ? new AppError("DOCUMENT_UNAVAILABLE", { message: known }) : new AppError("DOCUMENT_INCONSISTENT");
  }
  throw err;
}

/** Membaca `templateVersion` historis dari arsip snapshot untuk URL stylesheet `/cetak/dokumen/style.css`. */
export async function resolveArchiveTemplateVersion(activityId: string, versionId: string): Promise<string> {
  const rows = await db().$queryRaw<Array<{ tv: string | null }>>`
    SELECT "manifest"->'engine'->>'templateVersion' AS tv
    FROM "document_archive_version"
    WHERE "id" = ${versionId}::uuid AND "activity_id" = ${activityId}::uuid
    LIMIT 1`;
  const tv = rows[0]?.tv?.trim();
  return tv && /^[a-z0-9._-]{1,64}$/i.test(tv) ? tv : SNAPSHOT_TEMPLATE_VERSION;
}

/**
 * Memuat metadata halaman cetak (kop terverifikasi, daftar bagian, jumlah baris & tanda tangan).
 * Mencatat audit `document.print_open` atau `archive.print_open` (tanpa PII, tanpa klaim PDF tersimpan).
 */
export async function loadPrintMeta(
  params: { activityId: string; source: PrintSource; versionId?: string | null; kind: DocumentKind; orientation: Orientation },
  actor: Actor,
): Promise<PrintMeta> {
  assertPrintAllowed();
  const kop = await loadKop();
  const kopDataUri = pngDataUri(kop.bytes);

  if (params.source === "live") {
    const loaded = await loadLiveSnapshotLight(params.activityId, params.kind);
    let built;
    try {
      built = await buildOperationalDocumentStepwise(loaded.snapshot, params.orientation);
    } catch (err) {
      mapBuildError(err, params.activityId, params.kind);
    }
    const sections: PrintSectionSummary[] = built.model.sections.map((s, idx) => ({
      index: idx,
      key: s.key,
      label: sectionLabelOf(s, idx),
      rowCount: s.rows.length,
      signatureCount: s.rows.filter((r) => !!r.signatureRef).length,
    }));
    const recommendSectionMode = built.rows > PRINT_RECOMMEND_SECTION_ROWS || built.signatures > PRINT_RECOMMEND_SECTION_SIGS;
    await recordAudit({
      actorKind: "ADMIN",
      actorSessionId: actor.sessionId,
      action: "document.print_open",
      entityType: "activity",
      entityId: params.activityId,
      activityId: params.activityId,
      changes: {
        source: "live",
        kind: params.kind,
        orientation: params.orientation,
        sections: sections.length,
        rows: built.rows,
        signatures: built.signatures,
        templateVersion: SNAPSHOT_TEMPLATE_VERSION,
        kop_sha256: kop.sourceSha256,
      },
      requestId: actor.requestId ?? null,
    });
    return {
      source: "live",
      activity: loaded.activity,
      kind: params.kind,
      kindLabel: DOCUMENT_KIND_LABEL[params.kind],
      orientation: params.orientation,
      documentTitle: `${DOCUMENT_KIND_LABEL[params.kind]} — ${loaded.activity.name}`,
      versionId: null,
      versionNo: null,
      finalizedAt: null,
      templateVersion: SNAPSHOT_TEMPLATE_VERSION,
      kopDataUri,
      kopBandSha256: kop.sha256,
      visualParity: null,
      sections,
      totalRows: built.rows,
      totalSignatures: built.signatures,
      recommendSectionMode,
      asOf: loaded.asOf.toISOString(),
    };
  }

  if (!params.versionId) throw new AppError("VALIDATION_FAILED", { message: "Versi arsip wajib dipilih." });
  const { version, manifest, activityStatus } = await loadVerifiedArchiveVersion(params.activityId, params.versionId);
  const docSnap = await buildDocumentSnapshotFromArchive(manifest, params.kind);
  let built;
  try {
    built = await buildOperationalDocumentStepwise(docSnap, params.orientation);
  } catch (err) {
    mapBuildError(err, params.activityId, params.kind);
  }
  const sections: PrintSectionSummary[] = built.model.sections.map((s, idx) => ({
    index: idx,
    key: s.key,
    label: sectionLabelOf(s, idx),
    rowCount: s.rows.length,
    signatureCount: s.rows.filter((r) => !!r.signatureRef).length,
  }));
  const recommendSectionMode = built.rows > PRINT_RECOMMEND_SECTION_ROWS || built.signatures > PRINT_RECOMMEND_SECTION_SIGS;
  const visualParity = evaluateHistoricalVisualParity({
    recordedTemplateVersion: manifest.engine.templateVersion,
    recordedKopBandSha256: manifest.engine.kopBandSha256,
    recordedKopSourceSha256: manifest.engine.kopSourceSha256,
    currentKopBandSha256: kop.sha256,
    currentKopSourceSha256: kop.sourceSha256,
  });
  await recordAudit({
    actorKind: "ADMIN",
    actorSessionId: actor.sessionId,
    action: "archive.print_open",
    entityType: "document_archive_version",
    entityId: version.id,
    activityId: params.activityId,
    changes: {
      source: "archive",
      versionNo: version.versionNo,
      kind: params.kind,
      orientation: params.orientation,
      sections: sections.length,
      rows: built.rows,
      signatures: built.signatures,
      templateVersion: manifest.engine.templateVersion,
      renderedTemplateVersion: visualParity.renderedTemplateVersion,
      templateMatched: visualParity.templateMatched,
      kopMatched: visualParity.kopMatched,
      recordedKopBandSha256: manifest.engine.kopBandSha256,
      kop_sha256: kop.sourceSha256,
    },
    requestId: actor.requestId ?? null,
  });
  const act = manifest.snapshot.activity;
  return {
    source: "archive",
    activity: {
      id: act.id,
      name: act.name,
      kind: act.kind,
      status: activityStatus,
      organizer: act.organizer,
      startDate: act.startDate,
      endDate: act.endDate,
    },
    kind: params.kind,
    kindLabel: DOCUMENT_KIND_LABEL[params.kind],
    orientation: params.orientation,
    documentTitle: `Arsip v${version.versionNo} — ${DOCUMENT_KIND_LABEL[params.kind]} — ${act.name}`,
    versionId: version.id,
    versionNo: version.versionNo,
    finalizedAt: version.finalizedAt.toISOString(),
    templateVersion: manifest.engine.templateVersion,
    kopDataUri,
    kopBandSha256: kop.sha256,
    visualParity,
    sections,
    totalRows: built.rows,
    totalSignatures: built.signatures,
    recommendSectionMode,
    asOf: version.snapshotAt.toISOString(),
  };
}

/**
 * Memuat isi bagian (section) dokumen cetak (tanpa byte PNG tanda tangan).
 * Klien dapat meminta subset `sectionKeys` agar setiap respons JSON tetap kecil (< batas payload Netlify).
 */
export async function loadPrintSections(params: {
  activityId: string;
  source: PrintSource;
  versionId?: string | null;
  kind: DocumentKind;
  orientation: Orientation;
  sectionKeys?: string[] | null;
}): Promise<PrintSectionsResult> {
  assertPrintAllowed();
  const wanted = params.sectionKeys && params.sectionKeys.length > 0 ? new Set(params.sectionKeys) : null;

  let docSnap: DocumentSnapshot;
  if (params.source === "live") {
    const uuidFilter = wanted && [...wanted].every((k) => /^[0-9a-f-]{36}$/i.test(k)) ? wanted : null;
    docSnap = (await loadLiveSnapshotLight(params.activityId, params.kind, uuidFilter)).snapshot;
    if (uuidFilter && (params.kind === "PESERTA" || ((params.kind === "UMUM" || params.kind === "NARASUMBER") && docSnap.activity.mode === "HARIAN"))) {
      docSnap = { ...docSnap, sessions: docSnap.sessions.filter((s) => uuidFilter.has(s.id)) };
    }
  } else {
    if (!params.versionId) throw new AppError("VALIDATION_FAILED", { message: "Versi arsip wajib dipilih." });
    const { manifest } = await loadVerifiedArchiveVersion(params.activityId, params.versionId);
    const uuidFilter = wanted && [...wanted].every((k) => /^[0-9a-f-]{36}$/i.test(k)) ? wanted : null;
    docSnap = await buildDocumentSnapshotFromArchive(manifest, params.kind, uuidFilter);
    if (uuidFilter && (params.kind === "PESERTA" || ((params.kind === "UMUM" || params.kind === "NARASUMBER") && docSnap.activity.mode === "HARIAN"))) {
      docSnap = { ...docSnap, sessions: docSnap.sessions.filter((s) => uuidFilter.has(s.id)) };
    }
  }

  let built;
  try {
    built = await buildOperationalDocumentStepwise(docSnap, params.orientation);
  } catch (err) {
    mapBuildError(err, params.activityId, params.kind);
  }

  const chosen = wanted ? built.model.sections.filter((s) => wanted.has(s.key)) : built.model.sections;
  const printable = chosen.map(toPrintableSection);
  const sigIds: string[] = [];
  let totalRows = 0;
  for (const s of printable) {
    totalRows += s.rows.length;
    for (const r of s.rows) {
      if (r.signatureRecordId) sigIds.push(r.signatureRecordId);
    }
  }
  return { sections: printable, signatureRecordIds: [...new Set(sigIds)], totalRows };
}

/**
 * Memuat satu batch tanda tangan terverifikasi untuk halaman cetak admin (maks. `PRINT_SIGNATURE_BATCH_MAX`).
 * Tidak ada endpoint publik; setiap `recordId` diverifikasi milik kegiatan (dan versi snapshot untuk arsip).
 */
export async function loadPrintSignatureBatch(params: {
  activityId: string;
  source: PrintSource;
  versionId?: string | null;
  kind: DocumentKind;
  recordIds: string[];
}): Promise<{ items: PrintSignatureItem[] }> {
  assertPrintAllowed();
  const ids = [...new Set(params.recordIds)];
  if (ids.length === 0) return { items: [] };
  if (ids.length > PRINT_SIGNATURE_BATCH_MAX) {
    throw new AppError("VALIDATION_FAILED", { message: `Maksimal ${PRINT_SIGNATURE_BATCH_MAX} tanda tangan per permintaan.` });
  }

  if (params.source === "live") {
    const act = await db().activity.findFirst({ where: { id: params.activityId, deletedAt: null }, select: { status: true, documentsClearedAt: true } });
    if (!act) throw new AppError("NOT_FOUND", { message: "Kegiatan tidak ditemukan." });
    if (act.status !== "DIPUBLIKASIKAN" || act.documentsClearedAt) throw new AppError("DOCUMENT_UNAVAILABLE");
    let pngs: Map<string, Buffer>;
    try {
      pngs = await signaturesForDocument(params.activityId, ids);
    } catch (err) {
      if (err instanceof SignatureIntegrityError) {
        logger.error("document.print.signature_integrity", { activityId: params.activityId, kind: params.kind, missing: err.missing, mismatched: err.mismatched });
        throw new AppError("DOCUMENT_INCONSISTENT", { message: "Tanda tangan tidak lolos pemeriksaan integritas. Hubungi pengelola sistem." });
      }
      throw err;
    }
    const items: PrintSignatureItem[] = [];
    let n = 0;
    for (const id of ids) {
      const png = pngs.get(id)!;
      items.push({ recordId: id, dataUri: pngDataUri(png), viewBox: inkViewBox(png) });
      if (++n % 25 === 0) await yieldToEventLoop();
    }
    return { items };
  }

  if (!params.versionId) throw new AppError("VALIDATION_FAILED", { message: "Versi arsip wajib dipilih." });
  const { manifest } = await loadVerifiedArchiveVersion(params.activityId, params.versionId);
  const frozen = manifest.snapshot.byKind[params.kind];
  if (!frozen) throw new AppError("DOCUMENT_UNAVAILABLE", { message: "Jenis dokumen tidak tersedia pada versi arsip ini." });
  const allowedSet = new Set(frozen.recordIds);
  if (ids.some((id) => !allowedSet.has(id))) {
    throw new AppError("NOT_FOUND", { message: "Referensi tanda tangan tidak termasuk dalam versi arsip ini." });
  }
  let sigs: Map<string, { png: Buffer; signatureId: string; signatureSha256: string; integritySha256: string }>;
  try {
    sigs = await signaturesForArchiveSnapshot(params.activityId, ids);
  } catch (err) {
    if (err instanceof SignatureIntegrityError) {
      logger.error("archive.print.signature_integrity", { activityId: params.activityId, versionId: params.versionId, missing: err.missing, mismatched: err.mismatched });
      throw new AppError("ARCHIVE_INTEGRITY", { message: "Tanda tangan pada arsip tidak lolos pemeriksaan integritas. Hubungi pengelola sistem." });
    }
    throw err;
  }
  const items: PrintSignatureItem[] = [];
  let n = 0;
  for (const id of ids) {
    const entry = sigs.get(id)!;
    items.push({ recordId: id, dataUri: pngDataUri(entry.png), viewBox: inkViewBox(entry.png) });
    if (++n % 25 === 0) await yieldToEventLoop();
  }
  return { items };
}
