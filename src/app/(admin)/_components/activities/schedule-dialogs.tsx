"use client";

import { ArrowDown, ArrowUp, FileSpreadsheet, Upload, UserPlus } from "lucide-react";
import * as React from "react";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { cn } from "@/shared/ui/cn";
import { Modal } from "@/shared/ui/dialog";
import { FieldError, Input, Label } from "@/shared/ui/field";
import { clientUploadMaxBytes, uploadLimitLabel } from "@/shared/config/upload-limit";
import { useAdmin, useAdminApi } from "../admin-context";
import { MasterPickerDialog, resultText } from "./roster-dialogs";
import { hariTanggal, jam, Notice, nf, ReasonField } from "./shared";

const UPLOAD_MAX = clientUploadMaxBytes();
const UPLOAD_LABEL = uploadLimitLabel(UPLOAD_MAX);

export type SessionView = {
  id: string;
  localDate: string;
  endLocalDate: string;
  startTime: string;
  endTime: string;
  startsAt: string;
  endsAt: string;
  title: string | null;
  status: "ACTIVE" | "CANCELLED";
  cancelReason: string | null;
  version: number;
  teachers: Array<{ assignmentId: string; rosterEntryId: string; name: string; position: number; addedAfterPublish: boolean }>;
  gates: Array<{ formId: string; formType: "PESERTA" | "PENGAJAR" | "UMUM" | "NARASUMBER"; state: "TIDAK_AKTIF" | "FINAL" | "DIBATALKAN" | "BELUM_DIBUKA" | "TERBUKA" | "DITUTUP"; manual: boolean; mode: "IKUTI_JADWAL" | "PAKSA_BUKA" | "PAKSA_TUTUP"; openAt: string; closeAt: string; reopenedPast: boolean }>;
  policies: Array<{ formId: string; formType: string; mode: string; openBeforeMin: number | null; closeAfterMin: number | null; reason: string | null }>;
};

type Teacher = { id: string; name: string };
type Errors = Partial<Record<"date" | "endDate" | "start" | "end" | "title" | "reason", string>>;

/**
 * Tambah/ubah sesi. Pelatihan: mata pelatihan + satu atau BANYAK pengajar (tanpa batas dua), urutan dapat diatur,
 * pengajar baru dapat ditambahkan dari master tanpa meninggalkan dialog. Mapel sama slot beda → peringatan + konfirmasi.
 */
export function SessionDialog({
  activityId,
  training,
  published,
  range,
  session,
  onOpenChange,
  onSaved,
}: {
  activityId: string;
  training: boolean;
  published: boolean;
  range: { start: string | null; end: string | null };
  session: SessionView | null;
  onOpenChange: (o: boolean) => void;
  onSaved: (msg: string) => void;
}) {
  const api = useAdminApi();
  const multi = !!session && session.endLocalDate !== session.localDate;
  const [title, setTitle] = React.useState(session?.title ?? "");
  const [date, setDate] = React.useState(session?.localDate ?? range.start ?? "");
  const [endDate, setEndDate] = React.useState(session?.endLocalDate ?? "");
  const [start, setStart] = React.useState(session?.startTime ?? "08:00");
  const [end, setEnd] = React.useState(session?.endTime ?? "10:00");
  const [teacherIds, setTeacherIds] = React.useState<string[]>(session?.teachers.map((t) => t.rosterEntryId) ?? []);
  const [teachers, setTeachers] = React.useState<Teacher[]>([]);
  const [reason, setReason] = React.useState("");
  const [errors, setErrors] = React.useState<Errors>({});
  const [formError, setFormError] = React.useState<string | null>(null);
  const [warning, setWarning] = React.useState<string | null>(null);
  const [confirmWarn, setConfirmWarn] = React.useState(false);
  const [picker, setPicker] = React.useState(false);
  const [tick, setTick] = React.useState(0);
  const [busy, setBusy] = React.useState(false);
  const ids = React.useId();
  const fid = (f: string) => `${ids}-${f}`;

  React.useEffect(() => {
    if (!training) return;
    let alive = true;
    void api<{ items: Array<{ id: string; name: string }> }>(`/api/admin/activities/${activityId}/roster`, { method: "POST", body: { action: "list", formType: "PENGAJAR", sort: "name", pageSize: 100 } }).then((r) => {
      if (alive && r.ok) setTeachers(r.data.items.map((t) => ({ id: t.id, name: t.name })));
    });
    return () => {
      alive = false;
    };
  }, [api, activityId, training, tick]);

  // Waktu buka dialog (sekali) — penentu otoritatif tetap jam DB di server.
  const [openedAt] = React.useState(() => Date.now());
  const ended = session ? new Date(session.endsAt).getTime() <= openedAt : false;
  const needReason = published;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setFormError(null);
    const input = { date, ...(multi ? { endDate } : {}), start, end, ...(training ? { title } : {}) };
    const body = session
      ? { action: "update", sessionId: session.id, version: session.version, input, reason: reason || null, confirmWarnings: confirmWarn }
      : { action: "create", input, reason: reason || null, confirmWarnings: confirmWarn, teacherEntryIds: teacherIds };
    const r = await api<{ id?: string; warnings: string[] }>(`/api/admin/activities/${activityId}/sessions`, { method: "POST", body });
    if (!r.ok) {
      setBusy(false);
      if (r.code === "DUPLICATE") {
        setWarning(r.message);
        return;
      }
      setErrors((r.fields ?? {}) as Errors);
      setFormError(r.message);
      return;
    }
    if (session && training) {
      const before = session.teachers.map((t) => t.rosterEntryId).join(",");
      if (before !== teacherIds.join(",")) {
        const t = await api(`/api/admin/activities/${activityId}/sessions`, { method: "POST", body: { action: "teachers", sessionId: session.id, entryIds: teacherIds, reason: reason || null } });
        if (!t.ok) {
          setBusy(false);
          setFormError(`Jadwal tersimpan, tetapi pengajar belum: ${t.message}`);
          return;
        }
      }
    }
    setBusy(false);
    const w = r.data.warnings ?? [];
    onSaved(`${session ? "Sesi diperbarui" : "Sesi ditambahkan"}.${w.length ? ` Peringatan: ${w.join(" ")}` : ""}`);
    onOpenChange(false);
  }

  function move(i: number, d: -1 | 1) {
    setTeacherIds((ids0) => {
      const n = [...ids0];
      const j = i + d;
      if (j < 0 || j >= n.length) return n;
      [n[i], n[j]] = [n[j]!, n[i]!];
      return n;
    });
  }
  const nameOf = (id: string) => teachers.find((t) => t.id === id)?.name ?? session?.teachers.find((t) => t.rosterEntryId === id)?.name ?? "…";
  const field = (k: keyof Errors) => ({ "aria-invalid": errors[k] ? true : undefined, "aria-describedby": errors[k] ? fid(`${k}-err`) : undefined });

  return (
    <Modal
      open
      onOpenChange={onOpenChange}
      title={session ? "Ubah sesi" : training ? "Tambah sesi mata pelatihan" : "Tambah sesi"}
      description={published ? "Kegiatan sudah dipublikasikan: perubahan dicatat dengan alasan. ID sesi tetap sama." : "Jam dalam WIB. Draf tersimpan otomatis setelah disimpan."}
      size="lg"
      testId="session-dialog"
      footer={
        <>
          <Button type="button" variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
            Batal
          </Button>
          <Button type="submit" form={fid("form")} size="sm" loading={busy} loadingLabel="Menyimpan…" disabled={!!warning && !confirmWarn} data-testid="session-save">
            {warning ? "Simpan sebagai sesi berbeda" : "Simpan sesi"}
          </Button>
        </>
      }
    >
      <form id={fid("form")} onSubmit={submit} noValidate className="flex flex-col gap-4">
        {formError ? <Notice tone="danger">{formError}</Notice> : null}
        {training ? (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={fid("title")}>Mata Pelatihan *</Label>
            <Input id={fid("title")} value={title} onChange={(e) => { setTitle(e.target.value); setWarning(null); setConfirmWarn(false); }} maxLength={320} autoComplete="off" {...field("title")} />
            <FieldError id={fid("title-err")}>{errors.title}</FieldError>
          </div>
        ) : null}
        <div className={cn("grid gap-4", multi ? "sm:grid-cols-2" : "sm:grid-cols-3")}>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={fid("date")}>{multi ? "Tanggal mulai *" : "Tanggal *"}</Label>
            <Input id={fid("date")} type="date" value={date} min={range.start ?? undefined} max={range.end ?? undefined} onChange={(e) => { setDate(e.target.value); setWarning(null); setConfirmWarn(false); }} {...field("date")} />
            <FieldError id={fid("date-err")}>{errors.date}</FieldError>
          </div>
          {multi ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={fid("endDate")}>Tanggal selesai *</Label>
              <Input id={fid("endDate")} type="date" value={endDate} min={range.start ?? undefined} max={range.end ?? undefined} onChange={(e) => setEndDate(e.target.value)} {...field("endDate")} />
              <FieldError id={fid("endDate-err")}>{errors.endDate}</FieldError>
            </div>
          ) : null}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={fid("start")}>Mulai (WIB) *</Label>
            <Input id={fid("start")} type="time" value={start} onChange={(e) => { setStart(e.target.value); setWarning(null); setConfirmWarn(false); }} {...field("start")} />
            <FieldError id={fid("start-err")}>{errors.start}</FieldError>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={fid("end")}>Selesai (WIB) *</Label>
            <Input id={fid("end")} type="time" value={end} onChange={(e) => { setEnd(e.target.value); setWarning(null); setConfirmWarn(false); }} {...field("end")} />
            <FieldError id={fid("end-err")}>{errors.end}</FieldError>
          </div>
        </div>

        {training ? (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 flex w-full items-center justify-between gap-2 text-[13px] font-medium text-fg">
              <span>Pengajar ({teacherIds.length})</span>
              <Button type="button" variant="ghost" size="sm" onClick={() => setPicker(true)}>
                <UserPlus aria-hidden="true" /> Tambah pengajar dari master
              </Button>
            </legend>
            {teachers.length === 0 ? (
              <p className="text-[12.5px] text-fg-muted">Belum ada daftar pengajar. Tambahkan dari master; sesi boleh tanpa pengajar (peringatan saat publikasi).</p>
            ) : (
              <ul className="max-h-48 divide-y divide-glass-line overflow-y-auto rounded-[12px] border border-glass-line" aria-label="Pilih pengajar">
                {teachers.map((t) => (
                  <li key={t.id} className="flex items-center gap-2.5 px-3 py-2 text-[13px]">
                    <input
                      id={fid(`t-${t.id}`)}
                      type="checkbox"
                      checked={teacherIds.includes(t.id)}
                      onChange={(e) => setTeacherIds((x) => (e.target.checked ? [...x, t.id] : x.filter((y) => y !== t.id)))}
                      className="size-4 accent-[var(--accent)]"
                    />
                    <label htmlFor={fid(`t-${t.id}`)} className="flex-1 cursor-pointer text-fg">
                      {t.name}
                    </label>
                  </li>
                ))}
              </ul>
            )}
            {teacherIds.length > 1 ? (
              <ol className="flex flex-col gap-1 rounded-[12px] border border-glass-line bg-surface/50 p-2" aria-label="Urutan pengajar pada sesi">
                {teacherIds.map((id, i) => (
                  <li key={id} className="flex items-center justify-between gap-2 text-[12.5px]">
                    <span className="tabular text-fg">
                      {i + 1}. {nameOf(id)}
                    </span>
                    <span className="flex gap-1">
                      <Button type="button" variant="ghost" size="icon" className="size-7" aria-label={`Naikkan ${nameOf(id)}`} disabled={i === 0} onClick={() => move(i, -1)}>
                        <ArrowUp aria-hidden="true" />
                      </Button>
                      <Button type="button" variant="ghost" size="icon" className="size-7" aria-label={`Turunkan ${nameOf(id)}`} disabled={i === teacherIds.length - 1} onClick={() => move(i, 1)}>
                        <ArrowDown aria-hidden="true" />
                      </Button>
                    </span>
                  </li>
                ))}
              </ol>
            ) : null}
            {published && ended ? <Notice tone="warning">Sesi ini sudah berlalu. Penugasan pengajar tetap dicatat dengan alasan; tidak ada tanda tangan otomatis.</Notice> : null}
          </fieldset>
        ) : null}

        {needReason ? <ReasonField id={fid("reason")} value={reason} onChange={setReason} label="Alasan perubahan *" error={errors.reason ?? null} /> : null}

        {warning ? (
          <div role="alert" className="rounded-[12px] border border-warning/40 bg-warning/10 p-3.5 text-[13px] text-fg" data-testid="session-warning">
            <p className="font-medium text-fg">Peringatan jadwal</p>
            <p className="mt-1 text-fg-muted">{warning}</p>
            <label className="mt-3 flex items-start gap-2.5">
              <input type="checkbox" checked={confirmWarn} onChange={(e) => setConfirmWarn(e.target.checked)} className="mt-0.5 size-4 accent-[var(--accent)]" data-testid="session-warning-ack" />
              <span>Saya mengerti; simpan sebagai sesi berbeda.</span>
            </label>
          </div>
        ) : null}
      </form>
      {picker ? (
        <MasterPickerDialog
          open
          onOpenChange={setPicker}
          activityId={activityId}
          formType="PENGAJAR"
          noun="pengajar"
          onAdded={(r) => {
            setTick((x) => x + 1);
            setFormError(null);
            onSaved(resultText(r, "pengajar"));
          }}
        />
      ) : null}
    </Modal>
  );
}

type ImportSummary = {
  batchId: string;
  status: string;
  fileName: string;
  totalRows: number;
  counts: { NEW: number; DUPLICATE_IN_FILE: number; CONFLICT: number; ERROR: number };
  warnings: number;
  canCommit: boolean;
  blockers: string[];
  rows: Array<{ rowNumber: number; outcome: string; raw: Record<string, string>; value: { date: string; start: string; end: string; title: string } | null; messages: Array<{ level: string; text: string }> }>;
};

const OUTCOME: Record<string, { label: string; tone: "success" | "danger" | "warning" }> = {
  NEW: { label: "Sesi baru", tone: "success" },
  ERROR: { label: "Galat", tone: "danger" },
  DUPLICATE_IN_FILE: { label: "Ganda dalam berkas", tone: "danger" },
  CONFLICT: { label: "Sudah ada", tone: "danger" },
};

/** Impor jadwal: Unggah → Periksa Kolom & Validasi → Pratinjau → Konfirmasi Simpan (staging privat, atomik). */
export function ScheduleImportDialog({ activityId, published, onOpenChange, onDone }: { activityId: string; published: boolean; onOpenChange: (o: boolean) => void; onDone: (msg: string) => void }) {
  const { csrfToken } = useAdmin();
  const api = useAdminApi();
  const [file, setFile] = React.useState<File | null>(null);
  const [summary, setSummary] = React.useState<ImportSummary | null>(null);
  const [ack, setAck] = React.useState(false);
  const [reason, setReason] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const ids = React.useId();

  async function upload() {
    if (!file) return;
    setBusy(true);
    setError(null);
    let res: Response;
    try {
      res = await fetch(`/api/admin/activities/${activityId}/schedule-import`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "X-CSRF-Token": csrfToken, "X-File-Name": encodeURIComponent(file.name), "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
        body: file,
      });
    } catch {
      setBusy(false);
      return setError("Tidak dapat terhubung ke server.");
    }
    const json = (await res.json().catch(() => null)) as { batchId?: string; error?: { message?: string } } | null;
    if (!res.ok || !json?.batchId) {
      setBusy(false);
      return setError(json?.error?.message ?? "Berkas tidak dapat diproses.");
    }
    const s = await api<ImportSummary>(`/api/admin/activities/${activityId}/schedule-import/${json.batchId}`);
    setBusy(false);
    if (s.ok) setSummary(s.data);
    else setError(s.message);
  }

  async function commit() {
    if (!summary) return;
    setBusy(true);
    setError(null);
    const r = await api<{ created: number }>(`/api/admin/activities/${activityId}/schedule-import/${summary.batchId}`, { method: "POST", body: { action: "commit", acknowledgeWarnings: ack, reason: reason || null } });
    setBusy(false);
    if (!r.ok) return setError(r.message);
    onDone(`${nf.format(r.data.created)} sesi ditambahkan dari Excel. Tetapkan pengajar per sesi melalui tombol Edit.`);
    onOpenChange(false);
  }

  async function abandon() {
    if (summary && summary.status === "PREVIEW") await api(`/api/admin/activities/${activityId}/schedule-import/${summary.batchId}`, { method: "POST", body: { action: "abandon" } });
    onOpenChange(false);
  }

  const step = summary ? 3 : file ? 2 : 1;
  return (
    <Modal
      open
      onOpenChange={(o) => (o ? null : void abandon())}
      title="Impor jadwal dari Excel"
      description="Kolom: Tanggal | Waktu Mulai | Waktu Selesai | Mata Pelatihan. Impor menambah sesi; jadwal lama tidak diganti. Pengajar ditetapkan setelah impor."
      size="lg"
      testId="schedule-import"
      footer={
        summary ? (
          <>
            <Button type="button" variant="secondary" size="sm" onClick={() => void abandon()}>
              Batalkan impor
            </Button>
            <Button type="button" size="sm" onClick={commit} loading={busy} disabled={!summary.canCommit || (summary.warnings > 0 && !ack)} data-testid="schedule-import-commit">
              Simpan {nf.format(summary.counts.NEW)} sesi
            </Button>
          </>
        ) : (
          <>
            <Button type="button" variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
              Batal
            </Button>
            <Button type="button" size="sm" onClick={upload} loading={busy} loadingLabel="Memeriksa…" disabled={!file} data-testid="schedule-import-check">
              Periksa berkas
            </Button>
          </>
        )
      }
    >
      <ol className="mb-4 grid grid-cols-4 gap-1.5 text-[11.5px]" aria-label="Tahapan impor">
        {["Unggah", "Periksa kolom", "Validasi & pratinjau", "Simpan"].map((l, i) => (
          <li key={l} aria-current={step === i + 1 ? "step" : undefined} className={cn("rounded-[8px] border px-2 py-1.5 text-center", step === i + 1 ? "border-accent bg-accent-soft font-medium text-accent-soft-fg" : step > i + 1 ? "border-success/40 text-fg" : "border-glass-line text-fg-muted")}>
            {i + 1}. {l}
          </li>
        ))}
      </ol>
      {error ? <Notice tone="danger" className="mb-3">{error}</Notice> : null}
      {!summary ? (
        <div className="flex flex-col gap-3">
          <label htmlFor={`${ids}-f`} className="flex cursor-pointer flex-col items-center gap-2 rounded-[14px] border border-dashed border-line-input bg-surface/50 px-4 py-8 text-center text-[13px] text-fg has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-focus">
            <FileSpreadsheet className="size-6 text-accent-fg" aria-hidden="true" />
            <span>{file ? file.name : `Pilih berkas .xlsx (maks. ${UPLOAD_LABEL})`}</span>
            <span className="inline-flex items-center gap-1 text-fg-muted">
              <Upload className="size-3.5" aria-hidden="true" /> Klik untuk memilih
            </span>
            <input id={`${ids}-f`} type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="sr-only" onChange={(e) => {
              const f = e.target.files?.[0] ?? null;
              if (f && f.size > UPLOAD_MAX) {
                setFile(null);
                setError(`Ukuran berkas melebihi batas ${UPLOAD_LABEL}.`);
                return;
              }
              setError(null);
              setFile(f);
            }} data-testid="schedule-import-file" />
          </label>
          <a href="/api/admin/activities/schedule-template" download className="w-fit text-[13px] font-medium text-accent-fg underline-offset-2 hover:underline">
            Unduh template jadwal
          </a>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4" data-testid="schedule-import-counts">
            {(["NEW", "ERROR", "DUPLICATE_IN_FILE", "CONFLICT"] as const).map((k) => (
              <div key={k} className="rounded-[12px] border border-glass-line bg-surface/60 px-3 py-2">
                <dt className="text-[11.5px] text-fg-muted">{OUTCOME[k]!.label}</dt>
                <dd className="tabular text-[18px] font-semibold text-fg">{nf.format(summary.counts[k])}</dd>
              </div>
            ))}
          </dl>
          {summary.blockers.length ? <Notice tone="danger" title="Impor ditahan seluruhnya">{summary.blockers.join(" ")} Perbaiki berkas lalu unggah ulang.</Notice> : null}
          <div className="relative max-h-72 overflow-auto rounded-[12px] border border-glass-line">
            <table className="w-full min-w-[640px] text-left text-[12.5px]">
              <thead className="sticky top-0 bg-surface-muted text-[11px] uppercase tracking-[0.06em] text-fg-muted">
                <tr>
                  <th scope="col" className="px-3 py-2">Baris</th>
                  <th scope="col" className="px-3 py-2">Hasil</th>
                  <th scope="col" className="px-3 py-2">Tanggal</th>
                  <th scope="col" className="px-3 py-2">Jam</th>
                  <th scope="col" className="px-3 py-2">Mata Pelatihan</th>
                  <th scope="col" className="px-3 py-2">Keterangan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-glass-line">
                {summary.rows.map((r) => (
                  <tr key={r.rowNumber} className="align-top" data-testid={`import-row-${r.rowNumber}`}>
                    <td className="tabular px-3 py-2 text-fg-muted">{r.rowNumber}</td>
                    <td className="px-3 py-2">
                      <Badge tone={OUTCOME[r.outcome]?.tone ?? "neutral"}>{OUTCOME[r.outcome]?.label ?? r.outcome}</Badge>
                    </td>
                    <td className="px-3 py-2 text-fg">{r.value ? hariTanggal(r.value.date) : r.raw.date || "-"}</td>
                    <td className="tabular whitespace-nowrap px-3 py-2 text-fg">{r.value ? `${jam(r.value.start)}–${jam(r.value.end)}` : `${r.raw.start || "-"}–${r.raw.end || "-"}`}</td>
                    <td className="px-3 py-2 text-fg">{r.value?.title ?? r.raw.title}</td>
                    <td className="px-3 py-2">
                      {r.messages.map((m, i) => (
                        <p key={i} className={cn(m.level === "error" ? "text-danger" : m.level === "warning" ? "text-fg" : "text-fg-muted")}>
                          {m.text}
                        </p>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {summary.canCommit && summary.warnings > 0 ? (
            <label className="flex items-start gap-2.5 rounded-[12px] border border-warning/40 bg-warning/10 p-3 text-[13px] text-fg">
              <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="mt-0.5 size-4 accent-[var(--accent)]" data-testid="schedule-import-ack" />
              <span>{nf.format(summary.warnings)} baris memiliki peringatan (mapel sama pada slot berbeda / tumpang tindih). Saya sudah meninjau; simpan sebagai sesi berbeda.</span>
            </label>
          ) : null}
          {summary.canCommit && published ? <ReasonField id={`${ids}-r`} value={reason} onChange={setReason} label="Alasan perubahan jadwal *" /> : null}
        </div>
      )}
    </Modal>
  );
}
