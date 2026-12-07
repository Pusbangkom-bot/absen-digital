"use client";

import { CalendarPlus, CalendarX2, Download, FileSpreadsheet, History, Lock, LockOpen, Pencil, RotateCcw } from "lucide-react";
import * as React from "react";
import { datesInRange, FORM_LABEL, TOLERANCE_MAX_MINUTES, type FormType } from "@/modules/activities/client";
import { Badge } from "@/shared/ui/badge";
import { Button, buttonVariants } from "@/shared/ui/button";
import { cn } from "@/shared/ui/cn";
import { ConfirmDialog, Modal } from "@/shared/ui/dialog";
import { EmptyState } from "@/shared/ui/empty-state";
import { Input, Label } from "@/shared/ui/field";
import { useAdminApi } from "../admin-context";
import { GateHistoryDialog } from "./gate-history-dialog";
import { ScheduleImportDialog, SessionDialog, type SessionView } from "./schedule-dialogs";
import { GateBadge, hariTanggal, jam, jamDariIso, Notice, nf, ReasonField } from "./shared";

export type ScheduleData = {
  sessions: SessionView[];
  analysis: { identical: string[][]; warnings: Array<{ type: "SAME_TITLE_SAME_DAY"; date: string; title: string; sessionIds: string[] } | { type: "OVERLAP"; sessionIds: [string, string]; byTolerance: boolean }> };
  now: string;
  openNow: Record<string, number>;
  forms: Array<{ id: string; type: FormType; openBeforeMin: number; closeAfterMin: number }>;
};

export function useSchedule(activityId: string, refreshKey?: number) {
  const api = useAdminApi();
  const [data, setData] = React.useState<ScheduleData | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [tick, setTick] = React.useState(0);
  React.useEffect(() => {
    let alive = true;
    void api<ScheduleData>(`/api/admin/activities/${activityId}/sessions`).then((r) => {
      if (!alive) return;
      if (r.ok) {
        setData(r.data);
        setError(null);
      } else setError(r.message);
    });
    return () => {
      alive = false;
    };
  }, [api, activityId, tick, refreshKey]);
  return { data, error, reload: () => setTick((x) => x + 1) };
}

function groupByDate(sessions: SessionView[]) {
  const m = new Map<string, SessionView[]>();
  for (const s of sessions) m.set(s.localDate, [...(m.get(s.localDate) ?? []), s]);
  return [...m.entries()];
}

/** Jadwal mata pelatihan (pelatihan): tambah/ubah/impor/batal, penugasan pengajar, peringatan OD-03. */
export function TrainingSchedule({ activityId, published, range, onChanged, refreshKey }: { activityId: string; published: boolean; range: { start: string | null; end: string | null }; onChanged?: () => void; refreshKey?: number }) {
  const api = useAdminApi();
  const { data, error, reload } = useSchedule(activityId, refreshKey);
  const [editing, setEditing] = React.useState<SessionView | "new" | null>(null);
  const [importing, setImporting] = React.useState(false);
  const [cancelling, setCancelling] = React.useState<SessionView | null>(null);
  const [cancelReason, setCancelReason] = React.useState("");
  const [cancelError, setCancelError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [toast, setToast] = React.useState<string | null>(null);
  const ids = React.useId();

  function done(msg: string) {
    setToast(msg);
    reload();
    onChanged?.();
  }

  async function doCancel() {
    if (!cancelling) return;
    setBusy(true);
    setCancelError(null);
    const r = await api<{ mode: string }>(`/api/admin/activities/${activityId}/sessions`, { method: "POST", body: { action: "cancel", sessionId: cancelling.id, version: cancelling.version, reason: cancelReason || null } });
    setBusy(false);
    if (!r.ok) return setCancelError(r.message);
    setCancelling(null);
    setCancelReason("");
    done(r.data.mode === "DELETED" ? "Sesi dihapus dari draf." : "Sesi dibatalkan. Catatan dan ID sesi tetap tersimpan.");
  }

  const active = data?.sessions.filter((s) => s.status === "ACTIVE") ?? [];
  const noTeacher = active.filter((s) => s.teachers.length === 0);
  const titleOf = (id: string) => data?.sessions.find((s) => s.id === id);
  return (
    <section className="glass relative overflow-hidden rounded-[var(--radius-card)]" aria-labelledby={`${ids}-t`} data-testid="training-schedule">
      <div className="flex flex-col gap-3 border-b border-glass-line p-4 sm:flex-row sm:items-start sm:justify-between sm:p-5">
        <div>
          <h2 id={`${ids}-t`} className="text-[15px] font-semibold text-fg">
            Jadwal Mata Pelatihan
          </h2>
          <p className="text-[12.5px] text-fg-muted">
            {nf.format(active.length)} sesi aktif · satu QR Peserta dan satu QR Pengajar untuk seluruh sesi
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <a href="/api/admin/activities/schedule-template" download className={buttonVariants({ variant: "secondary", size: "sm" })}>
            <Download aria-hidden="true" /> Unduh Template
          </a>
          <Button type="button" variant="secondary" size="sm" onClick={() => setImporting(true)} data-testid="schedule-import-open">
            <FileSpreadsheet aria-hidden="true" /> Impor Excel
          </Button>
          <Button type="button" size="sm" onClick={() => setEditing("new")} disabled={!range.start} data-testid="session-add">
            <CalendarPlus aria-hidden="true" /> Tambah Sesi
          </Button>
        </div>
      </div>
      {!range.start ? <div className="p-4"><Notice tone="warning">Isi tanggal kegiatan pada langkah Informasi sebelum menyusun jadwal.</Notice></div> : null}
      {toast ? (
        <div role="status" className="border-b border-glass-line bg-success/10 px-5 py-2.5 text-[13px] text-fg" data-testid="schedule-toast">
          {toast}
        </div>
      ) : null}
      {error ? <div className="p-4"><Notice tone="danger">{error}</Notice></div> : null}
      {data && (data.analysis.warnings.length > 0 || noTeacher.length > 0) ? (
        <div className="flex flex-col gap-2 border-b border-glass-line p-4 sm:px-5" data-testid="schedule-warnings">
          {data.analysis.warnings.map((w, i) =>
            w.type === "SAME_TITLE_SAME_DAY" ? (
              <Notice key={i} tone="warning" title="Mata pelatihan sama pada tanggal yang sama">
                “{w.title}” terjadwal {w.sessionIds.length}× pada {hariTanggal(w.date)}. Setiap slot diperlakukan sebagai sesi berbeda.
              </Notice>
            ) : (
              <Notice key={i} tone="warning" title={w.byTolerance ? "Jendela absensi bertumpang tindih (toleransi)" : "Waktu sesi bertumpang tindih"}>
                {w.sessionIds.map((id) => { const s = titleOf(id); return s ? `${s.title ?? "Sesi"} ${jam(s.startTime)}–${jam(s.endTime)}` : ""; }).join(" dan ")} — tidak digabungkan.
              </Notice>
            ),
          )}
          {noTeacher.length ? <Notice tone="warning" title={`${noTeacher.length} sesi belum memiliki pengajar`}>Publikasi tetap diperbolehkan dengan peringatan.</Notice> : null}
        </div>
      ) : null}
      {data && data.sessions.length === 0 ? <EmptyState icon={CalendarPlus} title="Belum ada sesi" description="Tambahkan sesi secara manual atau impor dari template Excel." /> : null}
      {data && data.sessions.length > 0 ? (
        <div className="flex flex-col">
          {groupByDate(data.sessions).map(([date, list]) => (
            <div key={date} className="border-b border-glass-line last:border-0">
              <h3 className="bg-surface-muted/50 px-4 py-2 text-[12.5px] font-semibold text-fg sm:px-5">{hariTanggal(date)}</h3>
              <ul className="divide-y divide-glass-line">
                {list.map((s) => (
                  <li key={s.id} className={cn("flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-4 sm:px-5", s.status === "CANCELLED" && "opacity-60")} data-testid="session-row">
                    <span className="tabular w-28 shrink-0 text-[13px] font-medium text-fg">
                      {jam(s.startTime)}–{jam(s.endTime)}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium text-fg">{s.title}</span>
                      <span className="mt-1 flex flex-wrap gap-1">
                        {s.status === "CANCELLED" ? <Badge tone="danger">Dibatalkan — {s.cancelReason}</Badge> : null}
                        {s.teachers.length ? s.teachers.map((t) => <Badge key={t.assignmentId} tone="gold">{t.name}</Badge>) : s.status === "ACTIVE" ? <Badge tone="neutral">Belum ada pengajar</Badge> : null}
                      </span>
                    </span>
                    {s.status === "ACTIVE" ? (
                      <span className="flex gap-1.5">
                        <Button type="button" variant="secondary" size="sm" onClick={() => setEditing(s)} aria-label={`Ubah sesi ${s.title} ${jam(s.startTime)}`}>
                          <Pencil aria-hidden="true" /> Edit
                        </Button>
                        <Button type="button" variant="ghost" size="sm" onClick={() => { setCancelling(s); setCancelError(null); }} aria-label={`${published ? "Batalkan" : "Hapus"} sesi ${s.title} ${jam(s.startTime)}`}>
                          <CalendarX2 aria-hidden="true" /> {published ? "Batalkan" : "Hapus"}
                        </Button>
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      ) : null}
      {editing ? <SessionDialog activityId={activityId} training published={published} range={range} session={editing === "new" ? null : editing} onOpenChange={(o) => !o && setEditing(null)} onSaved={done} /> : null}
      {importing ? <ScheduleImportDialog activityId={activityId} published={published} onOpenChange={setImporting} onDone={done} /> : null}
      {cancelling ? (
        <ConfirmDialog
          open
          onOpenChange={(o) => !o && setCancelling(null)}
          title={published ? "Batalkan sesi?" : "Hapus sesi dari draf?"}
          description={published ? "Sesi tidak dihapus: statusnya menjadi dibatalkan, ID dan riwayat tetap tersimpan, dan sesi tidak menerima absensi." : "Sesi pada draf dihapus permanen."}
          confirmLabel={published ? "Batalkan sesi" : "Hapus sesi"}
          onConfirm={doCancel}
          busy={busy}
          error={cancelError}
        >
          {published ? <div className="mt-4"><ReasonField id={`${ids}-cr`} value={cancelReason} onChange={setCancelReason} /></div> : null}
        </ConfirmDialog>
      ) : null}
    </section>
  );
}

/**
 * Jadwal nonpelatihan (default rancangan M3, TD-M3-01): satu kali untuk seluruh kegiatan atau satu kali setiap hari; satu QR.
 * Pada draf jadwal dibentuk ulang dari pilihan; setelah publikasi jam diubah per sesi (alasan wajib).
 */
export function NonTrainingSchedule({
  activityId,
  getVersion,
  published,
  range,
  mode: initialMode,
  onSaved,
  refreshKey,
}: {
  activityId: string;
  getVersion: () => number;
  published: boolean;
  range: { start: string | null; end: string | null };
  mode: "SEKALI" | "HARIAN" | null;
  onSaved: (version: number, msg: string) => void;
  refreshKey?: number;
}) {
  const api = useAdminApi();
  const { data, reload } = useSchedule(activityId, refreshKey);
  const days = range.start && range.end ? datesInRange(range.start, range.end) : [];
  const multiDay = days.length > 1;
  const [mode, setMode] = React.useState<"SEKALI" | "HARIAN">(initialMode ?? "SEKALI");
  const existing = data?.sessions.filter((s) => s.status === "ACTIVE") ?? [];
  const [start, setStart] = React.useState<string | null>(null);
  const [end, setEnd] = React.useState<string | null>(null);
  const [perDay, setPerDay] = React.useState<Record<string, { start: string; end: string }>>({});
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [editing, setEditing] = React.useState<SessionView | null>(null);
  const ids = React.useId();
  const effStart = start ?? existing[0]?.startTime ?? "08:00";
  const effEnd = end ?? (mode === "SEKALI" ? existing[0]?.endTime : existing[0]?.endTime) ?? "12:00";
  const effMode = multiDay ? mode : "SEKALI";
  const dayTime = (d: string) => perDay[d] ?? { start: existing.find((s) => s.localDate === d)?.startTime ?? effStart, end: existing.find((s) => s.localDate === d)?.endTime ?? effEnd };

  async function save() {
    setBusy(true);
    setError(null);
    const r = await api<{ version: number; sessions: number }>(`/api/admin/activities/${activityId}`, {
      method: "POST",
      body: { action: "nontraining-schedule", version: getVersion(), mode: effMode, start: effStart, end: effEnd, ...(effMode === "HARIAN" ? { perDay: Object.fromEntries(days.map((d) => [d, dayTime(d)])) } : {}) },
    });
    setBusy(false);
    if (!r.ok) return setError(r.message);
    reload();
    onSaved(r.data.version, `Jadwal daftar hadir disimpan: ${r.data.sessions} sesi.`);
  }

  if (published) {
    return (
      <section className="glass rounded-[var(--radius-card)]" aria-labelledby={`${ids}-pt`} data-testid="nontraining-schedule">
        <div className="border-b border-glass-line p-4 sm:p-5">
          <h2 id={`${ids}-pt`} className="text-[15px] font-semibold text-fg">
            Sesi Absensi
          </h2>
          <p className="text-[12.5px] text-fg-muted">Frekuensi: {initialMode === "HARIAN" ? "satu kali setiap hari" : "satu kali untuk seluruh kegiatan"} · satu QR tetap per daftar hadir aktif. Ubah jam per sesi dengan alasan.</p>
        </div>
        <ul className="divide-y divide-glass-line">
          {(data?.sessions ?? []).map((s) => (
            <li key={s.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:px-5" data-testid="session-row">
              <span className="flex-1 text-[13px] text-fg">
                {s.endLocalDate !== s.localDate ? `${hariTanggal(s.localDate)} ${jam(s.startTime)} – ${hariTanggal(s.endLocalDate)} ${jam(s.endTime)} WIB` : `${hariTanggal(s.localDate)} · ${jam(s.startTime)}–${jam(s.endTime)} WIB`}
              </span>
              {s.status === "ACTIVE" ? (
                <Button type="button" variant="secondary" size="sm" onClick={() => setEditing(s)}>
                  <Pencil aria-hidden="true" /> Ubah jam
                </Button>
              ) : (
                <Badge tone="danger">Dibatalkan</Badge>
              )}
            </li>
          ))}
        </ul>
        {editing ? <SessionDialog activityId={activityId} training={false} published range={range} session={editing} onOpenChange={(o) => !o && setEditing(null)} onSaved={() => reload()} /> : null}
      </section>
    );
  }

  return (
    <section className="glass flex flex-col gap-4 rounded-[var(--radius-card)] p-4 sm:p-5" aria-labelledby={`${ids}-t`} data-testid="nontraining-schedule">
      <div>
        <h2 id={`${ids}-t`} className="text-[15px] font-semibold text-fg">
          Jadwal & Frekuensi Daftar Hadir
        </h2>
        <p className="text-[12.5px] text-fg-muted">Satu QR tetap per daftar hadir aktif untuk seluruh pelaksanaan. Tanpa mata pelatihan dan pengajar.</p>
      </div>
      {!range.start ? <Notice tone="warning">Isi tanggal kegiatan pada langkah Informasi terlebih dahulu.</Notice> : null}
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-[13px] font-medium text-fg">Frekuensi daftar hadir</legend>
        {(["SEKALI", "HARIAN"] as const).map((m) => (
          <label key={m} className={cn("flex cursor-pointer items-start gap-2.5 rounded-[12px] border px-3 py-2.5 text-[13px]", effMode === m ? "border-accent bg-accent-soft/40" : "border-glass-line", !multiDay && m === "HARIAN" && "cursor-not-allowed opacity-60")}>
            <input type="radio" name={`${ids}-mode`} checked={effMode === m} disabled={!multiDay && m === "HARIAN"} onChange={() => setMode(m)} className="mt-0.5 size-4 accent-[var(--accent)]" data-testid={`mode-${m}`} />
            <span>
              <span className="font-medium text-fg">{m === "SEKALI" ? "Satu kali untuk seluruh kegiatan" : "Satu kali setiap hari pelaksanaan"}</span>
              <span className="block text-fg-muted">{m === "SEKALI" ? (multiDay ? "Satu sesi kontinu dari waktu mulai hari pertama hingga waktu selesai hari terakhir." : "Kegiatan satu hari otomatis memakai mode ini.") : `${days.length} sesi (satu per hari), jam dapat disesuaikan per hari.`}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${ids}-s`}>{effMode === "SEKALI" && multiDay ? `Mulai (${range.start ? hariTanggal(range.start) : "-"}) WIB` : "Jam mulai default (WIB)"}</Label>
          <Input id={`${ids}-s`} type="time" value={effStart} onChange={(e) => setStart(e.target.value)} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${ids}-e`}>{effMode === "SEKALI" && multiDay ? `Selesai (${range.end ? hariTanggal(range.end) : "-"}) WIB` : "Jam selesai default (WIB)"}</Label>
          <Input id={`${ids}-e`} type="time" value={effEnd} onChange={(e) => setEnd(e.target.value)} />
        </div>
      </div>
      {effMode === "SEKALI" && multiDay ? <Notice tone="warning">Mode satu kali pada kegiatan beberapa hari membuka satu jendela absensi kontinu. Gunakan mode harian bila memerlukan jeda antarhari.</Notice> : null}
      {effMode === "HARIAN" ? (
        <div className="relative overflow-x-auto rounded-[12px] border border-glass-line">
          <table className="w-full min-w-[420px] text-left text-[13px]">
            <caption className="sr-only">Jam per hari</caption>
            <thead className="bg-surface-muted/70 text-[11.5px] uppercase tracking-[0.06em] text-fg-muted">
              <tr>
                <th scope="col" className="px-3 py-2">Hari & Tanggal</th>
                <th scope="col" className="px-3 py-2">Mulai</th>
                <th scope="col" className="px-3 py-2">Selesai</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-glass-line">
              {days.map((d) => (
                <tr key={d}>
                  <th scope="row" className="px-3 py-2 font-medium text-fg">{hariTanggal(d)}</th>
                  <td className="px-3 py-1.5">
                    <Input type="time" aria-label={`Mulai ${hariTanggal(d)}`} className="h-9" value={dayTime(d).start} onChange={(e) => setPerDay((p) => ({ ...p, [d]: { ...dayTime(d), start: e.target.value } }))} />
                  </td>
                  <td className="px-3 py-1.5">
                    <Input type="time" aria-label={`Selesai ${hariTanggal(d)}`} className="h-9" value={dayTime(d).end} onChange={(e) => setPerDay((p) => ({ ...p, [d]: { ...dayTime(d), end: e.target.value } }))} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[12.5px] text-fg-muted" data-testid="nontraining-saved">
          {existing.length ? `Tersimpan: ${existing.length} sesi (${initialMode === "HARIAN" ? "harian" : "satu kali"}).` : "Jadwal belum disimpan."}
        </span>
        <Button type="button" size="sm" onClick={save} loading={busy} disabled={!range.start} data-testid="nontraining-save">
          Simpan jadwal
        </Button>
      </div>
    </section>
  );
}

/** Toleransi default per daftar hadir (langkah 4 & Workspace). */
export function ToleranceSettings({ activityId, getVersion, forms, onSaved }: { activityId: string; getVersion: () => number; forms: Array<{ id: string; type: FormType; openBeforeMin: number; closeAfterMin: number }>; onSaved: (version: number, msg: string) => void }) {
  const api = useAdminApi();
  const [values, setValues] = React.useState<Record<string, { before: string; after: string }>>(Object.fromEntries(forms.map((f) => [f.id, { before: String(f.openBeforeMin), after: String(f.closeAfterMin) }])));
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const ids = React.useId();
  async function save() {
    setBusy(true);
    setError(null);
    let v = getVersion();
    for (const f of forms) {
      const val = values[f.id]!;
      if (String(f.openBeforeMin) === val.before && String(f.closeAfterMin) === val.after) continue;
      const r = await api<{ version: number }>(`/api/admin/activities/${activityId}`, { method: "POST", body: { action: "tolerance", version: v, formId: f.id, before: Number(val.before), after: Number(val.after) } });
      if (!r.ok) {
        setBusy(false);
        return setError(r.message);
      }
      v = r.data.version;
    }
    setBusy(false);
    onSaved(v, "Pengaturan pembukaan & penutupan disimpan.");
  }
  return (
    <section className="glass flex flex-col gap-4 rounded-[var(--radius-card)] p-4 sm:p-5" aria-labelledby={`${ids}-t`} data-testid="tolerance-settings">
      <div>
        <h2 id={`${ids}-t`} className="text-[15px] font-semibold text-fg">
          Pembukaan dan Penutupan Absensi
        </h2>
        <p className="text-[12.5px] text-fg-muted">Otomatis mengikuti jadwal (default 0 menit). Toleransi mengubah jendela absensi, bukan jam yang tercetak. Pengaturan per daftar hadir terpisah.</p>
      </div>
      <div className="relative overflow-x-auto">
        <table className="w-full min-w-[420px] text-left text-[13px]">
          <thead className="text-[11.5px] uppercase tracking-[0.06em] text-fg-muted">
            <tr>
              <th scope="col" className="py-2 pr-3">Daftar hadir</th>
              <th scope="col" className="py-2 pr-3">Buka sebelum mulai (menit)</th>
              <th scope="col" className="py-2">Tutup setelah selesai (menit)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-glass-line">
            {forms.map((f) => (
              <tr key={f.id}>
                <th scope="row" className="py-2 pr-3 font-medium text-fg">
                  {f.type === "UMUM"
                    ? forms.some((x) => x.type === "NARASUMBER")
                      ? "Daftar Hadir Peserta"
                      : "Daftar Hadir"
                    : f.type === "NARASUMBER"
                      ? "Daftar Hadir Narasumber"
                      : `${FORM_LABEL[f.type]} Pelatihan`}
                </th>
                <td className="py-2 pr-3">
                  <Input type="number" min={0} max={TOLERANCE_MAX_MINUTES} step={1} aria-label={`Buka sebelum mulai — ${FORM_LABEL[f.type]}`} className="h-9 w-28" value={values[f.id]?.before ?? "0"} onChange={(e) => setValues((x) => ({ ...x, [f.id]: { ...x[f.id]!, before: e.target.value } }))} data-testid={`tol-before-${f.type}`} />
                </td>
                <td className="py-2">
                  <Input type="number" min={0} max={TOLERANCE_MAX_MINUTES} step={1} aria-label={`Tutup setelah selesai — ${FORM_LABEL[f.type]}`} className="h-9 w-28" value={values[f.id]?.after ?? "0"} onChange={(e) => setValues((x) => ({ ...x, [f.id]: { ...x[f.id]!, after: e.target.value } }))} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-[12px] text-fg-muted">Rentang 0–{TOLERANCE_MAX_MINUTES} menit (batas teknis). Konfigurasi khusus per sesi tersedia pada tabel “Kontrol Buka/Tutup per Sesi” (tombol Toleransi).</p>
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <div className="flex justify-end">
        <Button type="button" size="sm" onClick={save} loading={busy} data-testid="tolerance-save">
          Simpan pengaturan
        </Button>
      </div>
    </section>
  );
}

/**
 * Papan kontrol absensi per pasangan sesi × daftar hadir (DEC-111). Status dihitung server dari jam DB.
 * Buka sekarang / Tutup sekarang (override manual) / Ikuti jadwal hanya untuk pasangan yang dipilih. M3: konfigurasi & status saja.
 */
export function GateBoard({ activityId, published, refreshKey, onChanged, headerAction }: { activityId: string; published: boolean; refreshKey?: number; onChanged?: () => void; headerAction?: React.ReactNode }) {
  const api = useAdminApi();
  const { data, error, reload } = useSchedule(activityId, refreshKey);
  const [action, setAction] = React.useState<null | { s: SessionView; formId: string; formType: FormType; mode: "IKUTI_JADWAL" | "PAKSA_BUKA" | "PAKSA_TUTUP"; past: boolean }>(null);
  const [tol, setTol] = React.useState<null | { s: SessionView; formId: string; formType: FormType; before: string; after: string }>(null);
  const [historyOf, setHistoryOf] = React.useState<string | null>(null);
  const [reason, setReason] = React.useState("");
  const [err, setErr] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const ids = React.useId();

  async function apply(body: Record<string, unknown>) {
    setBusy(true);
    setErr(null);
    const r = await api(`/api/admin/activities/${activityId}/sessions`, { method: "POST", body: { action: "gate", ...body } });
    setBusy(false);
    if (!r.ok) {
      setErr(r.message);
      return false;
    }
    reload();
    onChanged?.();
    return true;
  }

  const forms = data?.forms ?? [];
  const multipleOpen = Object.entries(data?.openNow ?? {}).filter(([, n]) => n > 1);
  return (
    <section className="glass relative overflow-hidden rounded-[var(--radius-card)]" aria-labelledby={`${ids}-t`} data-testid="gate-board">
      <div className="flex flex-col gap-3 border-b border-glass-line p-4 sm:flex-row sm:items-start sm:justify-between sm:p-5">
        <div>
          <h2 id={`${ids}-t`} className="text-[15px] font-semibold text-fg">
            Kontrol Buka/Tutup per Sesi
          </h2>
          <p className="text-[12.5px] text-fg-muted">
            Mengikuti jadwal secara otomatis{data ? ` · diperbarui ${jamDariIso(data.now)} WIB` : ""}. Gunakan “Buka sekarang” atau “Tutup sekarang” bila perlu mengubah secara manual.
          </p>
        </div>
        {headerAction}
      </div>
      {!published ? <div className="p-4"><Notice>Buka/tutup manual tersedia setelah kegiatan dipublikasikan. Toleransi khusus per sesi dapat diatur sekarang.</Notice></div> : null}
      {multipleOpen.length ? (
        <div className="p-4 pb-0">
          <Notice tone="warning" title="Beberapa sesi terbuka bersamaan">
            {multipleOpen.map(([t, n]) => `${FORM_LABEL[t as FormType]}: ${n} sesi`).join("; ")}.
          </Notice>
        </div>
      ) : null}
      {error ? <div className="p-4"><Notice tone="danger">{error}</Notice></div> : null}
      {data && data.sessions.length === 0 ? <EmptyState icon={CalendarPlus} title="Belum ada sesi" description="Susun jadwal terlebih dahulu." /> : null}
      {data && data.sessions.length > 0 ? (
        <div className="relative overflow-x-auto">
          <table className={cn("w-full text-left text-[13px]", forms.length > 1 ? "min-w-[760px]" : "min-w-[560px]")}>
            <caption className="sr-only">Status buka/tutup per sesi dan daftar hadir</caption>
            <thead className="bg-surface-muted/70 text-[11.5px] uppercase tracking-[0.06em] text-fg-muted">
              <tr>
                <th scope="col" className="px-4 py-2.5">Sesi</th>
                {forms.map((f) => (
                  <th key={f.id} scope="col" className="px-4 py-2.5">
                    {f.type === "UMUM" ? (forms.some((x) => x.type === "NARASUMBER") ? "Peserta" : "Daftar Hadir") : FORM_LABEL[f.type]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-glass-line">
              {data.sessions.map((s) => (
                <tr key={s.id} className="align-top" data-testid="gate-row">
                  <th scope="row" className="px-4 py-3 font-normal">
                    <span className="block font-medium text-fg">{s.title ?? "Sesi absensi"}</span>
                    <span className="tabular text-[12px] text-fg-muted">
                      {hariTanggal(s.localDate)} · {jam(s.startTime)}–{jam(s.endTime)}
                    </span>
                    {published ? (
                      <Button type="button" variant="ghost" size="sm" className="mt-1.5 h-7 px-2 text-[12px]" onClick={() => setHistoryOf(s.id)} aria-label={`Riwayat buka/tutup — ${s.title ?? "sesi"} ${jam(s.startTime)}`} data-testid="gate-history-open">
                        <History aria-hidden="true" /> Riwayat
                      </Button>
                    ) : null}
                  </th>
                  {s.gates.map((g) => {
                    const p = s.policies.find((x) => x.formId === g.formId);
                    const past = new Date(g.closeAt).getTime() <= new Date(data.now).getTime();
                    return (
                      <td key={g.formId} className="px-4 py-3" data-testid={`gate-${g.formType}`}>
                        <GateBadge state={g.state} manual={g.manual} mode={g.mode} />
                        <span className="mt-1 block text-[11.5px] text-fg-muted">
                          Jendela {jamDariIso(g.openAt)}–{jamDariIso(g.closeAt)}
                          {p && (p.openBeforeMin !== null || p.closeAfterMin !== null) ? " · toleransi khusus" : ""}
                        </span>
                        {g.reopenedPast ? <span className="mt-1 block text-[11.5px] font-medium text-fg">Sesi lampau dibuka kembali</span> : null}
                        {g.manual && g.mode === "PAKSA_BUKA" && new Date(g.openAt).getTime() > new Date(data.now).getTime() ? <span className="mt-1 block text-[11.5px] text-fg-muted">Jadwal belum dimulai · dibuka manual</span> : null}
                        {s.status === "ACTIVE" ? (
                          <span className="mt-2 flex flex-wrap gap-1">
                            {published && g.mode !== "PAKSA_BUKA" ? (
                              <Button type="button" variant="secondary" size="sm" className="h-7 px-2 text-[12px]" onClick={() => { setAction({ s, formId: g.formId, formType: g.formType, mode: "PAKSA_BUKA", past }); setReason(""); setErr(null); }} aria-label={`${past ? "Buka kembali" : "Buka sekarang"} ${FORM_LABEL[g.formType]} — ${s.title ?? "sesi"} ${jam(s.startTime)}`}>
                                <LockOpen aria-hidden="true" /> {past ? "Buka kembali" : "Buka sekarang"}
                              </Button>
                            ) : null}
                            {published && g.mode !== "PAKSA_TUTUP" ? (
                              <Button type="button" variant="secondary" size="sm" className="h-7 px-2 text-[12px]" onClick={() => { setAction({ s, formId: g.formId, formType: g.formType, mode: "PAKSA_TUTUP", past }); setReason(""); setErr(null); }} aria-label={`Tutup sekarang ${FORM_LABEL[g.formType]} — ${s.title ?? "sesi"} ${jam(s.startTime)}`}>
                                <Lock aria-hidden="true" /> Tutup sekarang
                              </Button>
                            ) : null}
                            {g.mode !== "IKUTI_JADWAL" ? (
                              <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-[12px]" onClick={() => void apply({ sessionId: s.id, formId: g.formId, mode: "IKUTI_JADWAL" })} aria-label={`Ikuti jadwal ${FORM_LABEL[g.formType]} — ${s.title ?? "sesi"} ${jam(s.startTime)}`}>
                                <RotateCcw aria-hidden="true" /> Ikuti jadwal
                              </Button>
                            ) : null}
                            <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-[12px]" onClick={() => { setTol({ s, formId: g.formId, formType: g.formType, before: p?.openBeforeMin?.toString() ?? "", after: p?.closeAfterMin?.toString() ?? "" }); setErr(null); }}>
                              Toleransi
                            </Button>
                          </span>
                        ) : null}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {historyOf ? <GateHistoryDialog activityId={activityId} sessionId={historyOf} onOpenChange={(o) => !o && setHistoryOf(null)} /> : null}
      {action ? (
        <ConfirmDialog
          open
          onOpenChange={(o) => !o && setAction(null)}
          tone={action.mode === "PAKSA_BUKA" ? "primary" : "danger"}
          title={action.mode === "PAKSA_BUKA" ? (action.past ? "Buka kembali sesi yang sudah berakhir?" : "Buka pengisian sekarang?") : "Tutup pengisian sekarang?"}
          description={
            <>
              {FORM_LABEL[action.formType]} · {action.s.title ?? "Sesi"} {jam(action.s.startTime)}–{jam(action.s.endTime)}. Hanya pasangan ini yang berubah; sesi lain dan daftar hadir lain tidak terpengaruh. Status manual ini menetap sampai “Ikuti jadwal” dipilih.
              {action.past ? " Peserta yang belum mengisi dapat menandatangani sendiri melalui QR yang sama; tidak ada kehadiran otomatis." : ""}
            </>
          }
          confirmLabel={action.mode === "PAKSA_BUKA" ? (action.past ? "Buka kembali" : "Buka sekarang") : "Tutup sekarang"}
          onConfirm={() => void apply({ sessionId: action.s.id, formId: action.formId, mode: action.mode, reason: reason || null }).then((ok) => ok && setAction(null))}
          busy={busy}
          error={err}
        >
          <div className="mt-4">
            <ReasonField id={`${ids}-r`} value={reason} onChange={setReason} label={action.past && action.mode === "PAKSA_BUKA" ? "Alasan *" : "Alasan (opsional)"} />
          </div>
        </ConfirmDialog>
      ) : null}
      {tol ? (
        <Modal
          open
          onOpenChange={(o) => !o && setTol(null)}
          title="Toleransi khusus sesi"
          description={`${FORM_LABEL[tol.formType]} · ${tol.s.title ?? "Sesi"} ${jam(tol.s.startTime)}–${jam(tol.s.endTime)}. Kosongkan untuk mengikuti pengaturan daftar hadir.`}
          footer={
            <>
              <Button type="button" variant="secondary" size="sm" onClick={() => setTol(null)}>
                Batal
              </Button>
              <Button type="button" size="sm" loading={busy} onClick={() => void apply({ sessionId: tol.s.id, formId: tol.formId, openBeforeMin: tol.before === "" ? null : Number(tol.before), closeAfterMin: tol.after === "" ? null : Number(tol.after) }).then((ok) => ok && setTol(null))}>
                Simpan
              </Button>
            </>
          }
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-tb`}>Buka sebelum mulai (menit)</Label>
              <Input id={`${ids}-tb`} type="number" min={0} max={TOLERANCE_MAX_MINUTES} value={tol.before} onChange={(e) => setTol({ ...tol, before: e.target.value })} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-ta`}>Tutup setelah selesai (menit)</Label>
              <Input id={`${ids}-ta`} type="number" min={0} max={TOLERANCE_MAX_MINUTES} value={tol.after} onChange={(e) => setTol({ ...tol, after: e.target.value })} />
            </div>
          </div>
          {err ? <Notice tone="danger" className="mt-3">{err}</Notice> : null}
        </Modal>
      ) : null}
    </section>
  );
}
