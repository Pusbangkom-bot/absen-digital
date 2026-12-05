/**
 * M7 §10 — Riwayat Aktivitas admin (baca `audit_log` append-only). Filter periode, kelompok tindakan, kegiatan, hasil;
 * berhalaman. Redaksi: hanya kunci perubahan yang aman (allowlist) — tidak pernah NIP, PNG/TTD, password, token,
 * rahasia, atau payload mentah. Akun bersama: pelaku = referensi sesi admin (bukan identitas individu). Tanpa ekspor.
 */
import { randomUUID } from "node:crypto";
import { db, type Prisma } from "@/shared/db";
import { AppError } from "@/shared/errors";
import { recordAudit } from "@/modules/audit";

export const ACTIVITY_LOG_PAGE_SIZE = 25;
export type LogGroup = "FINALISASI" | "ARSIP" | "BUKA_KEMBALI" | "KOREKSI" | "UJI_COBA" | "HAPUS" | "LAINNYA_ID" | "RETENSI" | "KEGIATAN" | "AKSES";
export type LogOutcome = "BERHASIL" | "GAGAL" | "DIBATALKAN";
export type ActivityLogFilter = { from?: string | null; to?: string | null; group?: LogGroup | null; activityId?: string | null; outcome?: LogOutcome | null };
/** `trace` = penelusuran audit lengkap (hanya baca): termasuk entri yang disembunyikan & catatan pembersihan. */
export type ActivityLogQuery = ActivityLogFilter & { page?: number; trace?: boolean };
export type ActivityLogRow = {
  id: string;
  occurredAt: string;
  label: string;
  group: LogGroup;
  outcome: LogOutcome;
  activity: { id: string; name: string } | null;
  reason: string | null;
  sessionRef: string | null;
  actor: "Administrator" | "Sistem" | "Publik";
  details: Array<{ key: string; value: string }>;
  /** Peristiwa terlindungi: tidak dapat dihapus dari tampilan. */
  protected: boolean;
  /** Hanya pada penelusuran lengkap: waktu entri disembunyikan dari daftar. */
  hiddenAt: string | null;
};
export type ActivityLogResult = {
  rows: ActivityLogRow[];
  total: number;
  page: number;
  pageCount: number;
  /** Jumlah entri yang dapat dihapus dari tampilan pada hasil (filter) ini. */
  eligible: number;
  /** Jumlah entri yang dapat dihapus pada seluruh daftar (tanpa filter) — dasar "Hapus Semua". */
  eligibleAll: number;
  /** Waktu pembersihan terakhir (untuk keadaan kosong "Riwayat telah dibersihkan"). */
  lastCleanupAt: string | null;
  trace: boolean;
};

const LABELS: Record<string, [string, LogGroup]> = {
  "activity.finalize.request": ["Finalisasi diminta", "FINALISASI"],
  "activity.finalize": ["Kegiatan difinalisasi — arsip tersimpan", "FINALISASI"],
  "activity.finalize.failed": ["Finalisasi gagal — tidak ada arsip parsial", "FINALISASI"],
  "activity.finalize.cancelled": ["Finalisasi dibatalkan", "FINALISASI"],
  "activity.finalize.cancel_request": ["Pembatalan finalisasi diminta", "FINALISASI"],
  "activity.reopen": ["Kegiatan dibuka kembali", "BUKA_KEMBALI"],
  "archive.download": ["Arsip final diunduh", "ARSIP"],
  "archive.integrity_failed": ["Pemeriksaan keutuhan arsip gagal", "ARSIP"],
  "document.download": ["PDF operasional diunduh", "ARSIP"],
  "attendance.void": ["Tanda tangan dihapus", "KOREKSI"],
  "attendance.grant.create": ["Akses pengisian ulang dibuat", "KOREKSI"],
  "attendance.grant.revoke": ["Akses pengisian ulang dicabut", "KOREKSI"],
  "attendance.submit.correction": ["Pengisian ulang tercatat", "KOREKSI"],
  "activity.trial_mark": ["Ditandai sebagai uji coba", "UJI_COBA"],
  "activity.trial_unmark": ["Penanda uji coba dicabut", "UJI_COBA"],
  "activity.trial_authorize": ["Otorisasi uji coba lama", "UJI_COBA"],
  "trial.legacy_authorize.denied": ["Otorisasi uji coba lama ditolak", "UJI_COBA"],
  "activity.documents_clear": ["Dokumen uji coba dibersihkan", "UJI_COBA"],
  "activity.delete_logical": ["Kegiatan dihapus", "HAPUS"],
  "activity.delete_permanent": ["Draf dihapus permanen", "HAPUS"],
  "activity.other.resolve": ["Identitas Lainnya diverifikasi", "LAINNYA_ID"],
  "retention.policy.version": ["Kebijakan retensi diperbarui", "RETENSI"],
  "retention.hold.place": ["Penahanan pemusnahan diaktifkan", "RETENSI"],
  "retention.hold.release": ["Penahanan pemusnahan dilepas", "RETENSI"],
  "activity.publish": ["Kegiatan dipublikasikan", "KEGIATAN"],
  "activity.gate.set": ["Status buka/tutup diubah", "KEGIATAN"],
  "activity.gate.reopen_past": ["Sesi lampau dibuka kembali", "KEGIATAN"],
  "auth.login": ["Masuk", "AKSES"],
  "auth.logout": ["Keluar", "AKSES"],
  "po_proof.setup": ["Bukti otorisasi PO disiapkan", "UJI_COBA"],
  "po_proof.rotate": ["Bukti otorisasi PO diganti", "UJI_COBA"],
  "activity_log.cleanup": ["Riwayat dibersihkan dari tampilan", "AKSES"],
};
/** Label bisnis berdasarkan awalan untuk tindakan yang tidak terdaftar persis (urutan = paling spesifik dulu). */
const PREFIX_LABELS: Array<[string, string, LogGroup]> = [
  ["auth.login", "Masuk", "AKSES"],
  ["auth.credentials", "Akun administrator diatur", "AKSES"],
  ["activity.roster.add_unit", "Peserta ditambahkan dari unit kerja", "KEGIATAN"],
  ["activity.roster.add", "Peserta ditambahkan", "KEGIATAN"],
  ["activity.roster.", "Daftar peserta diubah", "KEGIATAN"],
  ["activity.draft.create", "Draf kegiatan dibuat", "KEGIATAN"],
  ["activity.draft.", "Draf kegiatan diperbarui", "KEGIATAN"],
  ["activity.session.create", "Sesi ditambahkan", "KEGIATAN"],
  ["activity.session.teachers", "Pengajar sesi diatur", "KEGIATAN"],
  ["activity.session.", "Sesi diubah", "KEGIATAN"],
  ["activity.schedule_import.", "Impor jadwal", "KEGIATAN"],
  ["activity.schedule.", "Jadwal diatur", "KEGIATAN"],
  ["activity.aux.", "Administrasi pendukung diatur", "KEGIATAN"],
  ["activity.duplicate", "Kegiatan diduplikasi", "KEGIATAN"],
  ["activity.options", "Pengaturan kegiatan diubah", "KEGIATAN"],
  ["activity.info", "Identitas kegiatan diubah", "KEGIATAN"],
  ["monitoring.identity.view", "Detail identitas dilihat", "KEGIATAN"],
  ["master.", "Data master diubah", "KEGIATAN"],
];
function labelOf(action: string): [string, LogGroup] {
  const exact = LABELS[action];
  if (exact) return exact;
  const p = PREFIX_LABELS.find(([k]) => action.startsWith(k));
  return p ? [p[1], p[2]] : ["Perubahan data", "KEGIATAN"];
}
const GROUP_PREFIX: Record<LogGroup, string[]> = {
  FINALISASI: ["activity.finalize"],
  ARSIP: ["archive.", "document.download"],
  BUKA_KEMBALI: ["activity.reopen"],
  KOREKSI: ["attendance.void", "attendance.grant.", "attendance.submit.correction"],
  UJI_COBA: ["activity.trial_", "trial.", "activity.documents_clear", "po_proof."],
  HAPUS: ["activity.delete_"],
  LAINNYA_ID: ["activity.other."],
  RETENSI: ["retention."],
  KEGIATAN: ["activity.publish", "activity.gate.", "activity.info", "activity.aux.", "activity.roster.", "activity.session"],
  AKSES: ["auth.", "activity_log."],
};
/**
 * Peristiwa TERLINDUNGI — tidak dapat dihapus dari tampilan (ditegakkan juga oleh trigger DB `activity_log_hidden_guard`):
 * catatan tindakan pembersihan, kegagalan keutuhan arsip, penahanan pemusnahan & kebijakan retensi.
 */
export const PROTECTED_ACTIONS = ["archive.integrity_failed", "retention.hold.place", "retention.hold.release", "retention.policy.version"] as const;
const CLEANUP_PREFIX = "activity_log.";
export function isProtectedAction(action: string): boolean {
  return action.startsWith(CLEANUP_PREFIX) || (PROTECTED_ACTIONS as readonly string[]).includes(action);
}
/** Kunci perubahan yang boleh tampil (nilai primitif saja; sisanya tidak ditampilkan). */
const SAFE_KEYS: Record<string, string> = {
  versionNo: "Versi arsip",
  documents: "Jumlah dokumen",
  kind: "Jenis",
  orientation: "Orientasi",
  formType: "Jenis daftar hadir",
  reasonCode: "Alasan",
  validUntil: "Berlaku sampai",
  closedGates: "Gate ditutup",
  records: "Catatan",
  voided: "Dibatalkan",
  source: "Sumber",
  channel: "Kanal",
  code: "Kode",
  resolution: "Resolusi",
  scope: "Cakupan",
  hidden: "Entri disembunyikan",
  verificationStatus: "Status verifikasi",
  finalDisposition: "Nasib akhir",
  outcome: "Hasil",
  status: "Status",
  from: "Dari",
  to: "Ke",
};

/** Label bisnis untuk kode alasan hapus tanda tangan (tampilan saja; kode tersimpan tidak diubah). */
const REASON_CODE_LABEL: Record<string, string> = { SALAH_NAMA: "Salah memilih nama", SALAH_SESI: "Salah sesi", UJI_COBA: "Pengisian percobaan", LAINNYA: "Lainnya" };
const SCOPE_LABEL: Record<string, string> = { SELECTED: "Entri terpilih", FILTER: "Hasil filter", ALL: "Seluruh riwayat" };

function outcomeOf(action: string): LogOutcome {
  if (/\.(failed|denied|integrity_failed)$/.test(action)) return "GAGAL";
  if (/\.(cancelled)$/.test(action)) return "DIBATALKAN";
  return "BERHASIL";
}

function details(changes: unknown): Array<{ key: string; value: string }> {
  if (!changes || typeof changes !== "object" || Array.isArray(changes)) return [];
  const out: Array<{ key: string; value: string }> = [];
  for (const [k, v] of Object.entries(changes as Record<string, unknown>)) {
    const label = SAFE_KEYS[k];
    if (!label || v === null || v === undefined || typeof v === "object") continue;
    const text = k === "reasonCode" && typeof v === "string" && v in REASON_CODE_LABEL ? REASON_CODE_LABEL[v]! : k === "scope" && typeof v === "string" && v in SCOPE_LABEL ? SCOPE_LABEL[v]! : String(v);
    out.push({ key: label, value: text.slice(0, 120) });
  }
  return out.slice(0, 8);
}

const day = (s: string | null | undefined) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null);

/** Filter Prisma bersama (daftar, pratinjau, pembersihan) — satu sumber agar cakupan selalu identik. */
function filterWhere(query: ActivityLogFilter): Prisma.AuditLogWhereInput {
  const where: Prisma.AuditLogWhereInput = { actorKind: { in: ["ADMIN", "SYSTEM"] } };
  const from = day(query.from);
  const to = day(query.to);
  if (from || to) where.occurredAt = { ...(from ? { gte: new Date(`${from}T00:00:00+07:00`) } : {}), ...(to ? { lt: new Date(new Date(`${to}T00:00:00+07:00`).getTime() + 86_400_000) } : {}) };
  if (query.activityId && /^[0-9a-f-]{36}$/i.test(query.activityId)) where.activityId = query.activityId;
  const ors: Prisma.AuditLogWhereInput[] = [];
  if (query.group && GROUP_PREFIX[query.group]) for (const p of GROUP_PREFIX[query.group]) ors.push({ action: { startsWith: p } });
  if (ors.length) where.OR = ors;
  if (query.outcome === "GAGAL") where.AND = [{ OR: [{ action: { endsWith: ".failed" } }, { action: { endsWith: ".denied" } }, { action: { endsWith: ".integrity_failed" } }] }];
  if (query.outcome === "DIBATALKAN") where.AND = [{ action: { endsWith: ".cancelled" } }];
  if (query.outcome === "BERHASIL") where.AND = [{ NOT: { action: { endsWith: ".failed" } } }, { NOT: { action: { endsWith: ".denied" } } }, { NOT: { action: { endsWith: ".cancelled" } } }];
  return where;
}

/** Daftar operasional: tanpa entri yang disembunyikan dan tanpa catatan tindakan pembersihan itu sendiri. */
function visibleWhere(query: ActivityLogFilter): Prisma.AuditLogWhereInput {
  return { AND: [filterWhere(query), { hidden: { is: null } }, { NOT: { action: { startsWith: CLEANUP_PREFIX } } }] };
}

/** Entri yang boleh dihapus dari tampilan: terlihat dan bukan peristiwa terlindungi. */
function eligibleWhere(query: ActivityLogFilter): Prisma.AuditLogWhereInput {
  return { AND: [visibleWhere(query), { action: { notIn: [...PROTECTED_ACTIONS] } }] };
}

export async function activityLog(query: ActivityLogQuery): Promise<ActivityLogResult> {
  const trace = query.trace === true;
  const where = trace ? filterWhere(query) : visibleWhere(query);
  const [total, eligible, eligibleAll, last] = await Promise.all([
    db().auditLog.count({ where }),
    trace ? Promise.resolve(0) : db().auditLog.count({ where: eligibleWhere(query) }),
    trace ? Promise.resolve(0) : db().auditLog.count({ where: eligibleWhere({}) }),
    db().activityLogCleanup.findFirst({ orderBy: [{ createdAt: "desc" }], select: { createdAt: true } }),
  ]);
  const pageCount = Math.max(1, Math.ceil(total / ACTIVITY_LOG_PAGE_SIZE));
  const page = Math.min(Math.max(1, query.page ?? 1), pageCount);
  const rows = await db().auditLog.findMany({
    where,
    orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
    skip: (page - 1) * ACTIVITY_LOG_PAGE_SIZE,
    take: ACTIVITY_LOG_PAGE_SIZE,
    select: { id: true, occurredAt: true, action: true, actorKind: true, actorSessionId: true, activityId: true, reason: true, changes: true, ...(trace ? { hidden: { select: { cleanup: { select: { createdAt: true } } } } } : {}) },
  });
  const acts = await db().activity.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.activityId).filter((x): x is string => !!x))] } }, select: { id: true, name: true } });
  return {
    total,
    page,
    pageCount,
    eligible,
    eligibleAll,
    lastCleanupAt: last ? last.createdAt.toISOString() : null,
    trace,
    rows: rows.map((r) => {
      const [label, group] = labelOf(r.action);
      const act = r.activityId ? acts.find((a) => a.id === r.activityId) : null;
      const hidden = (r as { hidden?: { cleanup: { createdAt: Date } } | null }).hidden;
      return {
        id: String(r.id),
        occurredAt: r.occurredAt.toISOString(),
        label,
        group,
        outcome: outcomeOf(r.action),
        activity: act ? { id: act.id, name: act.name } : null,
        reason: r.reason ? r.reason.slice(0, 500) : null,
        sessionRef: r.actorSessionId ? `Sesi …${r.actorSessionId.slice(-6)}` : null,
        actor: r.actorKind === "ADMIN" ? "Administrator" : r.actorKind === "SYSTEM" ? "Sistem" : "Publik",
        details: details(r.changes),
        protected: isProtectedAction(r.action),
        hiddenAt: hidden ? hidden.cleanup.createdAt.toISOString() : null,
      };
    }),
  };
}

// ── Pembersihan tampilan (penghapusan LOGIS) ─────────────────────────────────

export const CLEANUP_MAX_SELECTED = 1000;
const CLEANUP_BATCH = 5000;
const CLEANUP_TX = { maxWait: 10_000, timeout: 120_000 } as const;

export type CleanupScope = "SELECTED" | "FILTER" | "ALL";
export type CleanupTarget = { scope: "SELECTED"; ids: string[] } | { scope: "FILTER"; filter: ActivityLogFilter } | { scope: "ALL" };
export type CleanupPreview = { scope: CleanupScope; count: number; protectedCount: number; cutoffId: string | null; requested: number };
export type CleanupResult = { cleanupId: string; scope: CleanupScope; hidden: number; replayed: boolean };

function parseIds(ids: string[]): bigint[] {
  const out = new Set<bigint>();
  for (const id of ids) {
    if (!/^[1-9][0-9]{0,18}$/.test(id)) throw new AppError("VALIDATION_FAILED", { message: "Pilihan riwayat tidak valid." });
    out.add(BigInt(id));
  }
  if (out.size === 0) throw new AppError("VALIDATION_FAILED", { message: "Pilih minimal satu entri riwayat." });
  if (out.size > CLEANUP_MAX_SELECTED) throw new AppError("VALIDATION_FAILED", { message: `Maksimal ${CLEANUP_MAX_SELECTED} entri per tindakan. Gunakan “Pilih seluruh hasil filter” atau “Hapus Semua”.` });
  return [...out];
}

function targetWhere(t: CleanupTarget, cutoff: bigint | null): Prisma.AuditLogWhereInput {
  if (t.scope === "SELECTED") return { AND: [eligibleWhere({}), { id: { in: parseIds(t.ids) } }] };
  const base = eligibleWhere(t.scope === "FILTER" ? t.filter : {});
  return cutoff === null ? base : { AND: [base, { id: { lte: cutoff } }] };
}

/** Pratinjau jumlah & cutoff (dibekukan server). Aktivitas yang tercatat setelah pratinjau tidak ikut tersembunyi. */
export async function previewActivityLogCleanup(t: CleanupTarget): Promise<CleanupPreview> {
  if (t.scope === "SELECTED") {
    const ids = parseIds(t.ids);
    const [count, prot] = await Promise.all([
      db().auditLog.count({ where: targetWhere(t, null) }),
      db().auditLog.count({ where: { AND: [visibleWhere({}), { id: { in: ids } }, { action: { in: [...PROTECTED_ACTIONS] } }] } }),
    ]);
    return { scope: "SELECTED", count, protectedCount: prot, cutoffId: null, requested: ids.length };
  }
  const filter = t.scope === "FILTER" ? t.filter : {};
  const [agg, count, prot] = await Promise.all([
    db().auditLog.aggregate({ where: eligibleWhere(filter), _max: { id: true } }),
    db().auditLog.count({ where: eligibleWhere(filter) }),
    db().auditLog.count({ where: { AND: [visibleWhere(filter), { action: { in: [...PROTECTED_ACTIONS] } }] } }),
  ]);
  return { scope: t.scope, count, protectedCount: prot, cutoffId: agg._max.id !== null ? String(agg._max.id) : null, requested: count };
}

/**
 * Menyembunyikan entri dari daftar Riwayat Aktivitas (LOGIS). Tidak pernah UPDATE/DELETE `audit_log`.
 * - Idempoten per `requestKey` (klik ganda/ulang kirim → hasil yang sama, tanpa jurnal ganda).
 * - Diserialkan antar-admin dengan advisory lock transaksi; entri yang sudah disembunyikan admin lain dilewati.
 * - FILTER/ALL memakai cutoff yang dibekukan saat pratinjau; bila jumlah memenuhi syarat ≤ cutoff BERTAMBAH
 *   (catatan terlambat commit), ditolak 409 agar admin meninjau ulang — tidak pernah menyembunyikan lebih dari yang dikonfirmasi.
 * - Tindakan dicatat sebagai peristiwa audit terlindungi `activity_log.cleanup` (tidak tampil di daftar operasional).
 */
export async function cleanupActivityLog(
  input: { requestKey: string; reason: string; target: CleanupTarget; cutoffId: string | null; expected: number },
  actor: { sessionId: string | null; requestId?: string | null },
): Promise<CleanupResult> {
  const reason = String(input.reason ?? "").replace(/\s+/g, " ").trim();
  if (reason.length < 3) throw new AppError("VALIDATION_FAILED", { message: "Alasan wajib diisi (minimal 3 karakter).", fields: { reason: "Alasan wajib diisi." } });
  if (reason.length > 500) throw new AppError("VALIDATION_FAILED", { message: "Alasan maksimal 500 karakter.", fields: { reason: "Maksimal 500 karakter." } });
  const scope = input.target.scope;
  let cutoff: bigint | null = null;
  if (scope !== "SELECTED") {
    if (!input.cutoffId || !/^[1-9][0-9]{0,18}$/.test(input.cutoffId)) throw new AppError("VALIDATION_FAILED", { message: "Data pratinjau tidak valid. Muat ulang halaman." });
    cutoff = BigInt(input.cutoffId);
  }
  const prior = await db().activityLogCleanup.findUnique({ where: { requestKey: input.requestKey }, select: { id: true, scope: true, hiddenCount: true } });
  if (prior) return { cleanupId: prior.id, scope: prior.scope as CleanupScope, hidden: prior.hiddenCount, replayed: true };
  return db().$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('activity_log_cleanup'))`;
    const again = await tx.activityLogCleanup.findUnique({ where: { requestKey: input.requestKey }, select: { id: true, scope: true, hiddenCount: true } });
    if (again) return { cleanupId: again.id, scope: again.scope as CleanupScope, hidden: again.hiddenCount, replayed: true };
    const ids = (await tx.auditLog.findMany({ where: targetWhere(input.target, cutoff), select: { id: true }, orderBy: { id: "asc" } })).map((r) => r.id);
    if (scope !== "SELECTED" && ids.length > input.expected) {
      throw new AppError("VERSION_CONFLICT", { message: "Riwayat berubah sejak dialog dibuka. Tinjau kembali jumlah entri lalu ulangi." });
    }
    const id = randomUUID();
    const filter = input.target.scope === "FILTER" ? (JSON.parse(JSON.stringify(input.target.filter)) as Prisma.InputJsonValue) : undefined;
    await tx.activityLogCleanup.create({
      data: { id, requestKey: input.requestKey, actorSessionId: actor.sessionId, scope, reason, cutoffAuditId: cutoff, ...(filter !== undefined ? { filter } : {}), hiddenCount: ids.length },
    });
    for (let i = 0; i < ids.length; i += CLEANUP_BATCH) {
      await tx.activityLogHidden.createMany({ data: ids.slice(i, i + CLEANUP_BATCH).map((auditLogId) => ({ auditLogId, cleanupId: id })) });
    }
    await recordAudit(
      { actorKind: "ADMIN", actorSessionId: actor.sessionId, action: "activity_log.cleanup", entityType: "activity_log_cleanup", entityId: id, activityId: null, reason, changes: { scope, hidden: ids.length }, requestId: actor.requestId ?? null },
      tx,
    );
    return { cleanupId: id, scope, hidden: ids.length, replayed: false };
  }, CLEANUP_TX);
}
