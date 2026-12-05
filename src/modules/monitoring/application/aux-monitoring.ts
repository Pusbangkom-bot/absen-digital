/**
 * M6.1 — Monitoring administrasi pendukung (Seminar Kit, Check-in). READ-ONLY, satu snapshot REPEATABLE READ.
 * Definisi (terpisah dari progres pembelajaran):
 *  R = peserta terdaftar aktif (roster PESERTA, origin ≠ LAINNYA) — sama untuk kit & check-in;
 *  H = peserta dengan catatan AKTIF pada form; B = R − H hanya bila jendela layak dihitung (pernah/sedang dibuka);
 *  Kit lengkap/sebagian = relatif terhadap versi yang DITANDATANGANI (bukan konfigurasi terkini).
 *  Rekap Barang: per ID barang stabil; pembilang = dicentang, penyebut = penerimaan bertanda tangan yang MENAMPILKAN
 *  barang itu (barang di luar versi = tidak berlaku, bukan "tidak diterima"); peserta belum mengisi = konteks terpisah.
 * Tanpa NIP, tanpa TTD, tanpa data barang per orang di daftar (hanya jumlah).
 */
import { auxFormReady, auxReadiness, currentKit, evaluateGate, everOpenedPairs } from "@/modules/activities";
import { Prisma } from "@/shared/db";
import { AppError } from "@/shared/errors";
import { availability, metrics, pollInterval, type Availability, type Metrics } from "../domain/metrics";
import { snapshot } from "./monitoring-service";

type AuxType = "SEMINAR_KIT" | "CHECKIN";
export type AuxRowStatus = "LENGKAP" | "SEBAGIAN" | "SUDAH" | "BELUM" | "BELUM_DIBUKA";
export type AuxMonitoringQuery = { view?: "list" | "items"; filter?: "ALL" | "SUDAH" | "BELUM" | "LENGKAP" | "SEBAGIAN"; q?: string | null; page?: number; pageSize?: number };
export type AuxMonitoring = {
  asOf: string;
  pollMs: number;
  activity: { id: string; name: string; status: "DRAF" | "DIPUBLIKASIKAN" | "FINAL" };
  formType: AuxType;
  ready: boolean;
  issues: string[];
  location: string | null;
  window: { sessionId: string; date: string; endDate: string; start: string; end: string; availability: Availability; countable: boolean; open: boolean } | null;
  metrics: Metrics;
  kit: { complete: number; partial: number; currentVersionNo: number | null } | null;
  view: "list" | "items";
  list?: { items: Array<{ entryId: string; recordId: string | null; name: string; positionTitle: string; unitName: string; status: AuxRowStatus; received: { checked: number; total: number } | null; recordedAt: string | null; late: boolean }>; total: number; page: number; pageSize: number; pageCount: number; counts: Record<"ALL" | "SUDAH" | "BELUM" | "LENGKAP" | "SEBAGIAN", number> };
  items?: { rows: Array<{ itemId: string; label: string; otherLabels: string[]; applicable: number; checked: number; notConfirmed: number; inCurrent: boolean }>; signed: number; unsigned: number; versions: Array<{ versionNo: number; receipts: number }> };
};

const PAGE_SIZES = [25, 50, 100];
const iso = (d: Date) => d.toISOString().slice(0, 10);

export async function auxMonitoring(activityId: string, formType: AuxType, query: AuxMonitoringQuery): Promise<AuxMonitoring> {
  return snapshot(async (tx, now) => {
    const a = await tx.activity.findFirst({ where: { id: activityId, deletedAt: null }, select: { id: true, name: true, status: true, kind: true } });
    if (!a) throw new AppError("NOT_FOUND", { message: "Kegiatan tidak ditemukan." });
    if (a.status === "DRAF") throw new AppError("VALIDATION_FAILED", { message: "Monitoring tersedia setelah kegiatan dipublikasikan." });
    const f = await tx.attendanceForm.findFirst({ where: { activityId, formType, enabled: true }, select: { id: true, location: true, openBeforeMin: true, closeAfterMin: true, auxWindows: { select: { id: true, localDate: true, endLocalDate: true, startTime: true, endTime: true, startsAt: true, endsAt: true, status: true, policies: true } } } });
    const peserta = await tx.attendanceForm.findFirst({ where: { activityId, formType: "PESERTA" }, select: { id: true } });
    if (!f || !peserta) throw new AppError("NOT_FOUND", { message: "Form tidak aktif pada kegiatan ini." });
    const kitCur = formType === "SEMINAR_KIT" ? await currentKit(tx, f.id) : null;
    const ready = await auxFormReady(tx, f.id, formType);
    const issues = auxReadiness({ type: formType, enabled: true, hasWindow: f.auxWindows.length > 0, location: f.location, kitItemCount: kitCur?.items.length ?? 0 }).issues;
    const w = f.auxWindows[0] ?? null;
    const R = await tx.rosterEntry.count({ where: { formId: peserta.id, status: "ACTIVE", origin: { not: "LAINNYA" } } });
    const H = await tx.attendanceRecord.count({ where: { formId: f.id, status: "ACTIVE" } });
    let win: AuxMonitoring["window"] = null;
    let countable = false;
    if (w) {
      const p = w.policies.find((x) => x.formId === f.id) ?? null;
      const g = evaluateGate({ activityStatus: a.status, sessionStatus: w.status, startsAt: w.startsAt, endsAt: w.endsAt, formOpenBefore: f.openBeforeMin, formCloseAfter: f.closeAfterMin, policy: p }, now);
      const opened = (await everOpenedPairs(tx, [f.id])).has(`${w.id}:${f.id}`);
      const av = availability(ready ? g : { ...g, state: g.state === "TERBUKA" ? "BELUM_DIBUKA" : g.state }, now, H > 0, opened);
      countable = av.countable;
      win = { sessionId: w.id, date: iso(w.localDate), endDate: iso(w.endLocalDate), start: w.startTime, end: w.endTime, availability: av.availability, countable: av.countable, open: av.open && ready };
    }
    const m = metrics({ R, H: Math.min(H, R), A: 0, anomaly: Math.max(0, H - R) }, countable);
    // Lengkap/sebagian per catatan (relatif versi yang ditandatangani).
    let kitAgg: AuxMonitoring["kit"] = null;
    if (formType === "SEMINAR_KIT") {
      const rows = await tx.$queryRaw<Array<{ complete: bigint; partial: bigint }>>`
        SELECT count(*) FILTER (WHERE t.checked = t.total) AS complete, count(*) FILTER (WHERE t.checked < t.total) AS partial
        FROM (SELECT r."id", count(k.*) AS total, count(k.*) FILTER (WHERE k."checked") AS checked
              FROM "attendance_record" r JOIN "attendance_kit_item" k ON k."record_id" = r."id"
              WHERE r."form_id" = ${f.id}::uuid AND r."status" = 'ACTIVE' GROUP BY r."id") t`;
      kitAgg = { complete: Number(rows[0]?.complete ?? 0), partial: Number(rows[0]?.partial ?? 0), currentVersionNo: kitCur?.versionNo ?? null };
    }
    const result: AuxMonitoring = {
      asOf: now.toISOString(),
      pollMs: pollInterval({ anyOpen: !!win?.open, final: a.status === "FINAL" }),
      activity: { id: a.id, name: a.name, status: a.status },
      formType,
      ready,
      issues,
      location: formType === "CHECKIN" ? f.location : null,
      window: win,
      metrics: m,
      kit: kitAgg,
      view: query.view === "items" && formType === "SEMINAR_KIT" ? "items" : "list",
    };

    if (result.view === "list") {
      const pageSize = PAGE_SIZES.includes(query.pageSize ?? 25) ? (query.pageSize ?? 25) : 25;
      const t = String(query.q ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
      const like = t ? `%${t.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
      const nameFilter = like ? Prisma.sql`AND (e."snap_name" ILIKE ${like} OR e."snap_unit_name" ILIKE ${like} OR e."snap_position_title" ILIKE ${like})` : Prisma.empty;
      const base = Prisma.sql`
        FROM "roster_entry" e
        LEFT JOIN LATERAL (
          SELECT r."id", r."recorded_at",
                 (SELECT count(*) FROM "attendance_kit_item" k WHERE k."record_id" = r."id") AS total,
                 (SELECT count(*) FROM "attendance_kit_item" k WHERE k."record_id" = r."id" AND k."checked") AS checked
          FROM "attendance_record" r WHERE r."form_id" = ${f.id}::uuid AND r."roster_entry_id" = e."id" AND r."status" = 'ACTIVE' LIMIT 1
        ) rec ON true
        WHERE e."form_id" = ${peserta.id}::uuid AND e."status" = 'ACTIVE' AND e."origin" <> 'LAINNYA' ${nameFilter}`;
      const kitMode = formType === "SEMINAR_KIT";
      const statusFilter =
        query.filter === "SUDAH" ? Prisma.sql`AND rec."id" IS NOT NULL`
        : query.filter === "BELUM" ? Prisma.sql`AND rec."id" IS NULL`
        : query.filter === "LENGKAP" && kitMode ? Prisma.sql`AND rec."id" IS NOT NULL AND rec."checked" = rec."total"`
        : query.filter === "SEBAGIAN" && kitMode ? Prisma.sql`AND rec."id" IS NOT NULL AND rec."checked" < rec."total"`
        : Prisma.empty;
      const cnt = await tx.$queryRaw<Array<{ all: bigint; sudah: bigint; lengkap: bigint; sebagian: bigint; filtered: bigint }>>`
        SELECT count(*) AS all, count(rec."id") AS sudah,
               count(*) FILTER (WHERE rec."id" IS NOT NULL AND rec."checked" = rec."total") AS lengkap,
               count(*) FILTER (WHERE rec."id" IS NOT NULL AND rec."checked" < rec."total") AS sebagian,
               count(*) FILTER (WHERE true ${statusFilter}) AS filtered ${base}`;
      const c = cnt[0]!;
      const total = Number(c.filtered);
      const pageCount = Math.max(1, Math.ceil(total / pageSize));
      const page = Math.min(Math.max(1, Math.floor(query.page ?? 1)), pageCount);
      const rows = await tx.$queryRaw<Array<{ id: string; snap_name: string; snap_position_title: string; snap_unit_name: string; added_after_publish: boolean; rid: string | null; recorded_at: Date | null; total: bigint | null; checked: bigint | null }>>`
        SELECT e."id", e."snap_name", e."snap_position_title", e."snap_unit_name", e."added_after_publish", rec."id" AS rid, rec."recorded_at", rec."total", rec."checked"
        ${base} ${statusFilter}
        ORDER BY e."sort_key" COLLATE "C", e."id" LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`;
      result.list = {
        items: rows.map((r) => {
          const signed = !!r.rid;
          const status: AuxRowStatus = signed ? (kitMode ? (r.checked === r.total ? "LENGKAP" : "SEBAGIAN") : "SUDAH") : countable ? "BELUM" : "BELUM_DIBUKA";
          return { entryId: r.id, recordId: r.rid, name: r.snap_name, positionTitle: r.snap_position_title, unitName: r.snap_unit_name, status, received: signed && kitMode ? { checked: Number(r.checked), total: Number(r.total) } : null, recordedAt: r.recorded_at ? r.recorded_at.toISOString() : null, late: r.added_after_publish };
        }),
        total,
        page,
        pageSize,
        pageCount,
        counts: { ALL: Number(c.all), SUDAH: Number(c.sudah), BELUM: Number(c.all) - Number(c.sudah), LENGKAP: Number(c.lengkap), SEBAGIAN: Number(c.sebagian) },
      };
    } else {
      // Rekap Barang per ID stabil.
      const rows = await tx.$queryRaw<Array<{ item_id: string; applicable: bigint; checked: bigint; labels: string[]; first_pos: number }>>`
        SELECT k."item_id", count(*) AS applicable, count(*) FILTER (WHERE k."checked") AS checked,
               array_agg(DISTINCT k."label") AS labels, min(k."position") AS first_pos
        FROM "attendance_kit_item" k JOIN "attendance_record" r ON r."id" = k."record_id"
        WHERE r."form_id" = ${f.id}::uuid AND r."status" = 'ACTIVE'
        GROUP BY k."item_id"`;
      const byId = new Map(rows.map((r) => [r.item_id, r]));
      const cur = kitCur?.items ?? [];
      const ordered = [
        ...cur.map((i) => ({ itemId: i.id, label: i.label, inCurrent: true })),
        ...rows.filter((r) => !cur.some((i) => i.id === r.item_id)).sort((x, y) => x.first_pos - y.first_pos).map((r) => ({ itemId: r.item_id, label: r.labels[0] ?? "-", inCurrent: false })),
      ];
      const versions = await tx.$queryRaw<Array<{ version_no: number; receipts: bigint }>>`
        SELECT v."version_no", count(r."id") AS receipts FROM "kit_version" v
        LEFT JOIN "attendance_record" r ON r."kit_version_id" = v."id" AND r."status" = 'ACTIVE'
        WHERE v."form_id" = ${f.id}::uuid GROUP BY v."version_no" ORDER BY v."version_no" DESC`;
      result.items = {
        rows: ordered.map((o) => {
          const r = byId.get(o.itemId);
          const applicable = Number(r?.applicable ?? 0);
          const checked = Number(r?.checked ?? 0);
          return { itemId: o.itemId, label: o.label, otherLabels: (r?.labels ?? []).filter((l) => l !== o.label), applicable, checked, notConfirmed: applicable - checked, inCurrent: o.inCurrent };
        }),
        signed: H,
        unsigned: Math.max(0, R - H),
        versions: versions.map((v) => ({ versionNo: v.version_no, receipts: Number(v.receipts) })),
      };
    }
    return result;
  });
}

/** Nama peserta yang belum mengisi form pendukung (seluruh daftar; tanpa NIP/barang). */
export async function auxMissingNames(activityId: string, formType: AuxType): Promise<{ activityName: string; names: string[] }> {
  return snapshot(async (tx) => {
    const a = await tx.activity.findFirst({ where: { id: activityId, deletedAt: null, status: { not: "DRAF" } }, select: { name: true } });
    const f = await tx.attendanceForm.findFirst({ where: { activityId, formType, enabled: true }, select: { id: true } });
    const p = await tx.attendanceForm.findFirst({ where: { activityId, formType: "PESERTA" }, select: { id: true } });
    if (!a || !f || !p) throw new AppError("NOT_FOUND");
    const rows = await tx.$queryRaw<Array<{ snap_name: string }>>`
      SELECT e."snap_name" FROM "roster_entry" e
      WHERE e."form_id" = ${p.id}::uuid AND e."status" = 'ACTIVE' AND e."origin" <> 'LAINNYA'
        AND NOT EXISTS (SELECT 1 FROM "attendance_record" r WHERE r."form_id" = ${f.id}::uuid AND r."roster_entry_id" = e."id" AND r."status" = 'ACTIVE')
      ORDER BY e."sort_key" COLLATE "C", e."id"`;
    return { activityName: a.name, names: rows.map((r) => r.snap_name) };
  });
}
