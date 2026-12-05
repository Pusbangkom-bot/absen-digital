/**
 * Compact Attendance Progress (M6 §10, docs/milestones/M6/06). READ-ONLY.
 * n/N per entri roster dalam SATU pernyataan SQL (konsisten, tanpa N+1), dibatasi ID halaman.
 * - Peserta pelatihan: N = sesi aktif (tidak dibatalkan, termasuk masa depan); n = sesi aktif dengan catatan AKTIF.
 * - Pengajar: N = penugasan aktif pada sesi aktif; n = sesi tersebut dengan catatan AKTIF.
 * - Nonpelatihan HARIAN: N = sesi harian aktif (hari); n = hari dengan catatan AKTIF.
 * - Nonpelatihan SEKALI: status Sudah/Belum mengisi (bila pernah/sedang dibuka) / Belum dibuka / — (tanpa sesi aktif).
 * - Lainnya: bukan roster semua sesi → hanya jumlah sesi yang benar-benar diisi.
 * Sisa (N − n) TIDAK berarti tidak hadir (sesi mendatang ikut dihitung). Monitoring M5 tetap memakai sesi layak hitung.
 */
import { db } from "@/shared/db";
import type { MainFormType } from "../domain/categories";
import { evaluateGate } from "../domain/gate";
import { everOpenedPairs } from "./gate-history";

export type AttendanceProgress =
  | { kind: "COUNT"; n: number; N: number; unit: "sesi" | "sesi mengajar" | "hari" }
  | { kind: "STATUS"; status: "SUDAH" | "BELUM" | "BELUM_DIBUKA" | "NA" }
  | { kind: "OTHER"; n: number; unit: "sesi" | "hari" };

type Ctx = {
  activityId: string;
  activityStatus: "DRAF" | "DIPUBLIKASIKAN" | "FINAL";
  kind: "PELATIHAN" | "NONPELATIHAN";
  mode: "SEKALI" | "HARIAN" | null;
  form: { id: string; formType: MainFormType; openBeforeMin: number; closeAfterMin: number };
};

export async function progressFor(ctx: Ctx, entries: Array<{ id: string; origin: "MASTER" | "MANUAL" | "LAINNYA" }>): Promise<Map<string, AttendanceProgress>> {
  const out = new Map<string, AttendanceProgress>();
  if (!entries.length) return out;
  const ids = entries.map((e) => e.id);
  const teacher = ctx.form.formType === "PENGAJAR";
  const rows = await db().$queryRaw<Array<{ id: string; n: bigint; total: bigint }>>`
    SELECT e."id",
      (SELECT count(DISTINCT r."session_id") FROM "attendance_record" r
         JOIN "session" s ON s."id" = r."session_id" AND s."status" = 'ACTIVE' AND s."aux_form_id" IS NULL
        WHERE r."roster_entry_id" = e."id" AND r."form_id" = ${ctx.form.id}::uuid AND r."status" = 'ACTIVE'
          AND (${teacher} = false OR EXISTS (SELECT 1 FROM "session_teacher" st WHERE st."session_id" = r."session_id" AND st."roster_entry_id" = e."id" AND st."status" = 'ACTIVE'))) AS n,
      CASE WHEN ${teacher} THEN
        (SELECT count(*) FROM "session_teacher" st JOIN "session" s ON s."id" = st."session_id" AND s."status" = 'ACTIVE' AND s."aux_form_id" IS NULL
          WHERE st."roster_entry_id" = e."id" AND st."status" = 'ACTIVE')
      ELSE
        (SELECT count(*) FROM "session" s WHERE s."activity_id" = ${ctx.activityId}::uuid AND s."status" = 'ACTIVE' AND s."aux_form_id" IS NULL)
      END AS total
    FROM "roster_entry" e
    WHERE e."id" = ANY(${ids}::uuid[]) AND e."activity_id" = ${ctx.activityId}::uuid`;
  const byId = new Map(rows.map((r) => [r.id, { n: Number(r.n), total: Number(r.total) }]));
  const unit = ctx.kind === "NONPELATIHAN" ? "hari" : teacher ? "sesi mengajar" : "sesi";
  let sekaliStatus: "BELUM" | "BELUM_DIBUKA" | "NA" | null = null;
  if (ctx.kind === "NONPELATIHAN" && ctx.mode !== "HARIAN") sekaliStatus = await sekaliGate(ctx);
  for (const e of entries) {
    const c = byId.get(e.id) ?? { n: 0, total: 0 };
    if (e.origin === "LAINNYA") out.set(e.id, { kind: "OTHER", n: c.n, unit: ctx.kind === "NONPELATIHAN" && ctx.mode === "HARIAN" ? "hari" : "sesi" });
    else if (sekaliStatus !== null) out.set(e.id, { kind: "STATUS", status: c.n > 0 ? "SUDAH" : sekaliStatus });
    else out.set(e.id, { kind: "COUNT", n: c.n, N: c.total, unit });
  }
  return out;
}

/** Status sesi tunggal mode SEKALI: pernah/sedang dibuka → BELUM; belum → BELUM_DIBUKA; tanpa sesi aktif → NA. */
async function sekaliGate(ctx: Ctx): Promise<"BELUM" | "BELUM_DIBUKA" | "NA"> {
  if (ctx.activityStatus === "DRAF") return "NA";
  const [s, nowRow] = await Promise.all([
    db().session.findFirst({ where: { activityId: ctx.activityId, status: "ACTIVE", auxFormId: null }, orderBy: { startsAt: "asc" }, include: { policies: { where: { formId: ctx.form.id } } } }),
    db().$queryRaw<Array<{ now: Date }>>`SELECT now() AS now`,
  ]);
  if (!s) return "NA";
  const now = nowRow[0]!.now;
  const p = s.policies[0] ?? null;
  const g = evaluateGate({ activityStatus: ctx.activityStatus, sessionStatus: s.status, startsAt: s.startsAt, endsAt: s.endsAt, formOpenBefore: ctx.form.openBeforeMin, formCloseAfter: ctx.form.closeAfterMin, policy: p }, now);
  if (g.state === "TERBUKA") return "BELUM";
  const opened = (await everOpenedPairs(db(), [ctx.form.id])).has(`${s.id}:${ctx.form.id}`);
  if (opened) return "BELUM";
  if (g.state === "DITUTUP" && now.getTime() >= g.openAt.getTime()) return "BELUM";
  // Final: kontrak skema saja; tanpa catatan → belum mengisi bila jadwal sudah lewat.
  if (g.state === "FINAL" && now.getTime() >= g.openAt.getTime()) return "BELUM";
  return "BELUM_DIBUKA";
}

export type AuxRowStatus = {
  kit?: "LENGKAP" | "SEBAGIAN" | "BELUM" | "BELUM_DIBUKA" | "TIDAK_SIAP";
  checkin?: "SUDAH" | "BELUM" | "BELUM_DIBUKA" | "TIDAK_SIAP";
};

/**
 * M6.1: status ringkas per peserta untuk form pendukung yang AKTIF. Kit lengkap/sebagian relatif terhadap versi yang
 * ditandatangani (bukan konfigurasi terkini). "Belum dibuka" bila jendela belum pernah/sedang dibuka.
 */
export async function auxStatusFor(activityId: string, entryIds: string[]): Promise<Map<string, AuxRowStatus>> {
  const out = new Map<string, AuxRowStatus>();
  if (!entryIds.length) return out;
  const forms = await db().attendanceForm.findMany({
    where: { activityId, formType: { in: ["SEMINAR_KIT", "CHECKIN"] }, enabled: true },
    select: { id: true, formType: true, openBeforeMin: true, closeAfterMin: true, location: true, activity: { select: { status: true } }, auxWindows: { select: { id: true, status: true, startsAt: true, endsAt: true, policies: true } } },
  });
  if (!forms.length) return out;
  const nowRow = await db().$queryRaw<Array<{ now: Date }>>`SELECT now() AS now`;
  const now = nowRow[0]!.now;
  const opened = await everOpenedPairs(db(), forms.map((f) => f.id));
  for (const f of forms) {
    const w = f.auxWindows[0];
    let gateState: "OPENED" | "NOT_OPEN" | "NOT_READY" = "NOT_READY";
    if (w) {
      const p = w.policies.find((x) => x.formId === f.id) ?? null;
      const g = evaluateGate({ activityStatus: f.activity.status, sessionStatus: w.status, startsAt: w.startsAt, endsAt: w.endsAt, formOpenBefore: f.openBeforeMin, formCloseAfter: f.closeAfterMin, policy: p }, now);
      const started = g.state === "TERBUKA" || opened.has(`${w.id}:${f.id}`) || (g.state === "DITUTUP" && now >= g.openAt) || (g.state === "FINAL" && now >= g.openAt);
      gateState = started ? "OPENED" : "NOT_OPEN";
    }
    const recs =
      f.formType === "SEMINAR_KIT"
        ? await db().$queryRaw<Array<{ roster_entry_id: string; total: bigint; checked: bigint }>>`
            SELECT r."roster_entry_id", count(k.*) AS total, count(k.*) FILTER (WHERE k."checked") AS checked
            FROM "attendance_record" r JOIN "attendance_kit_item" k ON k."record_id" = r."id"
            WHERE r."form_id" = ${f.id}::uuid AND r."status" = 'ACTIVE' AND r."roster_entry_id" = ANY(${entryIds}::uuid[])
            GROUP BY r."roster_entry_id"`
        : (await db().attendanceRecord.findMany({ where: { formId: f.id, status: "ACTIVE", rosterEntryId: { in: entryIds } }, select: { rosterEntryId: true } })).map((r) => ({ roster_entry_id: r.rosterEntryId, total: 1n, checked: 1n }));
    const byEntry = new Map(recs.map((r) => [r.roster_entry_id, r]));
    for (const id of entryIds) {
      const st = out.get(id) ?? {};
      const r = byEntry.get(id);
      const unsigned = gateState === "NOT_READY" ? "TIDAK_SIAP" : gateState === "OPENED" ? "BELUM" : "BELUM_DIBUKA";
      if (f.formType === "SEMINAR_KIT") st.kit = r ? (r.checked === r.total ? "LENGKAP" : "SEBAGIAN") : unsigned;
      else st.checkin = r ? "SUDAH" : unsigned;
      out.set(id, st);
    }
  }
  return out;
}
