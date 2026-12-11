/**
 * Official Document Engine M6 — dokumen daftar hadir OPERASIONAL (dinamis, admin saja, tanpa penyimpanan).
 *
 * Kontrak (docs/milestones/M6/02):
 * - Satu unduhan = satu snapshot DB: transaksi REPEATABLE READ + READ ONLY; transaksi SELESAI sebelum Chromium.
 * - Join lewat ID stabil dengan lingkup kegiatan/form pada setiap query; tanda tangan lewat kontrak modul attendance
 *   `signaturesForDocument` (batch, verifikasi integritas, transaksi yang sama).
 * - Kegiatan DRAF tidak diterbitkan; kegiatan terhapus logis = 404; anomali = 409 aman (tanpa PDF kosong).
 * - Tidak ada cache/berkas PDF persisten; byte PNG hanya di memori selama render.
 * - Audit hasil (sukses/gagal) SETELAH render, tanpa NIP/nama/isi dokumen.
 */
import { categoryFilterCodes, categoryLabel, currentKit } from "@/modules/activities";
import { signaturesForDocument, SignatureIntegrityError } from "@/modules/attendance";
import { recordAudit } from "@/modules/audit";
import { pdfEngine, type PdfEngine } from "@/shared/config/deploy-target";
import { db, Prisma } from "@/shared/db";
import { AppError } from "@/shared/errors";
import { logger } from "@/shared/logging/logger";
import type { Orientation } from "../domain/model";
import { DocumentBuildError, operationalDocumentSteps, sectionCount, type DocumentBuild, type DocAssignment, type DocEntry, type DocRecord, type DocSession, type DocumentKind, type DocumentSnapshot, type SessionTally } from "../domain/operational";
import { loadKop } from "../infrastructure/assets";
import { RenderAbortedError, RendererBusyError } from "../infrastructure/chromium-renderer";
import { renderSectioned } from "./sectioned-render";

type Tx = Prisma.TransactionClient;
export type Actor = { sessionId: string | null; requestId?: string | null };
type ActivityStatus = "DRAF" | "DIPUBLIKASIKAN" | "FINAL";

const iso = (d: Date) => d.toISOString().slice(0, 10);
const WIB = 7 * 3600_000;
const wibDate = (d: Date) => new Date(d.getTime() + WIB).toISOString().slice(0, 10);

/** Batas waktu snapshot (baca) — terpisah dari batas render. */
const SNAPSHOT_TX = { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 120_000, maxWait: 10_000 } as const;

async function readOnly<T>(fn: (tx: Tx, now: Date) => Promise<T>, timeout = 20_000): Promise<T> {
  return db().$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
      const now = (await tx.$queryRaw<Array<{ now: Date }>>`SELECT now() AS now`)[0]!.now;
      return fn(tx, now);
    },
    { ...SNAPSHOT_TX, timeout },
  );
}

export const DOCUMENT_KIND_LABEL: Record<DocumentKind, string> = { PESERTA: "Daftar Hadir Peserta", PENGAJAR: "Daftar Hadir Pengajar", UMUM: "Daftar Hadir", NARASUMBER: "Daftar Hadir Narasumber", SEMINAR_KIT: "Daftar Penerimaan Seminar Kit", CHECKIN: "Daftar Check-in" };
const CLEARED_REASON = "Dokumen kegiatan uji coba ini sudah dibersihkan dan tidak tersedia untuk diunduh.";
const CLEARED_CARD = "Sudah dibersihkan; tidak tersedia untuk diunduh.";
const isAuxKind = (k: string): k is "SEMINAR_KIT" | "CHECKIN" => k === "SEMINAR_KIT" || k === "CHECKIN";

async function liveActivity(tx: Tx, id: string) {
  const a = await tx.activity.findFirst({
    where: { id, deletedAt: null },
    select: { id: true, name: true, kind: true, status: true, activityForm: true, category: { select: { code: true } }, organizerName: true, organizer: { select: { name: true } }, attendanceMode: true, startDate: true, endDate: true, allowOther: true, documentsClearedAt: true, trialMarkedAt: true },
  });
  if (!a) throw new AppError("NOT_FOUND", { message: "Kegiatan tidak ditemukan." });
  return a;
}

// ── Katalog (UI tab Dokumen) ─────────────────────────────────────────────────

export type CatalogItem = {
  kind: DocumentKind;
  label: string;
  /** Jumlah bagian dari data nyata (peserta/umum = sesi aktif; pengajar = hari dengan penugasan). */
  sections: number;
  /** Sesi aktif (tidak dibatalkan). */
  sessions: number;
  available: boolean;
  unavailableReason: string | null;
  /** Pengajar: sesi aktif tanpa penugasan aktif (peringatan UI, bukan baris palsu). */
  unassignedSessions: number;
  /** M6.1: jendela form pendukung. */
  window?: { date: string; endDate: string; start: string; end: string } | null;
};

export type DocumentCatalog = {
  activity: { id: string; name: string; kind: "PELATIHAN" | "NONPELATIHAN"; status: ActivityStatus; mode: "SEKALI" | "HARIAN" | null; cleared: boolean };
  pdfEngine: PdfEngine;
  items: CatalogItem[];
  cancelledSessions: number;
};

export async function documentCatalog(activityId: string): Promise<DocumentCatalog> {
  return readOnly(async (tx) => {
    const a = await liveActivity(tx, activityId);
    const sessions = await tx.session.findMany({ where: { activityId, auxFormId: null }, select: { id: true, localDate: true, status: true } });
    const asg = a.kind === "PELATIHAN" ? await tx.sessionTeacher.findMany({ where: { activityId, status: "ACTIVE", rosterEntry: { status: "ACTIVE" } }, select: { sessionId: true } }) : [];
    const assigned = new Set(asg.map((x) => x.sessionId));
    const ses = sessions.map((s) => ({ id: s.id, date: iso(s.localDate), status: s.status }));
    const active = ses.filter((s) => s.status === "ACTIVE");
    const narasumberEnabled =
      a.kind === "NONPELATIHAN"
        ? !!(await tx.attendanceForm.findFirst({ where: { activityId, formType: "NARASUMBER", enabled: true }, select: { id: true } }))
        : false;
    const kinds: DocumentKind[] = a.kind === "PELATIHAN" ? ["PESERTA", "PENGAJAR"] : narasumberEnabled ? ["UMUM", "NARASUMBER"] : ["UMUM"];
    // M6.1: kartu hanya untuk form pendukung yang AKTIF.
    const auxForms = a.kind === "PELATIHAN" ? await tx.attendanceForm.findMany({ where: { activityId, formType: { in: ["SEMINAR_KIT", "CHECKIN"] }, enabled: true }, select: { id: true, formType: true, location: true, auxWindows: { select: { localDate: true, endLocalDate: true, startTime: true, endTime: true, status: true } } }, orderBy: { formType: "desc" } }) : [];
    const auxItems: CatalogItem[] = auxForms.map((f) => {
      const w = f.auxWindows[0];
      const reason = a.documentsClearedAt ? CLEARED_CARD : a.status === "DRAF" ? "Dokumen tersedia setelah kegiatan dipublikasikan." : !w ? "Jadwal pengisian belum diatur." : f.formType === "CHECKIN" && !f.location ? "Lokasi check-in belum diisi." : null;
      return {
        kind: f.formType as DocumentKind,
        label: DOCUMENT_KIND_LABEL[f.formType as DocumentKind],
        sections: w ? 1 : 0,
        sessions: w ? 1 : 0,
        available: reason === null,
        unavailableReason: reason,
        unassignedSessions: 0,
        window: w ? { date: iso(w.localDate), endDate: iso(w.endLocalDate), start: w.startTime, end: w.endTime } : null,
      };
    });
    const items = kinds.map((kind): CatalogItem => {
      const sections = sectionCount(kind, ses, assigned);
      let reason: string | null = null;
      if (a.documentsClearedAt) reason = CLEARED_CARD;
      else if (a.status === "DRAF") reason = "Dokumen tersedia setelah kegiatan dipublikasikan.";
      else if (!active.length) reason = "Belum ada sesi aktif pada kegiatan ini.";
      else if (kind === "PENGAJAR" && sections === 0) reason = "Belum ada pengajar yang ditugaskan pada sesi mana pun.";
      return {
        kind,
        label: kind === "UMUM" && narasumberEnabled ? "Daftar Hadir Peserta" : DOCUMENT_KIND_LABEL[kind],
        sections,
        sessions: active.length,
        available: reason === null,
        unavailableReason: reason,
        unassignedSessions: kind === "PENGAJAR" ? active.filter((s) => !assigned.has(s.id)).length : 0,
      };
    });
    return { activity: { id: a.id, name: a.name, kind: a.kind, status: a.status, mode: a.attendanceMode, cleared: !!a.documentsClearedAt }, pdfEngine: pdfEngine(), items: [...items, ...auxItems], cancelledSessions: ses.length - active.length };
  });
}

// ── Pusat Dokumen & Arsip ────────────────────────────────────────────────────

export type DocumentCenterStatus = "BERLANGSUNG" | "TERJADWAL" | "SELESAI" | "FINAL";
export type DocumentCenterQuery = { q?: string | null; category?: string | null; organizerId?: string | null; status?: DocumentCenterStatus | null; from?: string | null; to?: string | null; page?: number };
export type DocumentCenterItem = {
  id: string;
  name: string;
  kind: "PELATIHAN" | "NONPELATIHAN";
  category: string;
  organizerName: string | null;
  startDate: string | null;
  endDate: string | null;
  status: ActivityStatus;
  phase: DocumentCenterStatus;
  mode: "SEKALI" | "HARIAN" | null;
  sessions: number;
  days: number;
  teacherDays: number;
  /** M6.1: form pendukung aktif. */
  auxKinds: Array<"SEMINAR_KIT" | "CHECKIN">;
  /** M9.4.1: FGD dengan Daftar Hadir Narasumber aktif. */
  hasNarasumber: boolean;
};
export type DocumentCenterResult = { items: DocumentCenterItem[]; total: number; page: number; pageSize: number; pageCount: number };

export const DOCUMENT_CENTER_PAGE_SIZE = 15;

export async function documentCenter(query: DocumentCenterQuery): Promise<DocumentCenterResult> {
  return readOnly(async (tx, now) => {
    const today = wibDate(now);
    // M9.4 (WP-5): Tab Dokumen menampilkan kegiatan yang BELUM difinalisasi & dokumennya belum dibersihkan.
    // Kegiatan FINAL tampil di Tab Arsip Final (status FINAL tetap didukung bila diminta eksplisit).
    const and: Prisma.ActivityWhereInput[] =
      query.status === "FINAL"
        ? [{ deletedAt: null }, { status: "FINAL" }]
        : [{ deletedAt: null }, { status: "DIPUBLIKASIKAN" }, { documentsClearedAt: null }];
    const q = (query.q ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
    if (q) and.push({ OR: [{ name: { contains: q, mode: "insensitive" } }, { organizerName: { contains: q, mode: "insensitive" } }] });
    const catCodes = categoryFilterCodes(query.category);
    if (catCodes) and.push({ category: { code: { in: catCodes } } });
    if (query.organizerId) and.push({ organizerId: query.organizerId });
    if (query.from && /^\d{4}-\d{2}-\d{2}$/.test(query.from)) and.push({ endDate: { gte: new Date(`${query.from}T00:00:00Z`) } });
    if (query.to && /^\d{4}-\d{2}-\d{2}$/.test(query.to)) and.push({ startDate: { lte: new Date(`${query.to}T00:00:00Z`) } });
    const todayDate = new Date(`${today}T00:00:00Z`);
    switch (query.status) {
      case "FINAL":
        and.push({ status: "FINAL" });
        break;
      case "TERJADWAL":
        and.push({ status: "DIPUBLIKASIKAN", startDate: { gt: todayDate } });
        break;
      case "SELESAI":
        and.push({ status: "DIPUBLIKASIKAN", endDate: { lt: todayDate } });
        break;
      case "BERLANGSUNG":
        and.push({ status: "DIPUBLIKASIKAN", startDate: { lte: todayDate }, endDate: { gte: todayDate } });
        break;
      default:
        break;
    }
    const where: Prisma.ActivityWhereInput = { AND: and };
    const total = await tx.activity.count({ where });
    const pageCount = Math.max(1, Math.ceil(total / DOCUMENT_CENTER_PAGE_SIZE));
    const page = Math.min(Math.max(1, Math.floor(query.page ?? 1)), pageCount);
    const acts = await tx.activity.findMany({
      where,
      orderBy: [{ startDate: "desc" }, { id: "desc" }],
      skip: (page - 1) * DOCUMENT_CENTER_PAGE_SIZE,
      take: DOCUMENT_CENTER_PAGE_SIZE,
      select: { id: true, name: true, kind: true, status: true, organizerName: true, startDate: true, endDate: true, attendanceMode: true, activityForm: true, category: { select: { code: true } } },
    });
    const ids = acts.map((a) => a.id);
    const stats = ids.length
      ? await tx.$queryRaw<Array<{ activity_id: string; sessions: bigint; days: bigint; teacher_days: bigint }>>`
          SELECT s."activity_id",
                 count(*) AS sessions,
                 count(DISTINCT s."local_date") AS days,
                 count(DISTINCT s."local_date") FILTER (WHERE EXISTS (
                   SELECT 1 FROM "session_teacher" st JOIN "roster_entry" e ON e."id" = st."roster_entry_id"
                   WHERE st."session_id" = s."id" AND st."status" = 'ACTIVE' AND e."status" = 'ACTIVE')) AS teacher_days
          FROM "session" s
          WHERE s."activity_id" = ANY(${ids}::uuid[]) AND s."status" = 'ACTIVE' AND s."aux_form_id" IS NULL
          GROUP BY s."activity_id"`
      : [];
    const statOf = new Map(stats.map((r) => [r.activity_id, r]));
    const extraForms = ids.length
      ? await tx.attendanceForm.findMany({ where: { activityId: { in: ids }, formType: { in: ["SEMINAR_KIT", "CHECKIN", "NARASUMBER"] }, enabled: true }, select: { activityId: true, formType: true } })
      : [];
    return {
      items: acts.map((a) => {
        const st = statOf.get(a.id);
        const start = a.startDate ? iso(a.startDate) : null;
        const end = a.endDate ? iso(a.endDate) : null;
        const phase: DocumentCenterStatus = a.status === "FINAL" ? "FINAL" : start && today < start ? "TERJADWAL" : end && today > end ? "SELESAI" : "BERLANGSUNG";
        const mine = extraForms.filter((x) => x.activityId === a.id);
        return {
          id: a.id,
          name: a.name,
          kind: a.kind,
          category: categoryLabel(a.category.code, a.activityForm),
          organizerName: a.organizerName,
          startDate: start,
          endDate: end,
          status: a.status,
          phase,
          mode: a.attendanceMode,
          sessions: Number(st?.sessions ?? 0),
          days: Number(st?.days ?? 0),
          teacherDays: Number(st?.teacher_days ?? 0),
          auxKinds: mine.filter((x) => x.formType === "SEMINAR_KIT" || x.formType === "CHECKIN").map((x) => x.formType as "SEMINAR_KIT" | "CHECKIN").sort((x) => (x === "SEMINAR_KIT" ? -1 : 1)),
          hasNarasumber: mine.some((x) => x.formType === "NARASUMBER"),
        };
      }),
      total,
      page,
      pageSize: DOCUMENT_CENTER_PAGE_SIZE,
      pageCount,
    };
  });
}

// ── Snapshot dokumen ─────────────────────────────────────────────────────────

export type LoadedSnapshot = {
  snapshot: DocumentSnapshot;
  /** PNG per referensi sumber daya (diverifikasi). */
  resources: Map<string, Buffer>;
  asOf: Date;
  activity: { id: string; name: string; startDate: string | null; trial: boolean };
};

/** M8 (U2a): DocumentModel bertahap — jeda event loop nyata di setiap titik `yield` domain (hasil identik versi sinkron). */
export async function buildOperationalDocumentStepwise(snap: DocumentSnapshot, orientation: Orientation): Promise<DocumentBuild> {
  const g = operationalDocumentSteps(snap, orientation);
  for (let r = g.next(); ; r = g.next()) {
    if (r.done) return r.value;
    await yieldToEventLoop();
  }
}

/** M8 (U1): ukuran halaman keyset pembacaan catatan snapshot (titik awal 5.000 baris; dapat disetel berdasarkan profil). */
export const SNAPSHOT_PAGE_ROWS = 5_000;
/** M8 Closeout (U1): ukuran irisan pemetaan catatan → model snapshot sebelum jeda ke event loop (dipilih dari profil). */
export const SNAPSHOT_MAP_SLICE = 2_000;
/** Jeda nyata ke event loop (bukan microtask) — memberi kesempatan I/O & timer lain berjalan. */
export const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Memuat snapshot konsisten (diekspor untuk uji integrasi & pengukuran). Tidak merender. */
export async function loadDocumentSnapshot(activityId: string, kind: DocumentKind, tuning: SnapshotTuning = {}): Promise<LoadedSnapshot> {
  return readOnly((tx, now) => loadSnapshotTx(tx, now, activityId, kind, tuning), SNAPSHOT_TX.timeout);
}

/** Penyetelan U1 untuk pengukuran (bawaan = konfigurasi produk). */
export type SnapshotTuning = { pageRows?: number };

/**
 * M7 finalisasi: SEMUA jenis dokumen dalam SATU transaksi REPEATABLE READ READ ONLY (satu snapshot konsisten lintas
 * jenis & orientasi). `allowFinalizing` = dipanggil oleh job finalisasi (status kegiatan masih DIPUBLIKASIKAN).
 */
export async function loadDocumentSnapshots(activityId: string, kinds: DocumentKind[]): Promise<{ asOf: Date; byKind: Map<DocumentKind, LoadedSnapshot> }> {
  return readOnly(async (tx, now) => {
    const byKind = new Map<DocumentKind, LoadedSnapshot>();
    for (const k of kinds) byKind.set(k, await loadSnapshotTx(tx, now, activityId, k));
    return { asOf: now, byKind };
  }, SNAPSHOT_TX.timeout);
}

async function loadSnapshotTx(tx: Tx, now: Date, activityId: string, kind: DocumentKind, tuning: SnapshotTuning = {}): Promise<LoadedSnapshot> {
  const pageRows = Math.max(100, tuning.pageRows ?? SNAPSHOT_PAGE_ROWS);
  {
    const a = await liveActivity(tx, activityId);
    if (a.status === "DRAF") throw new AppError("DOCUMENT_UNAVAILABLE", { message: "Dokumen tersedia setelah kegiatan dipublikasikan." });
    // M6.1 Final Recovery: dokumen kegiatan uji coba yang sudah dibersihkan tidak tersedia untuk unduhan normal.
    if (a.documentsClearedAt) throw new AppError("DOCUMENT_UNAVAILABLE", { message: CLEARED_REASON });
    // M7: kegiatan FINAL hanya melayani arsip final (byte tetap) — PDF dinamis tidak dibentuk ulang.
    if (a.status === "FINAL") throw new AppError("DOCUMENT_UNAVAILABLE", { message: "Kegiatan sudah final. Unduh arsip final pada tab Dokumen." });
    const allowed: DocumentKind[] = a.kind === "PELATIHAN" ? ["PESERTA", "PENGAJAR", "SEMINAR_KIT", "CHECKIN"] : ["UMUM", "NARASUMBER"];
    if (!allowed.includes(kind)) throw new AppError("VALIDATION_FAILED", { message: "Jenis dokumen tidak sesuai dengan kegiatan." });
    const aux = isAuxKind(kind);
    const optional = aux || kind === "NARASUMBER";
    const form = await tx.attendanceForm.findFirst({ where: { activityId, formType: kind, ...(optional ? { enabled: true } : {}) }, select: { id: true, location: true } });
    if (!form) throw new AppError(optional ? "DOCUMENT_UNAVAILABLE" : "NOT_FOUND", { message: kind === "NARASUMBER" ? "Daftar hadir Narasumber tidak aktif pada kegiatan ini." : aux ? "Form tidak aktif pada kegiatan ini." : "Daftar hadir tidak ditemukan." });
    // M6.1: form pendukung memakai roster PESERTA bersama.
    const rosterForm = aux ? await tx.attendanceForm.findFirst({ where: { activityId, formType: "PESERTA" }, select: { id: true } }) : form;
    if (!rosterForm) throw new AppError("NOT_FOUND", { message: "Daftar hadir tidak ditemukan." });
    if (kind === "CHECKIN" && !form.location) throw new AppError("DOCUMENT_UNAVAILABLE", { message: "Lokasi check-in belum diisi." });

    const sessionRows = await tx.session.findMany({
      where: { activityId, auxFormId: aux ? form.id : null },
      select: { id: true, localDate: true, endLocalDate: true, startTime: true, endTime: true, title: true, status: true },
    });
    const sessions: DocSession[] = sessionRows.map((s) => ({ id: s.id, date: iso(s.localDate), endDate: iso(s.endLocalDate), start: s.startTime, end: s.endTime, title: s.title, status: s.status }));

    // Entri roster form ini (termasuk dikeluarkan, agar catatan pada entri tak sah terdeteksi sebagai anomali).
    const entryRows = await tx.$queryRaw<
      Array<{ id: string; origin: "MASTER" | "MANUAL" | "LAINNYA"; status: "ACTIVE" | "REMOVED"; snap_name: string; snap_nip: string | null; snap_position_title: string; snap_unit_name: string; admin_order: bigint; name_order: bigint }>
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

    // M8 (U1, RSK-71): catatan dibaca per HALAMAN keyset (urutan id, tanpa celah/duplikat) di dalam transaksi
    // REPEATABLE READ READ ONLY yang SAMA (snapshot identik), dengan jeda setImmediate antarhalaman agar deserialisasi
    // hasil besar tidak memblokir event loop dalam satu potongan panjang.
    const REC_SELECT = { id: true, sessionId: true, rosterEntryId: true, assignmentId: true, snapName: true, snapNip: true, snapPositionTitle: true, snapUnitName: true, sessionDate: true, sessionEndDate: true, sessionStart: true, sessionEnd: true, sessionTitle: true, kitItems: { select: { itemId: true, label: true, position: true, checked: true } } } as const;
    type RecRow = Prisma.AttendanceRecordGetPayload<{ select: typeof REC_SELECT }>;
    const recRows: RecRow[] = [];
    for (let cursor: string | null = null; ; ) {
      const page: RecRow[] = await tx.attendanceRecord.findMany({
        where: { activityId, formId: form.id, status: "ACTIVE", ...(cursor ? { id: { gt: cursor } } : {}) },
        orderBy: { id: "asc" },
        take: pageRows,
        select: REC_SELECT,
      });
      for (const r of page) recRows.push(r);
      if (page.length < pageRows) break;
      cursor = page[page.length - 1]!.id;
      await yieldToEventLoop();
    }
    const kitNow = kind === "SEMINAR_KIT" ? await currentKit(tx, form.id) : null;
    let pngs: Map<string, Buffer>;
    try {
      pngs = await signaturesForDocument(activityId, recRows.map((r) => r.id), tx);
    } catch (err) {
      if (err instanceof SignatureIntegrityError) {
        logger.error("document.signature_integrity", { activityId, kind, missing: err.missing, mismatched: err.mismatched });
        throw new AppError("DOCUMENT_INCONSISTENT", { message: "Dokumen tidak dapat dibentuk karena ada tanda tangan yang tidak lolos pemeriksaan integritas. Hubungi pengelola sistem." });
      }
      throw err;
    }
    const resources = new Map<string, Buffer>();
    // M8 Closeout (U1, profil): pemetaan catatan → model snapshot dalam IRISAN (jeda setiap SNAPSHOT_MAP_SLICE baris)
    // — sebelumnya satu loop sinkron atas seluruh catatan (±76 rb) = blok event loop terbesar tahap snapshot.
    // Urutan, isi, dan nama sumber daya identik (dibuktikan hash snapshot di benchmark & uji integrasi).
    const records: DocRecord[] = new Array<DocRecord>(recRows.length);
    for (let i = 0; i < recRows.length; i++) {
      const r = recRows[i]!;
      const ref = `ttd/${i + 1}.png`;
      resources.set(ref, pngs.get(r.id)!);
      records[i] = {
        id: r.id,
        sessionId: r.sessionId,
        entryId: r.rosterEntryId,
        assignmentId: r.assignmentId,
        identity: { name: r.snapName, nip: r.snapNip, position: r.snapPositionTitle, unit: r.snapUnitName },
        session: { date: iso(r.sessionDate), endDate: iso(r.sessionEndDate), start: r.sessionStart, end: r.sessionEnd, title: r.sessionTitle },
        signatureRef: ref,
        ...(kind === "SEMINAR_KIT" ? { kit: r.kitItems } : {}),
      };
      if ((i + 1) % SNAPSHOT_MAP_SLICE === 0) await yieldToEventLoop();
    }
    pngs.clear();
    return {
      snapshot: {
        activity: { id: a.id, name: a.name, kind: a.kind, categoryCode: a.category.code, activityForm: a.activityForm, organizer: a.organizerName ?? a.organizer?.name ?? null, mode: a.attendanceMode },
        kind,
        sessions,
        entries,
        assignments,
        records,
        ...(aux ? { aux: { location: form.location, currentKit: (kitNow?.items ?? []).map((i) => ({ label: i.label })) } } : {}),
      },
      resources,
      asOf: now,
      activity: { id: a.id, name: a.name, startDate: a.startDate ? iso(a.startDate) : null, trial: !!a.trialMarkedAt },
    };
  }
}

// ── Nama berkas aman ─────────────────────────────────────────────────────────

/** Nama berkas ASCII aman header (tanpa identitas orang): jenis + nama kegiatan ternormalisasi + tanggal + orientasi. */
export function documentFileName(kind: DocumentKind, activityName: string, startDate: string | null, orientation: Orientation, activityId: string): string {
  const label = kind === "PESERTA" ? "Peserta" : kind === "PENGAJAR" ? "Pengajar" : kind === "NARASUMBER" ? "Narasumber" : kind === "SEMINAR_KIT" ? "Penerimaan-Seminar-Kit" : kind === "CHECKIN" ? "Check-in" : "Kegiatan";
  const slug =
    activityName
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^A-Za-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60)
      .replace(/-+$/g, "") || `Kegiatan-${activityId.replace(/-/g, "").slice(0, 8)}`;
  const date = startDate && /^\d{4}-\d{2}-\d{2}$/.test(startDate) ? `_${startDate}` : "";
  return `Daftar-Hadir-${label}_${slug}${date}_A4-${orientation === "portrait" ? "Portrait" : "Landscape"}.pdf`;
}

// ── Pembentukan PDF ──────────────────────────────────────────────────────────

export type GeneratedDocument = {
  pdf: Buffer;
  fileName: string;
  meta: { sections: number; rows: number; signatures: number; bytes: number; pages: number; chunks: number; snapshotMs: number; renderMs: number; mergeMs: number; trimMs: number; queueMs: number; tally: SessionTally[]; asOf: string };
};

const ANOMALY_MESSAGE: Partial<Record<string, string>> = {
  NO_SESSIONS: "Belum ada sesi aktif pada kegiatan ini.",
  NO_ASSIGNMENTS: "Belum ada pengajar yang ditugaskan pada sesi mana pun.",
  SEKALI_SESSION_COUNT: "Konfigurasi sesi kegiatan tidak sesuai mode Sekali.",
};

/**
 * M7 finalisasi: render SATU dokumen dari snapshot yang SUDAH dimuat (tanpa kueri tambahan; tanpa audit unduh).
 * Mesin yang sama dengan unduhan operasional (model → render bertahap → merge worker) — template tidak berbeda.
 */
export async function renderLoadedSnapshot(loaded: LoadedSnapshot, orientation: Orientation, signal?: AbortSignal): Promise<{ pdf: Buffer; pages: number; rows: number; signatures: number; renderMs: number }> {
  const t0 = Date.now();
  const built = await buildOperationalDocumentStepwise(loaded.snapshot, orientation);
  const kop = await loadKop();
  const r = await renderSectioned(built.model, { kopPng: kop.bytes, resources: loaded.resources, ...(signal ? { signal } : {}) });
  return { pdf: r.pdf, pages: r.pages, rows: built.rows, signatures: built.signatures, renderMs: Date.now() - t0 };
}

export async function generateActivityDocument(activityId: string, kind: DocumentKind, orientation: Orientation, actor: Actor, signal?: AbortSignal, opts: { chunkRows?: number } = {}): Promise<GeneratedDocument> {
  const t0 = Date.now();
  const auditBase = { actorKind: "ADMIN" as const, actorSessionId: actor.sessionId, entityType: "activity", entityId: activityId, activityId, requestId: actor.requestId ?? null };
  let stage = "snapshot";
  try {
    const loaded = await loadDocumentSnapshot(activityId, kind);
    const snapshotMs = Date.now() - t0;
    stage = "build";
    const built = await buildOperationalDocumentStepwise(loaded.snapshot, orientation);
    const kop = await loadKop();
    stage = "render";
    // RSK-68: render bertahap per bagian + penggabungan berurutan (satu snapshot di atas; tanpa query tambahan).
    const r = await renderSectioned(built.model, { kopPng: kop.bytes, resources: loaded.resources, ...(signal ? { signal } : {}), ...(opts.chunkRows ? { chunkRows: opts.chunkRows } : {}) });
    const meta = {
      sections: built.model.sections.length,
      rows: built.rows,
      signatures: built.signatures,
      bytes: r.pdf.length,
      pages: r.pages,
      chunks: r.chunks,
      snapshotMs,
      renderMs: r.renderMs,
      mergeMs: r.mergeMs,
      trimMs: r.trimMs,
      queueMs: r.queueMs,
      tally: built.tally,
      asOf: loaded.asOf.toISOString(),
    };
    await recordAudit({
      ...auditBase,
      action: "document.download",
      changes: { kind, orientation, sections: meta.sections, rows: meta.rows, signatures: meta.signatures, bytes: meta.bytes, pages: meta.pages, chunks: meta.chunks, snapshotMs, renderMs: meta.renderMs, mergeMs: meta.mergeMs, as_of: meta.asOf, kop_sha256: kop.sourceSha256 },
    });
    logger.info("document.rendered", { activityId, kind, orientation, sections: meta.sections, rows: meta.rows, signatures: meta.signatures, bytes: meta.bytes, pages: meta.pages, chunks: meta.chunks, snapshotMs, renderMs: meta.renderMs, mergeMs: meta.mergeMs });
    return { pdf: r.pdf, fileName: documentFileName(kind, loaded.activity.name, loaded.activity.startDate, orientation, activityId), meta };
  } catch (err) {
    let out: unknown = err;
    if (err instanceof DocumentBuildError) {
      const known = err.anomalies.length === 1 ? ANOMALY_MESSAGE[err.anomalies[0]!.code] : undefined;
      out = known ? new AppError("DOCUMENT_UNAVAILABLE", { message: known }) : new AppError("DOCUMENT_INCONSISTENT");
      if (!known) logger.error("document.anomaly", { activityId, kind, anomalies: err.anomalies });
    } else if (err instanceof RendererBusyError) out = new AppError("SERVER_BUSY", { retryAfterSeconds: 10 });
    else if (err instanceof RenderAbortedError) out = new AppError("PDF_RENDER_FAILED", { message: "Pembentukan PDF dihentikan (batas waktu atau dibatalkan). Silakan coba lagi." });
    else if (!(err instanceof AppError)) {
      logger.error("document.failed", { activityId, kind, stage, error: err instanceof Error ? err.name : "unknown" });
      out = new AppError("PDF_RENDER_FAILED");
    }
    const code = out instanceof AppError ? out.code : "INTERNAL";
    // Kegiatan tidak ditemukan/terhapus tidak diaudit sebagai unduhan (tidak membocorkan keberadaan).
    if (code !== "NOT_FOUND") {
      await recordAudit({ ...auditBase, action: "document.download_failed", changes: { kind, orientation, code, stage } }).catch(() => undefined);
    }
    throw out;
  }
}
