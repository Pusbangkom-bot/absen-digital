/**
 * Monitoring Center & monitoring per kegiatan (M5). READ-ONLY.
 * - Satu respons = satu snapshot konsisten: transaksi REPEATABLE READ + READ ONLY; `as_of` = now() transaksi.
 * - Join selalu lewat ID stabil (form, sesi, entri roster, penugasan) — bukan nama/NIP/mapel.
 * - Agregasi SQL (GROUP BY) tanpa N+1; tidak pernah menyentuh tabel tanda tangan; tanpa NIP pada daftar/matriks.
 * - Kegiatan DRAF & yang dihapus logis tidak dimonitor.
 */
import { auxFormReady, categoryFilterCodes, categoryLabel, evaluateGate, everOpenedPairs, type GateResult } from "@/modules/activities";
import { recordAudit } from "@/modules/audit";
import { db, Prisma } from "@/shared/db";
import { AppError } from "@/shared/errors";
import { aggregate, availability, cellStatus, metrics, pollInterval, type Availability, type CellStatus, type Metrics } from "../domain/metrics";

type Tx = Prisma.TransactionClient;
type FormType = "PESERTA" | "PENGAJAR" | "UMUM" | "NARASUMBER";
type ActivityStatus = "DRAF" | "DIPUBLIKASIKAN" | "FINAL";
export type Actor = { sessionId: string | null; requestId?: string | null };

const WIB = 7 * 3600_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const wibDate = (d: Date) => new Date(d.getTime() + WIB).toISOString().slice(0, 10);
const wibTime = (d: Date) => new Date(d.getTime() + WIB).toISOString().slice(11, 16);

/**
 * Snapshot konsisten REPEATABLE READ + READ ONLY. M9.3B.2: kedua mode ditetapkan dalam SATU pernyataan
 * `SET TRANSACTION` (pernyataan pertama transaksi; semantik PostgreSQL identik dengan opsi `isolationLevel` Prisma
 * yang mengirim `SET TRANSACTION ISOLATION LEVEL` terpisah) — hemat satu round-trip per snapshot tanpa melonggarkan
 * isolasi. `SHOW` diuji integrasi (`m93b2-snapshot.int.test.ts`).
 */
export const SNAPSHOT_MODE_SQL = "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY";
export async function snapshot<T>(fn: (tx: Tx, now: Date) => Promise<T>): Promise<T> {
  return db().$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(SNAPSHOT_MODE_SQL);
      const now = (await tx.$queryRaw<Array<{ now: Date }>>`SELECT now() AS now`)[0]!.now;
      return fn(tx, now);
    },
    { timeout: 20_000, maxWait: 10_000 },
  );
}

// ── Pemuat bersama ───────────────────────────────────────────────────────────

type FormRow = { id: string; activityId: string; formType: FormType; openBeforeMin: number; closeAfterMin: number };
type SessionRow = {
  id: string;
  activityId: string;
  localDate: Date;
  endLocalDate: Date;
  startTime: string;
  endTime: string;
  startsAt: Date;
  endsAt: Date;
  title: string | null;
  status: "ACTIVE" | "CANCELLED";
  policies: Array<{ formId: string; mode: "IKUTI_JADWAL" | "PAKSA_BUKA" | "PAKSA_TUTUP"; openBeforeMin: number | null; closeAfterMin: number | null }>;
};

async function loadStructure(tx: Tx, activityIds: string[]) {
  const [forms, sessions] = await Promise.all([
    // Metrik PEMBELAJARAN/absensi utama: hanya form utama AKTIF (M6.1: form pendukung dipantau terpisah; M9.4.1: NARASUMBER opsional pada FGD).
    tx.attendanceForm.findMany({ where: { activityId: { in: activityIds }, formType: { in: ["PESERTA", "PENGAJAR", "UMUM", "NARASUMBER"] }, enabled: true }, select: { id: true, activityId: true, formType: true, openBeforeMin: true, closeAfterMin: true } }),
    tx.session.findMany({
      where: { activityId: { in: activityIds }, auxFormId: null },
      select: { id: true, activityId: true, localDate: true, endLocalDate: true, startTime: true, endTime: true, startsAt: true, endsAt: true, title: true, status: true, policies: { select: { formId: true, mode: true, openBeforeMin: true, closeAfterMin: true } } },
      orderBy: [{ startsAt: "asc" }, { endsAt: "asc" }, { title: "asc" }, { id: "asc" }],
    }),
  ]);
  return { forms: forms as FormRow[], sessions: sessions as SessionRow[] };
}

function gateOf(status: ActivityStatus, f: FormRow, s: SessionRow, now: Date): GateResult {
  const p = s.policies.find((x) => x.formId === f.id);
  return evaluateGate(
    { activityStatus: status, sessionStatus: s.status, startsAt: s.startsAt, endsAt: s.endsAt, formOpenBefore: f.openBeforeMin, formCloseAfter: f.closeAfterMin, policy: p ? { mode: p.mode, openBeforeMin: p.openBeforeMin, closeAfterMin: p.closeAfterMin } : null },
    now,
  );
}

/** R peserta/umum per form (origin ≠ LAINNYA, aktif). */
async function rosterR(tx: Tx, formIds: string[]): Promise<Map<string, number>> {
  if (!formIds.length) return new Map();
  const rows = await tx.$queryRaw<Array<{ form_id: string; n: bigint }>>`
    SELECT "form_id", count(*) AS n FROM "roster_entry"
    WHERE "form_id" = ANY(${formIds}::uuid[]) AND "status" = 'ACTIVE' AND "origin" <> 'LAINNYA'
    GROUP BY "form_id"`;
  return new Map(rows.map((r) => [r.form_id, Number(r.n)]));
}

/** R pengajar per sesi (penugasan aktif atas entri aktif). */
async function teacherR(tx: Tx, sessionIds: string[]): Promise<Map<string, number>> {
  if (!sessionIds.length) return new Map();
  const rows = await tx.$queryRaw<Array<{ session_id: string; n: bigint }>>`
    SELECT st."session_id", count(*) AS n FROM "session_teacher" st JOIN "roster_entry" e ON e."id" = st."roster_entry_id"
    WHERE st."session_id" = ANY(${sessionIds}::uuid[]) AND st."status" = 'ACTIVE' AND e."status" = 'ACTIVE'
    GROUP BY st."session_id"`;
  return new Map(rows.map((r) => [r.session_id, Number(r.n)]));
}

/** H / A / total per (sesi, form) dari catatan AKTIF. */
async function recordCounts(tx: Tx, formIds: string[], sessionIds?: string[]): Promise<Map<string, { h: number; a: number; t: number }>> {
  if (!formIds.length) return new Map();
  const sessFilter = sessionIds ? Prisma.sql`AND r."session_id" = ANY(${sessionIds}::uuid[])` : Prisma.empty;
  const rows = await tx.$queryRaw<Array<{ session_id: string; form_id: string; h: bigint; a: bigint; t: bigint }>>`
    SELECT r."session_id", r."form_id",
      count(DISTINCT r."roster_entry_id") FILTER (WHERE e."origin" <> 'LAINNYA' AND e."status" = 'ACTIVE' AND (r."assignment_id" IS NULL OR st."status" = 'ACTIVE')) AS h,
      count(*) FILTER (WHERE e."origin" = 'LAINNYA') AS a,
      count(*) AS t
    FROM "attendance_record" r
    JOIN "roster_entry" e ON e."id" = r."roster_entry_id"
    LEFT JOIN "session_teacher" st ON st."id" = r."assignment_id"
    WHERE r."status" = 'ACTIVE' AND r."form_id" = ANY(${formIds}::uuid[]) ${sessFilter}
    GROUP BY r."session_id", r."form_id"`;
  return new Map(rows.map((r) => [`${r.session_id}:${r.form_id}`, { h: Number(r.h), a: Number(r.a), t: Number(r.t) }]));
}

export type PairView = {
  sessionId: string;
  formType: FormType;
  availability: Availability;
  countable: boolean;
  open: boolean;
  metrics: Metrics;
};

function pairMetrics(f: FormRow, s: SessionRow, status: ActivityStatus, now: Date, rR: Map<string, number>, tR: Map<string, number>, rc: Map<string, { h: number; a: number; t: number }>, opened: Set<string>): PairView {
  const g = gateOf(status, f, s, now);
  const c = rc.get(`${s.id}:${f.id}`) ?? { h: 0, a: 0, t: 0 };
  const av = availability(g, now, c.t > 0, opened.has(`${s.id}:${f.id}`));
  const R = f.formType === "PENGAJAR" ? (tR.get(s.id) ?? 0) : (rR.get(f.id) ?? 0);
  return { sessionId: s.id, formType: f.formType, availability: av.availability, countable: av.countable, open: av.open, metrics: metrics({ R, H: c.h, A: c.a, anomaly: c.t - c.h - c.a }, av.countable) };
}

// ── Monitoring Center ────────────────────────────────────────────────────────

export type CenterStatusFilter = "SEMUA" | "AKTIF" | "BERLANGSUNG" | "TERJADWAL" | "SELESAI" | "FINAL";
export type CenterQuery = { q?: string | null; category?: string | null; organizerId?: string | null; status?: CenterStatusFilter | null; from?: string | null; to?: string | null; page?: number };

export type CenterItem = {
  id: string;
  /** M7: kegiatan uji coba (berlabel; tidak masuk KPI resmi). */
  trial: boolean;
  name: string;
  kind: "PELATIHAN" | "NONPELATIHAN";
  category: string;
  organizerName: string | null;
  startDate: string | null;
  endDate: string | null;
  status: ActivityStatus;
  phase: "BERLANGSUNG" | "TERJADWAL" | "SELESAI" | "FINAL";
  openPairs: number;
  openLabels: Array<{ formType: FormType; title: string | null; date: string; start: string; end: string; reopened: boolean }>;
  progress: { R: number; H: number; B: number; P: number | null; pairs: number };
  other: number;
  records: number;
  reopenedOutsideDate: boolean;
  /** M6.1: form administrasi pendukung yang sedang dibuka (terpisah dari progres pembelajaran). */
  auxOpen: Array<{ formType: "SEMINAR_KIT" | "CHECKIN"; R: number; H: number }>;
};

export type CenterResult = {
  asOf: string;
  pollMs: number;
  kpi: { ongoing: number; openPairs: number; records: number; missingActive: number; otherActive: number; auxOpen: number };
  items: CenterItem[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
};

export const CENTER_PAGE_SIZE = 15;
const CENTER_SCOPE_CAP = 2_000;

export async function monitoringCenter(query: CenterQuery): Promise<CenterResult> {
  return snapshot(async (tx, now) => centerResult(await centerItems(tx, now, query), query, now));
}

/**
 * M9.3B.2 — beberapa tampilan Monitoring Center dari SATU snapshot (Dashboard: semua/BERLANGSUNG/TERJADWAL).
 * Setiap hasil identik dengan `monitoringCenter({ ...base, ...view })`, tetapi seluruh tampilan memakai `now` &
 * snapshot yang sama dan hanya satu transaksi (sebelumnya tiga transaksi paralel). Hanya `status`/`page` yang boleh
 * berbeda; status FINAL mengubah klausa WHERE sehingga tidak boleh dicampur.
 */
export async function monitoringCenterViews(base: Omit<CenterQuery, "status" | "page">, views: ReadonlyArray<Pick<CenterQuery, "status" | "page">>): Promise<CenterResult[]> {
  if (views.some((v) => v.status === "FINAL")) throw new AppError("VALIDATION_FAILED");
  return snapshot(async (tx, now) => {
    const computed = await centerItems(tx, now, base);
    return views.map((v) => centerResult(computed, { ...base, ...v }, now));
  });
}

type CenterComputed = Awaited<ReturnType<typeof centerItems>>[number];

/** Pemuat Monitoring Center (di dalam snapshot): kegiatan + metrik per pasangan, TANPA filter status/halaman. */
async function centerItems(tx: Tx, now: Date, query: CenterQuery) {
    const today = wibDate(now);
    // M9.4 (WP-6): Kegiatan FINAL otomatis keluar dari Monitoring aktif (daftar & KPI) dan masuk Arsip Final.
    // Status FINAL hanya dikembalikan bila diminta eksplisit untuk penelusuran riwayat (dengan smart polling nonaktif).
    const where: Prisma.ActivityWhereInput = { deletedAt: null, status: query.status === "FINAL" ? "FINAL" : "DIPUBLIKASIKAN" };
    const and: Prisma.ActivityWhereInput[] = [];
    const q = (query.q ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
    if (q) and.push({ OR: [{ name: { contains: q, mode: "insensitive" } }, { organizerName: { contains: q, mode: "insensitive" } }] });
    const catCodes = categoryFilterCodes(query.category);
    if (catCodes) and.push({ category: { code: { in: catCodes } } });
    if (query.organizerId) and.push({ organizerId: query.organizerId });
    if (query.from && /^\d{4}-\d{2}-\d{2}$/.test(query.from)) and.push({ endDate: { gte: new Date(`${query.from}T00:00:00Z`) } });
    if (query.to && /^\d{4}-\d{2}-\d{2}$/.test(query.to)) and.push({ startDate: { lte: new Date(`${query.to}T00:00:00Z`) } });
    if (and.length) where.AND = and;
    const acts = await tx.activity.findMany({
      where,
      take: CENTER_SCOPE_CAP,
      select: { id: true, name: true, kind: true, status: true, organizerName: true, startDate: true, endDate: true, trialMarkedAt: true, activityForm: true, category: { select: { code: true } } },
    });
    const ids = acts.map((a) => a.id);
    const { forms, sessions } = await loadStructure(tx, ids);
    const [rR, tR, rc, perActivity, opened] = await Promise.all([
      rosterR(tx, forms.map((f) => f.id)),
      teacherR(tx, sessions.map((s) => s.id)),
      recordCounts(tx, forms.map((f) => f.id)),
      ids.length
        ? tx.attendanceRecord.groupBy({ by: ["activityId"], where: { activityId: { in: ids }, status: "ACTIVE" }, _count: { _all: true } })
        : Promise.resolve([] as Array<{ activityId: string; _count: { _all: number } }>),
      everOpenedPairs(tx, forms.map((f) => f.id)),
    ]);
    const recordsOf = new Map(perActivity.map((r) => [r.activityId, r._count._all]));
    const auxOpenOf = await auxOpenByActivity(tx, ids, now);
    const formsOf = new Map<string, FormRow[]>();
    for (const f of forms) formsOf.set(f.activityId, [...(formsOf.get(f.activityId) ?? []), f]);
    const sessOf = new Map<string, SessionRow[]>();
    for (const s of sessions) sessOf.set(s.activityId, [...(sessOf.get(s.activityId) ?? []), s]);

    const computed = acts.map((a) => {
      const pairs: Array<PairView & { s: SessionRow }> = [];
      for (const s of sessOf.get(a.id) ?? []) for (const f of formsOf.get(a.id) ?? []) pairs.push({ ...pairMetrics(f, s, a.status, now, rR, tR, rc, opened), s });
      const open = pairs.filter((p) => p.open);
      const start = a.startDate ? iso(a.startDate) : null;
      const end = a.endDate ? iso(a.endDate) : null;
      const phase: CenterItem["phase"] = a.status === "FINAL" ? "FINAL" : start && today < start ? "TERJADWAL" : end && today > end ? "SELESAI" : "BERLANGSUNG";
      const agg = aggregate(open.map((p) => ({ m: p.metrics, countable: p.countable })));
      const item: CenterItem = {
        id: a.id,
        trial: !!a.trialMarkedAt,
        name: a.name,
        kind: a.kind,
        category: categoryLabel(a.category.code, a.activityForm),
        organizerName: a.organizerName,
        startDate: start,
        endDate: end,
        status: a.status,
        phase,
        openPairs: open.length,
        openLabels: open.slice(0, 3).map((p) => ({ formType: p.formType, title: p.s.title, date: iso(p.s.localDate), start: p.s.startTime, end: p.s.endTime, reopened: p.availability === "DIBUKA_KEMBALI" })),
        progress: { R: agg.R, H: agg.H, B: agg.B, P: agg.P, pairs: agg.pairs },
        other: pairs.reduce((n, p) => n + p.metrics.A, 0),
        records: recordsOf.get(a.id) ?? 0,
        reopenedOutsideDate: open.some((p) => p.availability === "DIBUKA_KEMBALI" || wibDate(p.s.startsAt) !== today),
        auxOpen: auxOpenOf.get(a.id) ?? [],
      };
      // Form pendukung yang dibuka (mis. check-in H-1) membuat kegiatan tampak "aktif" — berlabel terpisah.
      return { item, open, agg, ongoing: a.status === "DIPUBLIKASIKAN" && (phase === "BERLANGSUNG" || open.length > 0 || item.auxOpen.length > 0) };
    });
    return computed;
}

/** Filter status, urutan, KPI, dan halaman (murni; tidak mengubah `computed`). */
function centerResult(computed: readonly CenterComputed[], query: CenterQuery, now: Date): CenterResult {
    const filtered = computed.filter((c) => {
      switch (query.status) {
        case "AKTIF":
          return c.ongoing;
        case "BERLANGSUNG":
        case "TERJADWAL":
        case "SELESAI":
          return c.item.status === "DIPUBLIKASIKAN" && c.item.phase === query.status;
        default:
          return true;
      }
    });
    const rank = (c: CenterComputed) => (c.item.openPairs > 0 || c.item.auxOpen.length > 0 ? 0 : c.item.phase === "BERLANGSUNG" ? 1 : c.item.phase === "TERJADWAL" ? 2 : 3);
    filtered.sort((x, y) => {
      const r = rank(x) - rank(y);
      if (r) return r;
      const xs = x.item.startDate ?? "";
      const ys = y.item.startDate ?? "";
      if (rank(x) === 2) return xs < ys ? -1 : xs > ys ? 1 : x.item.id < y.item.id ? -1 : 1;
      return xs > ys ? -1 : xs < ys ? 1 : x.item.id < y.item.id ? -1 : 1;
    });
    // M7: KPI resmi tidak menghitung kegiatan uji coba.
    const official = filtered.filter((c) => !c.item.trial);
    const kpiAgg = aggregate(official.flatMap((c) => c.open.map((p) => ({ m: p.metrics, countable: p.countable }))));
    const total = filtered.length;
    const pageCount = Math.max(1, Math.ceil(total / CENTER_PAGE_SIZE));
    const page = Math.min(Math.max(1, Math.floor(query.page ?? 1)), pageCount);
    const anyOpen = filtered.some((c) => c.item.openPairs > 0 || c.item.auxOpen.length > 0);
    return {
      asOf: now.toISOString(),
      pollMs: pollInterval({ anyOpen, final: query.status === "FINAL" }),
      kpi: {
        ongoing: official.filter((c) => c.ongoing).length,
        openPairs: official.reduce((n, c) => n + c.item.openPairs, 0),
        records: official.reduce((n, c) => n + c.item.records, 0),
        missingActive: kpiAgg.B,
        otherActive: kpiAgg.A,
        auxOpen: official.reduce((n, c) => n + c.item.auxOpen.length, 0),
      },
      items: filtered.slice((page - 1) * CENTER_PAGE_SIZE, page * CENTER_PAGE_SIZE).map((c) => c.item),
      total,
      page,
      pageSize: CENTER_PAGE_SIZE,
      pageCount,
    };
}

// ── Monitoring per kegiatan ──────────────────────────────────────────────────

export type SessionSummary = {
  id: string;
  date: string;
  endDate: string;
  start: string;
  end: string;
  title: string | null;
  cancelled: boolean;
  availability: Availability;
  countable: boolean;
  open: boolean;
  metrics: Metrics;
};

export type PersonRow = { entryId: string; name: string; positionTitle: string; unitName: string; status: CellStatus; recordedAt: string | null; late: boolean };
export type OtherRow = { entryId: string; name: string; positionTitle: string; unitName: string; recordedAt: string; masterMatch: boolean; possibleDuplicate: boolean };
export type MatrixRow = { entryId: string; name: string; unitName: string; late: boolean; cells: Array<{ sessionId: string; status: CellStatus; recordedAt: string | null }>; filled: number; relevant: number };

export type ActivityMonitoringQuery = {
  formType?: FormType | null;
  sessionId?: string | null;
  view?: "session" | "matrix";
  filter?: "ALL" | "SUDAH" | "BELUM";
  q?: string | null;
  page?: number;
  pageSize?: number;
  colPage?: number;
  /** M8 Final Recovery: kolom sesi per kelompok (1–MATRIX_COLS_MAX) mengikuti lebar layar; bawaan MATRIX_COLS. */
  colSize?: number;
};

export type ActivityMonitoring = {
  asOf: string;
  pollMs: number;
  activity: { id: string; name: string; kind: "PELATIHAN" | "NONPELATIHAN"; categoryCode: string; status: ActivityStatus; organizerName: string | null; startDate: string | null; endDate: string | null; allowOther: boolean };
  formTypes: FormType[];
  formType: FormType;
  sessions: SessionSummary[];
  selectedSessionId: string | null;
  selectionReason: "REQUESTED" | "EARLIEST_OPEN" | "LATEST_STARTED" | "FIRST" | "NONE";
  overall: { R: number; H: number; B: number; A: number; T: number; P: number | null; pairs: number };
  view: "session" | "matrix";
  list?: { items: PersonRow[]; total: number; page: number; pageSize: number; pageCount: number; counts: { ALL: number; SUDAH: number; BELUM: number } };
  others?: OtherRow[];
  matrix?: { rows: MatrixRow[]; columns: string[]; colSize: number; total: number; page: number; pageSize: number; pageCount: number; colPage: number; colPageCount: number };
};

const PAGE_SIZES = [25, 50, 100];
/** 6 kolom sesi per kelompok: tabel (nama + 6 sesi + total) muat tanpa gulir pada desktop 1440 px. */
export const MATRIX_COLS = 6;
/** Batas atas kolom per kelompok (data tetap terbatas: ≤ 8 sesi × ukuran halaman baris). */
export const MATRIX_COLS_MAX = 8;

async function liveActivity(tx: Tx, id: string) {
  const a = await tx.activity.findFirst({ where: { id, deletedAt: null }, select: { id: true, name: true, kind: true, status: true, organizerName: true, startDate: true, endDate: true, allowOther: true, category: { select: { code: true } } } });
  if (!a) throw new AppError("NOT_FOUND", { message: "Kegiatan tidak ditemukan." });
  if (a.status === "DRAF") throw new AppError("VALIDATION_FAILED", { message: "Monitoring tersedia setelah kegiatan dipublikasikan." });
  return a;
}

function likeOf(q: string | null | undefined): string | null {
  const t = String(q ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
  return t ? `%${t.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
}

export async function activityMonitoring(activityId: string, query: ActivityMonitoringQuery): Promise<ActivityMonitoring> {
  return snapshot(async (tx, now) => {
    const a = await liveActivity(tx, activityId);
    const { forms, sessions } = await loadStructure(tx, [a.id]);
    const order: FormType[] = ["PESERTA", "PENGAJAR", "UMUM", "NARASUMBER"];
    const formTypes = forms
      .map((f) => f.formType)
      .sort((x, y) => order.indexOf(x) - order.indexOf(y));
    if (!formTypes.length) throw new AppError("NOT_FOUND", { message: "Daftar hadir tidak ditemukan." });
    const formType = query.formType && formTypes.includes(query.formType) ? query.formType : formTypes[0]!;
    const form = forms.find((f) => f.formType === formType);
    if (!form) throw new AppError("NOT_FOUND", { message: "Daftar hadir tidak ditemukan." });
    const [rR, tR, rc, opened] = await Promise.all([rosterR(tx, [form.id]), formType === "PENGAJAR" ? teacherR(tx, sessions.map((s) => s.id)) : Promise.resolve(new Map<string, number>()), recordCounts(tx, [form.id]), everOpenedPairs(tx, [form.id])]);
    const summaries: SessionSummary[] = sessions.map((s) => {
      const p = pairMetrics(form, s, a.status, now, rR, tR, rc, opened);
      return { id: s.id, date: iso(s.localDate), endDate: iso(s.endLocalDate), start: s.startTime, end: s.endTime, title: s.title, cancelled: s.status === "CANCELLED", availability: p.availability, countable: p.countable, open: p.open, metrics: p.metrics };
    });
    // Pilihan sesi: permintaan valid → sesi terbuka paling awal → sesi terakhir yang sudah dimulai → pertama.
    let selected = summaries.find((s) => s.id === query.sessionId) ?? null;
    let reason: ActivityMonitoring["selectionReason"] = selected ? "REQUESTED" : "NONE";
    if (!selected) {
      selected = summaries.find((s) => s.open) ?? null;
      if (selected) reason = "EARLIEST_OPEN";
    }
    if (!selected) {
      selected = [...summaries].reverse().find((s) => s.countable && !s.cancelled) ?? null;
      if (selected) reason = "LATEST_STARTED";
    }
    if (!selected && summaries.length) {
      selected = summaries[0]!;
      reason = "FIRST";
    }
    const overall = aggregate(summaries.map((s) => ({ m: s.metrics, countable: s.countable })));
    const view = query.view === "matrix" ? "matrix" : "session";
    const pageSize = PAGE_SIZES.includes(query.pageSize ?? 25) ? (query.pageSize ?? 25) : 25;
    const like = likeOf(query.q);
    const nameFilter = like ? Prisma.sql`AND (e."snap_name" ILIKE ${like} OR e."snap_unit_name" ILIKE ${like} OR e."snap_position_title" ILIKE ${like})` : Prisma.empty;
    const result: ActivityMonitoring = {
      asOf: now.toISOString(),
      pollMs: pollInterval({ anyOpen: summaries.some((s) => s.open), final: a.status === "FINAL" }),
      activity: { id: a.id, name: a.name, kind: a.kind, categoryCode: a.category.code, status: a.status, organizerName: a.organizerName, startDate: a.startDate ? iso(a.startDate) : null, endDate: a.endDate ? iso(a.endDate) : null, allowOther: a.allowOther },
      formTypes,
      formType,
      sessions: summaries,
      selectedSessionId: selected?.id ?? null,
      selectionReason: reason,
      overall,
      view,
    };

    if (view === "session" && selected) {
      const sid = selected.id;
      const teacher = formType === "PENGAJAR";
      // Anggota relevan sesi: roster aktif non-Lainnya (peserta/umum) atau penugasan aktif (pengajar).
      const members = teacher
        ? Prisma.sql`FROM "session_teacher" st JOIN "roster_entry" e ON e."id" = st."roster_entry_id" AND e."status" = 'ACTIVE'
            WHERE st."session_id" = ${sid}::uuid AND st."status" = 'ACTIVE'`
        : Prisma.sql`FROM "roster_entry" e WHERE e."form_id" = ${form.id}::uuid AND e."status" = 'ACTIVE' AND e."origin" <> 'LAINNYA'`;
      const statusFilter =
        query.filter === "SUDAH" ? Prisma.sql`AND rec."recorded_at" IS NOT NULL` : query.filter === "BELUM" ? Prisma.sql`AND rec."recorded_at" IS NULL` : Prisma.empty;
      const recJoin = Prisma.sql`LEFT JOIN LATERAL (
          SELECT r."recorded_at" FROM "attendance_record" r
          WHERE r."form_id" = ${form.id}::uuid AND r."session_id" = ${sid}::uuid AND r."roster_entry_id" = e."id" AND r."status" = 'ACTIVE' LIMIT 1
        ) rec ON true`;
      const countRows = await tx.$queryRaw<Array<{ all: bigint; sudah: bigint; filtered: bigint }>>`
        SELECT count(*) AS all, count(rec."recorded_at") AS sudah,
               count(*) FILTER (WHERE true ${nameFilter} ${statusFilter}) AS filtered
        FROM (SELECT e.* ${members}) e ${recJoin}`;
      const counts = countRows[0]!;
      const filteredTotal = Number(counts.filtered);
      const pageCount = Math.max(1, Math.ceil(filteredTotal / pageSize));
      const page = Math.min(Math.max(1, Math.floor(query.page ?? 1)), pageCount);
      const pageRows = await tx.$queryRaw<Array<{ id: string; snap_name: string; snap_position_title: string; snap_unit_name: string; recorded_at: Date | null; added_after_publish: boolean }>>`
        SELECT e."id", e."snap_name", e."snap_position_title", e."snap_unit_name", rec."recorded_at", e."added_after_publish"
        FROM (SELECT e.* ${members}) e ${recJoin}
        WHERE true ${nameFilter} ${statusFilter}
        ORDER BY e."sort_key" COLLATE "C", e."id"
        LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`;
      result.list = {
        items: pageRows.map((r) => ({
          entryId: r.id,
          name: r.snap_name,
          positionTitle: r.snap_position_title,
          unitName: r.snap_unit_name,
          status: cellStatus({ hasRecord: !!r.recorded_at, cancelled: selected!.cancelled, assigned: true, countable: selected!.countable }),
          recordedAt: r.recorded_at ? r.recorded_at.toISOString() : null,
          late: r.added_after_publish,
        })),
        total: filteredTotal,
        page,
        pageSize,
        pageCount,
        counts: { ALL: Number(counts.all), SUDAH: Number(counts.sudah), BELUM: Number(counts.all) - Number(counts.sudah) },
      };
      if (formType === "UMUM") {
        const others = await tx.$queryRaw<Array<{ id: string; snap_name: string; snap_position_title: string; snap_unit_name: string; recorded_at: Date; other_master_match: boolean; other_possible_duplicate: boolean }>>`
          SELECT e."id", e."snap_name", e."snap_position_title", e."snap_unit_name", r."recorded_at", e."other_master_match", e."other_possible_duplicate"
          FROM "attendance_record" r JOIN "roster_entry" e ON e."id" = r."roster_entry_id"
          WHERE r."form_id" = ${form.id}::uuid AND r."session_id" = ${sid}::uuid AND r."status" = 'ACTIVE' AND e."origin" = 'LAINNYA'
          ORDER BY r."recorded_at", r."id" LIMIT 500`;
        result.others = others.map((o) => ({ entryId: o.id, name: o.snap_name, positionTitle: o.snap_position_title, unitName: o.snap_unit_name, recordedAt: o.recorded_at.toISOString(), masterMatch: o.other_master_match, possibleDuplicate: o.other_possible_duplicate }));
      }
    }

    if (view === "matrix") {
      const teacher = formType === "PENGAJAR";
      const colSize = Math.min(MATRIX_COLS_MAX, Math.max(1, Math.floor(query.colSize ?? MATRIX_COLS)));
      const colPageCount = Math.max(1, Math.ceil(summaries.length / colSize));
      const colPage = Math.min(Math.max(1, Math.floor(query.colPage ?? 1)), colPageCount);
      const cols = summaries.slice((colPage - 1) * colSize, colPage * colSize);
      const membersBase = Prisma.sql`FROM "roster_entry" e WHERE e."form_id" = ${form.id}::uuid AND e."status" = 'ACTIVE' AND e."origin" <> 'LAINNYA' ${nameFilter}`;
      const totalRow = await tx.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n ${membersBase}`;
      const total = Number(totalRow[0]!.n);
      const pageCount = Math.max(1, Math.ceil(total / pageSize));
      const page = Math.min(Math.max(1, Math.floor(query.page ?? 1)), pageCount);
      const people = await tx.$queryRaw<Array<{ id: string; snap_name: string; snap_unit_name: string; added_after_publish: boolean }>>`
        SELECT e."id", e."snap_name", e."snap_unit_name", e."added_after_publish" ${membersBase}
        ORDER BY e."sort_key" COLLATE "C", e."id" LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`;
      const pids = people.map((p) => p.id);
      const allSessionIds = summaries.map((s) => s.id);
      const [recs, assigns] = await Promise.all([
        pids.length
          ? tx.$queryRaw<Array<{ roster_entry_id: string; session_id: string; recorded_at: Date }>>`
              SELECT "roster_entry_id", "session_id", "recorded_at" FROM "attendance_record"
              WHERE "form_id" = ${form.id}::uuid AND "status" = 'ACTIVE' AND "roster_entry_id" = ANY(${pids}::uuid[])`
          : Promise.resolve([]),
        teacher && pids.length
          ? tx.$queryRaw<Array<{ roster_entry_id: string; session_id: string }>>`
              SELECT "roster_entry_id", "session_id" FROM "session_teacher"
              WHERE "status" = 'ACTIVE' AND "roster_entry_id" = ANY(${pids}::uuid[]) AND "session_id" = ANY(${allSessionIds}::uuid[])`
          : Promise.resolve([]),
      ]);
      const recMap = new Map(recs.map((r) => [`${r.roster_entry_id}:${r.session_id}`, r.recorded_at]));
      const asgSet = new Set(assigns.map((r) => `${r.roster_entry_id}:${r.session_id}`));
      result.matrix = {
        columns: cols.map((c) => c.id),
        colSize,
        rows: people.map((p) => {
          const cell = (s: SessionSummary) => {
            const rec = recMap.get(`${p.id}:${s.id}`) ?? null;
            const assigned = !teacher || asgSet.has(`${p.id}:${s.id}`);
            return { sessionId: s.id, status: cellStatus({ hasRecord: !!rec, cancelled: s.cancelled, assigned, countable: s.countable }), recordedAt: rec ? rec.toISOString() : null };
          };
          const all = summaries.map(cell);
          return {
            entryId: p.id,
            name: p.snap_name,
            unitName: p.snap_unit_name,
            late: p.added_after_publish,
            cells: all.filter((c) => cols.some((x) => x.id === c.sessionId)),
            filled: all.filter((c) => c.status === "SUDAH").length,
            relevant: all.filter((c) => c.status === "SUDAH" || c.status === "BELUM").length,
          };
        }),
        total,
        page,
        pageSize,
        pageCount,
        colPage,
        colPageCount,
      };
    }
    return result;
  });
}

/** Nama SELURUH yang belum mengisi pada satu sesi (bukan hanya halaman) — tanpa NIP/jabatan/kontak/tautan. */
export async function missingNames(activityId: string, formType: FormType, sessionId: string): Promise<{ activityName: string; session: { title: string | null; date: string; endDate: string; start: string; end: string }; formType: FormType; names: string[] }> {
  return snapshot(async (tx, now) => {
    const a = await liveActivity(tx, activityId);
    const { forms, sessions } = await loadStructure(tx, [a.id]);
    const form = forms.find((f) => f.formType === formType);
    const s = sessions.find((x) => x.id === sessionId);
    if (!form || !s) throw new AppError("NOT_FOUND", { message: "Sesi tidak ditemukan pada kegiatan ini." });
    const [rc, opened] = await Promise.all([recordCounts(tx, [form.id], [s.id]), everOpenedPairs(tx, [form.id])]);
    const av = availability(gateOf(a.status, form, s, now), now, (rc.get(`${s.id}:${form.id}`)?.t ?? 0) > 0, opened.has(`${s.id}:${form.id}`));
    if (!av.countable || s.status === "CANCELLED") throw new AppError("VALIDATION_FAILED", { message: "Sesi belum dibuka atau dibatalkan — belum ada daftar yang belum mengisi." });
    const members =
      formType === "PENGAJAR"
        ? Prisma.sql`FROM "session_teacher" st JOIN "roster_entry" e ON e."id" = st."roster_entry_id" AND e."status" = 'ACTIVE' WHERE st."session_id" = ${s.id}::uuid AND st."status" = 'ACTIVE'`
        : Prisma.sql`FROM "roster_entry" e WHERE e."form_id" = ${form.id}::uuid AND e."status" = 'ACTIVE' AND e."origin" <> 'LAINNYA'`;
    const rows = await tx.$queryRaw<Array<{ snap_name: string }>>`
      SELECT e."snap_name" FROM (SELECT e.* ${members}) e
      LEFT JOIN LATERAL (
        SELECT 1 AS hit FROM "attendance_record" r
        WHERE r."form_id" = ${form.id}::uuid AND r."session_id" = ${s.id}::uuid AND r."roster_entry_id" = e."id" AND r."status" = 'ACTIVE' LIMIT 1
      ) rec ON true
      WHERE rec."hit" IS NULL
      ORDER BY e."sort_key" COLLATE "C", e."id"`;
    return { activityName: a.name, session: { title: s.title, date: iso(s.localDate), endDate: iso(s.endLocalDate), start: s.startTime, end: s.endTime }, formType, names: rows.map((r) => r.snap_name) };
  });
}

export type EntryDetail = {
  entryId: string;
  name: string;
  nip: string | null;
  positionTitle: string;
  unitName: string;
  unitLabel: "Unit Kerja" | "Instansi";
  formType: string;
  origin: "MASTER" | "MANUAL" | "LAINNYA";
  addedAfterPublish: boolean;
  status: "ACTIVE" | "REMOVED";
  flags: { masterMatch: boolean; possibleDuplicate: boolean };
  records: Array<{ recordId: string; formType: string; sessionId: string; title: string | null; date: string; endDate: string; start: string; end: string; recordedAt: string; viaOther: boolean; reopenedPast: boolean; gateManual: boolean; kit: { checked: number; total: number; items: Array<{ label: string; checked: boolean }> } | null }>;
  /** M6.1: Hapus Tanda Tangan hanya pada kegiatan terpublikasi (bukan final/draf/terhapus). */
  canVoid: boolean;
};

/** Detail identitas admin ON DEMAND (satu entri; NIP lengkap). Tanpa TTD/hash. Akses dicatat (tanpa NIP). */
export async function entryDetail(activityId: string, entryId: string, actor: Actor): Promise<EntryDetail> {
  const d = await snapshot(async (tx) => {
    const act = await liveActivity(tx, activityId);
    const e = await tx.rosterEntry.findFirst({
      where: { id: entryId, activityId },
      select: { id: true, snapName: true, snapNip: true, snapPositionTitle: true, snapUnitName: true, personKind: true, formType: true, origin: true, addedAfterPublish: true, status: true, otherMasterMatch: true, otherPossibleDup: true },
    });
    if (!e) throw new AppError("NOT_FOUND", { message: "Data tidak ditemukan pada kegiatan ini." });
    const recs = await tx.attendanceRecord.findMany({
      where: { rosterEntryId: e.id, activityId, status: "ACTIVE" },
      orderBy: [{ sessionDate: "asc" }, { sessionStart: "asc" }],
      select: { id: true, formType: true, sessionId: true, sessionTitle: true, sessionDate: true, sessionEndDate: true, sessionStart: true, sessionEnd: true, recordedAt: true, viaOther: true, reopenedPast: true, gateManual: true, kitItems: { orderBy: { position: "asc" }, select: { label: true, checked: true } } },
    });
    return {
      entryId: e.id,
      name: e.snapName,
      nip: e.snapNip,
      positionTitle: e.snapPositionTitle,
      unitName: e.snapUnitName,
      unitLabel: e.personKind === "INTERNAL" ? ("Unit Kerja" as const) : ("Instansi" as const),
      formType: e.formType,
      origin: e.origin,
      addedAfterPublish: e.addedAfterPublish,
      status: e.status,
      flags: { masterMatch: e.otherMasterMatch, possibleDuplicate: e.otherPossibleDup },
      records: recs.map((r) => ({
        recordId: r.id, formType: r.formType, sessionId: r.sessionId, title: r.sessionTitle, date: iso(r.sessionDate), endDate: iso(r.sessionEndDate), start: r.sessionStart, end: r.sessionEnd, recordedAt: r.recordedAt.toISOString(), viaOther: r.viaOther, reopenedPast: r.reopenedPast, gateManual: r.gateManual,
        kit: r.kitItems.length ? { checked: r.kitItems.filter((k) => k.checked).length, total: r.kitItems.length, items: r.kitItems } : null,
      })),
      canVoid: act.status === "DIPUBLIKASIKAN",
    };
  });
  await recordAudit({ actorKind: "ADMIN", actorSessionId: actor.sessionId, action: "monitoring.identity.view", entityType: "roster_entry", entityId: entryId, activityId, requestId: actor.requestId ?? null });
  return d;
}

/** M6.1: form pendukung yang sedang TERBUKA per kegiatan (R = peserta terdaftar aktif, H = catatan aktif). */
async function auxOpenByActivity(tx: Tx, activityIds: string[], now: Date): Promise<Map<string, CenterItem["auxOpen"]>> {
  const out = new Map<string, CenterItem["auxOpen"]>();
  if (!activityIds.length) return out;
  const forms = await tx.attendanceForm.findMany({
    where: { activityId: { in: activityIds }, formType: { in: ["SEMINAR_KIT", "CHECKIN"] }, enabled: true, activity: { status: "DIPUBLIKASIKAN" } },
    select: { id: true, activityId: true, formType: true, openBeforeMin: true, closeAfterMin: true, auxWindows: { select: { status: true, startsAt: true, endsAt: true, policies: true } } },
  });
  for (const f of forms) {
    const w = f.auxWindows[0];
    if (!w) continue;
    const p = w.policies.find((x) => x.formId === f.id) ?? null;
    const g = evaluateGate({ activityStatus: "DIPUBLIKASIKAN", sessionStatus: w.status, startsAt: w.startsAt, endsAt: w.endsAt, formOpenBefore: f.openBeforeMin, formCloseAfter: f.closeAfterMin, policy: p }, now);
    if (g.state !== "TERBUKA" || !(await auxFormReady(tx, f.id, f.formType))) continue;
    const [R, H] = await Promise.all([
      tx.rosterEntry.count({ where: { activityId: f.activityId, formType: "PESERTA", status: "ACTIVE", origin: { not: "LAINNYA" } } }),
      tx.attendanceRecord.count({ where: { formId: f.id, status: "ACTIVE" } }),
    ]);
    out.set(f.activityId, [...(out.get(f.activityId) ?? []), { formType: f.formType as "SEMINAR_KIT" | "CHECKIN", R, H }]);
  }
  return out;
}

export { wibTime };
