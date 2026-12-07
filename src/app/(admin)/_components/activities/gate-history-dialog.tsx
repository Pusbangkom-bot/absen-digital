"use client";

import { CalendarClock, History, Info } from "lucide-react";
import * as React from "react";
import { FORM_LABEL, GATE_LABEL, MODE_LABEL, type GateHistory, type GateHistoryEvent } from "@/modules/activities/client";
import { Modal } from "@/shared/ui/dialog";
import { useAdminApi } from "../admin-context";
import { hariTanggal, jam, Notice } from "./shared";

const WIB_FMT = new Intl.DateTimeFormat("id-ID", { timeZone: "Asia/Jakarta", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
/** "07 Des 07.55 WIB" */
function wib(iso: string): string {
  const parts = WIB_FMT.formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("day")} ${get("month").replace(".", "")} ${get("hour")}.${get("minute")} WIB`;
}

const ACTION_LABEL: Record<GateHistoryEvent["action"], string> = {
  open: "Dibuka manual",
  close: "Ditutup manual",
  follow_schedule: "Ikuti jadwal",
  tolerance: "Toleransi diubah",
  schedule_change: "Jadwal diubah",
  cancel: "Sesi dibatalkan",
};
const SOURCE_LABEL: Record<GateHistoryEvent["source"], string> = {
  MANUAL: "Tindakan admin",
  REOPEN: "Dibuka kembali (sesi lampau)",
  RETURN_TO_SCHEDULE: "Kembali ke jadwal",
  AUTO: "Perubahan jadwal",
};

function eventTitle(e: GateHistoryEvent): string {
  if (e.source === "REOPEN") return "Dibuka kembali";
  return ACTION_LABEL[e.action];
}

/**
 * Riwayat buka/tutup satu sesi (read-only). Membedakan: jadwal efektif (dihitung), peristiwa tercatat (manual /
 * perubahan jadwal), dan override yang berlaku. Tidak ada tombol koreksi/arsip.
 */
export function GateHistoryDialog({ activityId, sessionId, onOpenChange }: { activityId: string; sessionId: string; onOpenChange: (o: boolean) => void }) {
  const api = useAdminApi();
  const [data, setData] = React.useState<GateHistory | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const [tick, setTick] = React.useState(0);

  React.useEffect(() => {
    let alive = true;
    void api<GateHistory>(`/api/admin/activities/${activityId}/sessions?riwayat=${sessionId}`).then((r) => {
      if (!alive) return;
      if (r.ok) setData(r.data);
      else setErr(r.message);
    });
    return () => {
      alive = false;
    };
  }, [api, activityId, sessionId, tick]);

  return (
    <Modal open onOpenChange={onOpenChange} title="Riwayat buka/tutup sesi" description={data ? `${data.title ?? "Sesi absensi"} · ${hariTanggal(data.date)} · ${jam(data.start)}–${jam(data.end)} WIB` : undefined} size="lg" testId="gate-history">
      {err ? (
        <Notice tone="danger">
          {err}{" "}
          <button type="button" className="font-medium underline underline-offset-2" onClick={() => { setErr(null); setTick((x) => x + 1); }}>
            Coba lagi
          </button>
        </Notice>
      ) : null}
      {!data && !err ? <p className="py-6 text-center text-[13px] text-fg-muted" aria-busy="true">Memuat riwayat…</p> : null}
      {data ? (
        <div className="flex flex-col gap-5">
          <p className="flex items-start gap-2 text-[12.5px] text-fg-muted">
            <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            Status selalu dihitung dari jam server (WIB). Buka/tutup sesuai jadwal tidak dicatat sebagai peristiwa; yang dicatat adalah tindakan admin dan perubahan jadwal.
          </p>
          {data.forms.map((f) => (
            <section key={f.formId} className="flex flex-col gap-2.5" aria-label={`Riwayat ${FORM_LABEL[f.formType]}`}>
              <h3 className="text-[13.5px] font-semibold text-fg">
                {f.formType === "UMUM" ? (data.forms.some((x) => x.formType === "NARASUMBER") ? "Peserta" : "Daftar Hadir") : FORM_LABEL[f.formType]}
              </h3>
              <dl className="grid gap-2 rounded-[12px] border border-glass-line bg-surface/55 p-3 text-[12.5px] sm:grid-cols-2">
                <div className="flex flex-col gap-0.5">
                  <dt className="text-fg-muted">Status efektif saat ini</dt>
                  <dd className="font-medium text-fg">
                    {GATE_LABEL[f.current.state]}
                    {f.current.manual ? ` · ${MODE_LABEL[f.current.mode]}` : ""}
                    {f.current.manual && f.current.since ? <span className="font-normal text-fg-muted"> · sejak {wib(f.current.since)}</span> : null}
                  </dd>
                  {f.current.manual && f.current.mode === "PAKSA_BUKA" && new Date(data.now) < new Date(f.schedule.openAt) ? <dd className="text-[11.5px] text-fg-muted">Jadwal belum dimulai — terbuka karena dibuka manual.</dd> : null}
                </div>
                <div className="flex flex-col gap-0.5">
                  <dt className="inline-flex items-center gap-1 text-fg-muted">
                    <CalendarClock className="size-3.5" aria-hidden="true" /> Jadwal efektif
                  </dt>
                  <dd className="tabular font-medium text-fg">
                    {wib(f.schedule.openAt)} – {wib(f.schedule.closeAt)}
                  </dd>
                </div>
              </dl>
              {f.events.length ? (
                <ol className="flex flex-col divide-y divide-glass-line rounded-[12px] border border-glass-line" data-testid={`gate-events-${f.formType}`}>
                  {f.events.map((e, i) => (
                    <li key={`${e.occurredAt}-${i}`} className="flex flex-col gap-0.5 px-3 py-2.5 text-[12.5px]">
                      <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                        <span className="font-medium text-fg">
                          {eventTitle(e)} · <span className="tabular">{wib(e.occurredAt)}</span>
                        </span>
                        <span className="text-[11.5px] text-fg-muted">{SOURCE_LABEL[e.source]}</span>
                      </span>
                      <span className="text-fg-muted">
                        {GATE_LABEL[e.prevState]} → {GATE_LABEL[e.nextState]}
                        {e.prevMode !== e.nextMode ? ` · ${MODE_LABEL[e.prevMode]} → ${MODE_LABEL[e.nextMode]}` : ""}
                      </span>
                      {e.reason ? <span className="text-fg [overflow-wrap:anywhere]">Alasan: {e.reason}</span> : null}
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="flex items-center gap-2 rounded-[12px] border border-dashed border-glass-line px-3 py-2.5 text-[12.5px] text-fg-muted">
                  <History className="size-3.5" aria-hidden="true" /> Belum ada tindakan buka/tutup manual atau perubahan jadwal yang tercatat.
                </p>
              )}
            </section>
          ))}
          {data.priorUnknown ? (
            <p className="text-[12px] text-fg-muted" data-testid="gate-history-prior">
              Riwayat sebelum pencatatan belum tersedia (pencatatan dimulai {wib(data.since)}).
            </p>
          ) : null}
        </div>
      ) : null}
    </Modal>
  );
}
