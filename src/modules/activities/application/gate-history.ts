/**
 * Riwayat buka/tutup sesi (M6, docs/milestones/M6/05). APPEND-ONLY (`session_gate_event`, trigger DB).
 *
 * Desain (tidak mengarang observasi):
 * - Peristiwa MANUAL / REOPEN / RETURN_TO_SCHEDULE dicatat tepat pada transaksi mutasi admin yang sama
 *   (di bawah `lockActivity` → berurutan, tanpa duplikasi akibat konkurensi). Waktu = now() transaksi DB.
 * - AUTO hanya untuk perubahan JADWAL EFEKTIF yang dipicu sistem/perubahan jadwal (geser jam, pembatalan,
 *   toleransi daftar hadir). Transisi berbasis jam (buka/tutup sesuai jadwal) TIDAK dicatat sebagai peristiwa
 *   observasi: UI menurunkannya sebagai interval "Jadwal" deterministik dari jendela efektif — berlaku walau
 *   server mati/tidak ada request karena status selalu dihitung ulang dari jam DB (`evaluateGate`).
 * - Sebelum `session.gate_history_since` riwayat tidak diketahui (tanpa backfill).
 * - Hanya kegiatan DIPUBLIKASIKAN yang dicatat (draf selalu TIDAK_AKTIF). Tanpa PII/TTD.
 */
import { AppError } from "@/shared/errors";
import { db } from "@/shared/db";
import type { FormType } from "../domain/categories";
import { evaluateGate, type GateMode, type GateState } from "../domain/gate";
import { dateOnly } from "../domain/time";
import type { Actor, Tx } from "./common";

export type GateSource = "MANUAL" | "REOPEN" | "RETURN_TO_SCHEDULE" | "AUTO";
export type GateAction = "open" | "close" | "follow_schedule" | "tolerance" | "schedule_change" | "cancel";

type Policy = { mode: GateMode; openBeforeMin: number | null; closeAfterMin: number | null } | null;
type SessionLike = { id: string; status: "ACTIVE" | "CANCELLED"; startsAt: Date; endsAt: Date };
type FormLike = { id: string; formType: FormType; openBeforeMin: number; closeAfterMin: number };

export async function recordGateEvent(
  tx: Tx,
  args: {
    activity: { id: string; status: "DRAF" | "DIPUBLIKASIKAN" | "FINAL" };
    before: { session: SessionLike; form: FormLike; policy: Policy };
    after: { session: SessionLike; form: FormLike; policy: Policy };
    source: GateSource;
    action: GateAction;
    reason: string | null;
    actor: Actor;
    now: Date;
    /** Catat walau mode/status/jendela tidak berubah (mis. pembatalan sesi). */
    force?: boolean;
  },
): Promise<boolean> {
  if (args.activity.status !== "DIPUBLIKASIKAN") return false;
  const ev = (x: typeof args.before) =>
    evaluateGate({ activityStatus: args.activity.status, sessionStatus: x.session.status, startsAt: x.session.startsAt, endsAt: x.session.endsAt, formOpenBefore: x.form.openBeforeMin, formCloseAfter: x.form.closeAfterMin, policy: x.policy }, args.now);
  const prev = ev(args.before);
  const next = ev(args.after);
  const changed = prev.mode !== next.mode || prev.state !== next.state || prev.openAt.getTime() !== next.openAt.getTime() || prev.closeAt.getTime() !== next.closeAt.getTime();
  if (!changed && !args.force) return false;
  await tx.sessionGateEvent.create({
    data: {
      activityId: args.activity.id,
      sessionId: args.after.session.id,
      formId: args.after.form.id,
      formType: args.after.form.formType,
      occurredAt: args.now,
      source: args.source,
      action: args.action,
      prevMode: prev.mode,
      nextMode: next.mode,
      prevState: prev.state,
      nextState: next.state,
      openAt: next.openAt,
      closeAt: next.closeAt,
      reason: args.reason ? args.reason.slice(0, 500) : null,
      actorSessionId: args.actor.sessionId,
      requestId: args.actor.requestId ?? null,
    },
  });
  return true;
}

/** Pasangan (sesi:form) yang PERNAH berstatus terbuka menurut riwayat tercatat (untuk monitoring "pernah dibuka"). */
export async function everOpenedPairs(client: Pick<Tx, "$queryRaw">, formIds: string[]): Promise<Set<string>> {
  if (!formIds.length) return new Set();
  const rows = await client.$queryRaw<Array<{ session_id: string; form_id: string }>>`
    SELECT DISTINCT "session_id", "form_id" FROM "session_gate_event"
    WHERE "form_id" = ANY(${formIds}::uuid[]) AND ("next_state" = 'TERBUKA' OR "prev_state" = 'TERBUKA')`;
  return new Set(rows.map((r) => `${r.session_id}:${r.form_id}`));
}

export type GateHistoryEvent = {
  occurredAt: string;
  source: GateSource;
  action: GateAction;
  prevMode: GateMode;
  nextMode: GateMode;
  prevState: GateState;
  nextState: GateState;
  openAt: string;
  closeAt: string;
  reason: string | null;
};

export type GateHistory = {
  sessionId: string;
  title: string | null;
  date: string;
  start: string;
  end: string;
  /** Awal pencatatan riwayat untuk sesi ini. */
  since: string;
  /** true bila sesi sudah ada sebelum pencatatan dimulai (riwayat sebelumnya tidak tersedia). */
  priorUnknown: boolean;
  forms: Array<{
    formId: string;
    formType: FormType;
    /** Jendela jadwal efektif saat ini (dihitung, bukan observasi). */
    schedule: { openAt: string; closeAt: string };
    current: { state: GateState; mode: GateMode; manual: boolean; since: string | null; reason: string | null };
    events: GateHistoryEvent[];
  }>;
  now: string;
};

const MAX_EVENTS = 200;

/** Riwayat read-only satu sesi (semua daftar hadirnya). Tanpa PII. */
export async function gateHistory(activityId: string, sessionId: string): Promise<GateHistory> {
  const a = await db().activity.findFirst({ where: { id: activityId, deletedAt: null }, select: { status: true, createdAt: true, forms: { select: { id: true, formType: true, enabled: true, openBeforeMin: true, closeAfterMin: true } } } });
  if (!a) throw new AppError("NOT_FOUND", { message: "Kegiatan tidak ditemukan." });
  const s = await db().session.findFirst({ where: { id: sessionId, activityId }, include: { policies: true } });
  if (!s) throw new AppError("NOT_FOUND", { message: "Sesi tidak ditemukan pada kegiatan ini." });
  const [events, nowRow] = await Promise.all([
    db().sessionGateEvent.findMany({ where: { sessionId, activityId }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], take: MAX_EVENTS }),
    db().$queryRaw<Array<{ now: Date }>>`SELECT now() AS now`,
  ]);
  const now = nowRow[0]!.now;
  const order = ["PESERTA", "PENGAJAR", "UMUM", "NARASUMBER", "SEMINAR_KIT", "CHECKIN"];
  // Sesi yang dibuat setelah migrasi M6 memiliki since = waktu pembuatan → tidak ada periode tak diketahui.
  const priorUnknown = s.createdAt.getTime() < s.gateHistorySince.getTime() - 1_000;
  const relevantForms = a.forms.filter((f) => (f.formType === "NARASUMBER" ? f.enabled : true));
  return {
    sessionId: s.id,
    title: s.title,
    date: dateOnly(s.localDate)!,
    start: s.startTime,
    end: s.endTime,
    since: s.gateHistorySince.toISOString(),
    priorUnknown,
    now: now.toISOString(),
    forms: [...relevantForms]
      .sort((x, y) => order.indexOf(x.formType) - order.indexOf(y.formType))
      .map((f) => {
        const p = s.policies.find((x) => x.formId === f.id) ?? null;
        const g = evaluateGate({ activityStatus: a.status, sessionStatus: s.status, startsAt: s.startsAt, endsAt: s.endsAt, formOpenBefore: f.openBeforeMin, formCloseAfter: f.closeAfterMin, policy: p }, now);
        return {
          formId: f.id,
          formType: f.formType,
          schedule: { openAt: g.openAt.toISOString(), closeAt: g.closeAt.toISOString() },
          current: { state: g.state, mode: g.mode, manual: g.manual, since: p && p.mode !== "IKUTI_JADWAL" ? p.changedAt.toISOString() : null, reason: p && p.mode !== "IKUTI_JADWAL" ? p.reason : null },
          events: events
            .filter((e) => e.formId === f.id)
            .map((e) => ({
              occurredAt: e.occurredAt.toISOString(),
              source: e.source,
              action: e.action as GateAction,
              prevMode: e.prevMode,
              nextMode: e.nextMode,
              prevState: e.prevState,
              nextState: e.nextState,
              openAt: e.openAt.toISOString(),
              closeAt: e.closeAt.toISOString(),
              reason: e.reason,
            })),
        };
      }),
  };
}
