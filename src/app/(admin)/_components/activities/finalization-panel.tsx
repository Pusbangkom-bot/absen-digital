"use client";

import { Archive, CheckCircle2, ChevronRight, Circle, CircleAlert, Loader2, LockOpen, ShieldCheck, XCircle } from "lucide-react";
import * as React from "react";
import type { PdfEngine } from "@/shared/config/deploy-target";
import { Button } from "@/shared/ui/button";
import { cn } from "@/shared/ui/cn";
import { Modal } from "@/shared/ui/dialog";
import { FieldError, Input, Label } from "@/shared/ui/field";
import { useAdminApi } from "../admin-context";
import { Notice, nf, ReasonField, tanggal, uuid } from "./shared";

type Tab = "jadwal" | "absensi" | "monitoring" | "pengaturan" | "dokumen";
type Blocker = { code: string; message: string; tab: Tab | null };
type FormSummary = { formType: string; label: string; expected: number; filled: number; others: number; sessions: number };
type Readiness = { version: number; status: "DRAF" | "DIPUBLIKASIKAN" | "FINAL"; eligible: boolean; blockers: Blocker[]; kinds: string[]; docsTotal: number; forms: FormSummary[] };
type Step = { kind: string; orientation: "portrait" | "landscape"; state: "pending" | "running" | "done" };
type Job = { id: string; status: "QUEUED" | "RUNNING" | "VERIFYING" | "SUCCEEDED" | "FAILED" | "CANCELLED"; docsTotal: number; docsDone: number; steps: Step[]; finishedAt: string | null; errorMessage: string | null; canCancel: boolean; cancelRequested: boolean; archiveVersionNo: number | null };
type Data = { readiness: Readiness; job: Job | null; pdfEngine?: PdfEngine };

const ACTIVE = ["QUEUED", "RUNNING", "VERIFYING"];
const KIND: Record<string, string> = { PESERTA: "Peserta", PENGAJAR: "Pengajar", UMUM: "Daftar Hadir", NARASUMBER: "Narasumber", SEMINAR_KIT: "Seminar Kit", CHECKIN: "Check-in" };
const TAB_LABEL: Record<Tab, string> = { jadwal: "Buka Jadwal", absensi: "Buka QR & Absensi", monitoring: "Buka Monitoring", pengaturan: "Buka Pengaturan", dokumen: "Buka Dokumen" };
const WIB = 7 * 3600_000;
const tanggalWib = (iso: string) => tanggal(new Date(new Date(iso).getTime() + WIB).toISOString().slice(0, 10));

/**
 * M7 — Finalisasi & Buka Kembali (Ringkasan Workspace). Status job terpisah dari status kegiatan; kemajuan = dokumen
 * yang benar-benar selesai (bukan perkiraan waktu); job persisten dapat dipantau setelah muat ulang. Polling latar
 * (tidak memperpanjang sesi), berhenti saat tab tersembunyi.
 */
export function FinalizationPanel({ activityId, activityName, trial, onChanged, onGoTab }: { activityId: string; activityName: string; trial: boolean; onChanged: () => void; onGoTab: (t: Tab) => void }) {
  const api = useAdminApi();
  const [data, setData] = React.useState<Data | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [dialog, setDialog] = React.useState<"final" | "reopen" | null>(null);
  const [cancelBusy, setCancelBusy] = React.useState(false);
  const prevStatus = React.useRef<string | null>(null);
  const ids = React.useId();

  const apply = React.useCallback(
    (r: Awaited<ReturnType<typeof api<Data>>>) => {
      if (!r.ok) {
        setLoadError(r.message);
        return false;
      }
      setLoadError(null);
      setData(r.data);
      const st = r.data.job?.status ?? null;
      const settled = !!prevStatus.current && ACTIVE.includes(prevStatus.current) && !!st && !ACTIVE.includes(st);
      prevStatus.current = st;
      return settled;
    },
    [],
  );
  const load = React.useCallback(
    async (background = false) => {
      const settled = apply(await api<Data>(`/api/admin/activities/${activityId}/finalisasi`, { background }));
      if (settled) {
        // Job baru saja selesai: muat ulang sekali agar kesiapan/status kegiatan pasti mengikuti hasil commit.
        apply(await api<Data>(`/api/admin/activities/${activityId}/finalisasi`, { background }));
        onChanged();
      }
    },
    [api, activityId, apply, onChanged],
  );
  React.useEffect(() => {
    let alive = true;
    void api<Data>(`/api/admin/activities/${activityId}/finalisasi`).then((r) => {
      if (alive) apply(r);
    });
    return () => {
      alive = false;
    };
  }, [api, activityId, apply]);
  const active = !!data?.job && ACTIVE.includes(data.job.status);
  React.useEffect(() => {
    if (!active) return;
    let t: number;
    const tick = () => {
      t = window.setTimeout(async () => {
        if (document.visibilityState === "visible") await load(true);
        tick();
      }, 2500);
    };
    tick();
    return () => window.clearTimeout(t);
  }, [active, load]);

  async function cancel() {
    if (!data?.job) return;
    setCancelBusy(true);
    await api(`/api/admin/activities/${activityId}/finalisasi`, { method: "POST", body: { action: "cancel", jobId: data.job.id } });
    setCancelBusy(false);
    await load();
  }

  if (loadError) return <Notice tone="danger" title="Status finalisasi gagal dimuat">{loadError}</Notice>;
  if (!data) return <div className="h-24 rounded-[var(--radius-card)] bg-surface-muted/60 motion-safe:animate-pulse" aria-busy="true" />;
  const r = data.readiness;
  const job = data.job;
  const browserPrint = data.pdfEngine === "browser-print";

  return (
    <section className="glass relative flex flex-col gap-4 overflow-hidden rounded-[var(--radius-card)] p-5 sm:p-6" aria-labelledby={`${ids}-t`} data-testid="finalization-panel">
      <div aria-hidden="true" className="hairline-gold absolute inset-x-0 top-0 h-px opacity-60" />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-[12px] border border-accent/35 bg-accent-soft text-accent-soft-fg" aria-hidden="true">
            {r.status === "FINAL" ? <ShieldCheck className="size-5" strokeWidth={1.75} /> : <Archive className="size-5" strokeWidth={1.75} />}
          </span>
          <div className="flex min-w-0 flex-col gap-0.5">
            <h2 id={`${ids}-t`} className="text-[15px] font-semibold text-fg">
              {r.status === "FINAL" ? `Final · Versi ${job?.archiveVersionNo ?? ""}`.trim() : "Finalisasi kegiatan"}
            </h2>
            <p className="text-[12.5px] text-fg-muted">
              {r.status === "FINAL"
                ? browserPrint
                  ? "Snapshot final tersimpan immutable dan kegiatan otomatis keluar dari Monitoring aktif. Cetak ulang PDF tersedia di tab Dokumen / Arsip Final."
                  : "Arsip final tersimpan dan tidak berubah. Unduhan mengambil berkas arsip yang sama persis."
                : trial
                  ? "Kegiatan ini tercatat sebagai kegiatan percobaan sehingga tidak dapat difinalisasi. Bila tidak diperlukan, hapus melalui Pengaturan → Hapus Kegiatan."
                  : browserPrint
                    ? "Finalisasi menyimpan snapshot data kegiatan final secara atomik ke Arsip Final dan mengunci kegiatan (tanpa rendering PDF di server)."
                    : "Finalisasi menyimpan arsip PDF seluruh daftar hadir (Portrait & Landscape) dan mengunci kegiatan."}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          {r.status === "FINAL" ? (
            <>
              <Button type="button" variant="secondary" size="sm" onClick={() => setDialog("reopen")} data-testid="reopen-open">
                <LockOpen aria-hidden="true" /> Buka Kembali
              </Button>
              <Button type="button" size="sm" onClick={() => onGoTab("dokumen")} data-testid="archive-open">
                <Archive aria-hidden="true" /> {browserPrint ? "Buka Arsip & Cetak" : "Unduh Arsip"}
              </Button>
            </>
          ) : !trial && !active && r.status === "DIPUBLIKASIKAN" ? (
            <Button type="button" size="sm" disabled={!r.eligible} onClick={() => setDialog("final")} aria-describedby={!r.eligible ? `${ids}-blk` : undefined} data-testid="finalize-open">
              <ShieldCheck aria-hidden="true" /> {job && (job.status === "FAILED" || job.status === "CANCELLED") ? "Finalisasi ulang" : "Finalisasi Kegiatan"}
            </Button>
          ) : null}
        </div>
      </div>

      {r.status === "DIPUBLIKASIKAN" && !trial && !active && r.blockers.length ? (
        <div id={`${ids}-blk`} className="flex flex-col gap-2 rounded-[12px] border border-warning/40 bg-warning/10 p-3.5" data-testid="finalize-blockers">
          <p className="text-[13px] font-medium text-fg">Belum dapat difinalisasi:</p>
          <ul className="flex flex-col gap-1.5">
            {r.blockers.map((b) => (
              <li key={b.code + b.message} className="flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-fg">
                <span className="flex items-start gap-1.5">
                  <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden="true" /> {b.message}
                </span>
                {b.tab ? (
                  <button type="button" className="inline-flex items-center gap-0.5 font-medium text-accent-fg underline-offset-2 hover:underline" onClick={() => onGoTab(b.tab!)}>
                    {TAB_LABEL[b.tab]} <ChevronRight className="size-3.5" aria-hidden="true" />
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {job && active ? (
        <div className="flex flex-col gap-3 rounded-[14px] border border-glass-line bg-surface/50 p-4" data-testid="finalize-progress" aria-live="polite">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-[13.5px] font-semibold text-fg">{job.status === "VERIFYING" ? "Memverifikasi dan menyimpan arsip" : job.status === "QUEUED" ? "Menunggu giliran pemrosesan" : "Mempersiapkan arsip final"}</p>
            <p className="tabular text-[12.5px] text-fg-muted">
              {nf.format(job.docsDone)} dari {nf.format(job.docsTotal)} dokumen
            </p>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-surface-muted" role="progressbar" aria-label="Dokumen arsip selesai" aria-valuemin={0} aria-valuemax={job.docsTotal} aria-valuenow={job.docsDone}>
            <div className="h-full rounded-full bg-[linear-gradient(90deg,#C5A66D,#E2C58C)] transition-[width] duration-300" style={{ width: `${(job.docsDone / Math.max(1, job.docsTotal)) * 100}%` }} />
          </div>
          <ol className="grid gap-1 text-[12.5px] sm:grid-cols-2">
            {job.steps.map((s) => (
              <li key={`${s.kind}-${s.orientation}`} className={cn("flex items-center gap-1.5", s.state === "done" ? "text-fg" : "text-fg-muted")}>
                {s.state === "done" ? <CheckCircle2 className="size-3.5 text-success" aria-hidden="true" /> : s.state === "running" ? <Loader2 className="size-3.5 motion-safe:animate-spin" aria-hidden="true" /> : <Circle className="size-3.5" aria-hidden="true" />}
                {KIND[s.kind] ?? s.kind} — {s.orientation === "portrait" ? "Portrait" : "Landscape"}
                {s.state === "running" ? <span className="sr-only">sedang diproses</span> : null}
              </li>
            ))}
          </ol>
          <p className="text-[12px] text-fg-muted">Kegiatan belum final hingga seluruh arsip berhasil diverifikasi dan disimpan. Anda dapat meninggalkan halaman ini.</p>
          {job.canCancel ? (
            <div>
              <Button type="button" variant="secondary" size="sm" className="border-danger/45 text-danger hover:border-danger hover:bg-danger-soft" onClick={() => void cancel()} loading={cancelBusy} loadingLabel="Membatalkan…" data-testid="finalize-cancel">
                <XCircle aria-hidden="true" /> Batalkan proses
              </Button>
            </div>
          ) : job.cancelRequested ? (
            <p className="text-[12.5px] text-fg-muted">Pembatalan diminta…</p>
          ) : null}
        </div>
      ) : null}

      {job && !active && (job.status === "FAILED" || job.status === "CANCELLED") && r.status === "DIPUBLIKASIKAN" ? (
        <Notice tone={job.status === "FAILED" ? "danger" : "info"} title={job.status === "FAILED" ? "Finalisasi gagal" : "Finalisasi dibatalkan"} testId="finalize-failed">
          {job.errorMessage ?? "Tidak ada arsip final parsial."} {r.eligible ? "Anda dapat mencoba lagi." : ""}
        </Notice>
      ) : null}
      {job && job.status === "SUCCEEDED" && r.status === "FINAL" && job.finishedAt ? (
        <p className="text-[12.5px] text-fg-muted" data-testid="finalize-success">
          {browserPrint
            ? `Difinalisasi ${tanggalWib(job.finishedAt)} · Arsip snapshot terkunci (${nf.format(r.kinds.length)} jenis daftar hadir · A4 Portrait & Landscape).`
            : `Difinalisasi ${tanggalWib(job.finishedAt)} · ${nf.format(job.docsTotal)} dokumen arsip (A4 Portrait & Landscape).`}
        </p>
      ) : null}

      {dialog === "final" ? (
        <FinalizeDialog
          activityId={activityId}
          activityName={activityName}
          readiness={r}
          browserPrint={browserPrint}
          onClose={() => setDialog(null)}
          onStarted={(completedNow) => {
            setDialog(null);
            if (completedNow) onChanged();
            void load();
          }}
        />
      ) : null}
      {dialog === "reopen" ? <ReopenDialog activityId={activityId} versionNo={job?.archiveVersionNo ?? null} onClose={() => setDialog(null)} onDone={() => { setDialog(null); onChanged(); void load(); }} /> : null}
    </section>
  );
}

function FinalizeDialog({ activityId, activityName, readiness, browserPrint, onClose, onStarted }: { activityId: string; activityName: string; readiness: Readiness; browserPrint: boolean; onClose: () => void; onStarted: (completedNow: boolean) => void }) {
  const api = useAdminApi();
  const [reason, setReason] = React.useState("");
  const [typed, setTyped] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const key = React.useRef(uuid());
  const ok = reason.trim().length >= 3 && typed.trim().toUpperCase() === "FINAL";
  async function submit() {
    if (!ok || busy) return;
    setBusy(true);
    const r = await api<Job>(`/api/admin/activities/${activityId}/finalisasi`, { method: "POST", body: { action: "finalize", version: readiness.version, reason, confirm: typed, requestKey: key.current } });
    setBusy(false);
    if (!r.ok) return setError(r.message);
    onStarted(r.data.status === "SUCCEEDED");
  }
  return (
    <Modal
      open
      onOpenChange={(o) => !o && !busy && onClose()}
      title="Finalisasi Kegiatan"
      description={activityName}
      testId="finalize-dialog"
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>
            Batal
          </Button>
          <Button type="button" onClick={() => void submit()} disabled={!ok} loading={busy} loadingLabel="Memulai…" data-testid="finalize-confirm">
            <ShieldCheck aria-hidden="true" /> Finalisasi
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 text-[13.5px]">
        <ul className="flex flex-col gap-1.5 text-fg">
          <li className="flex items-center gap-2">
            <CheckCircle2 className="size-4 text-success" aria-hidden="true" /> Semua sesi selesai atau dibatalkan
          </li>
          <li className="flex items-center gap-2">
            <CheckCircle2 className="size-4 text-success" aria-hidden="true" /> Tidak ada pengisian yang masih dibuka
          </li>
        </ul>
        <dl className="grid gap-1.5 rounded-[12px] border border-glass-line bg-surface/60 p-3.5" data-testid="finalize-summary">
          {readiness.forms.map((f) => (
            <div key={f.formType} className="flex flex-wrap justify-between gap-2">
              <dt className="text-fg-muted">{f.label}</dt>
              <dd className="tabular font-medium text-fg">
                {f.expected ? `${nf.format(f.filled)} dari ${nf.format(f.expected)} isian` : "—"}
                {f.sessions ? <span className="font-normal text-fg-muted"> · {nf.format(f.sessions)} {f.formType === "PENGAJAR" ? "sesi bertugas" : f.formType === "SEMINAR_KIT" || f.formType === "CHECKIN" ? "jendela" : "sesi"}</span> : null}
                {f.others ? <span className="font-normal text-fg-muted"> · {nf.format(f.others)} Lainnya</span> : null}
              </dd>
            </div>
          ))}
        </dl>
        <p className="text-fg">
          {browserPrint ? (
            <>
              <span className="font-semibold">Snapshot final untuk {nf.format(readiness.kinds.length)} jenis daftar hadir</span> · dapat dicetak ulang dalam A4 Portrait &amp; Landscape. Catatan yang belum mengisi akan tetap kosong.
            </>
          ) : (
            <>
              <span className="font-semibold">{nf.format(readiness.docsTotal)} dokumen final</span> · A4 Portrait & Landscape. Catatan yang belum mengisi akan tetap kosong.
            </>
          )}
        </p>
        <ReasonField id="finalize-reason" value={reason} onChange={setReason} label="Alasan finalisasi *" />
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="finalize-typed">
            Ketik <span className="font-semibold">FINAL</span> untuk mengonfirmasi
          </Label>
          <Input id="finalize-typed" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" data-testid="finalize-typed" />
        </div>
        {error ? (
          <p role="alert" className="rounded-[10px] border border-danger/30 bg-danger-soft px-3 py-2 text-[13px] text-danger">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

function ReopenDialog({ activityId, versionNo, onClose, onDone }: { activityId: string; versionNo: number | null; onClose: () => void; onDone: () => void }) {
  const api = useAdminApi();
  const [reason, setReason] = React.useState("");
  const [typed, setTyped] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const ok = reason.trim().length >= 3 && typed.trim().toUpperCase() === "BUKA";
  async function submit() {
    if (!ok || busy) return;
    setBusy(true);
    const cur = await api<{ readiness: Readiness }>(`/api/admin/activities/${activityId}/finalisasi`);
    const r = cur.ok ? await api(`/api/admin/activities/${activityId}/finalisasi`, { method: "POST", body: { action: "reopen", version: cur.data.readiness.version, reason, confirm: typed } }) : cur;
    setBusy(false);
    if (!r.ok) return setError(r.message);
    onDone();
  }
  return (
    <Modal
      open
      onOpenChange={(o) => !o && !busy && onClose()}
      title="Buka Kembali Kegiatan?"
      description={versionNo ? `Arsip final Versi ${versionNo} tetap tersimpan dan tidak berubah.` : "Arsip final sebelumnya tetap tersimpan dan tidak berubah."}
      testId="reopen-dialog"
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>
            Batal
          </Button>
          <Button type="button" onClick={() => void submit()} disabled={!ok} loading={busy} loadingLabel="Membuka…" data-testid="reopen-confirm">
            <LockOpen aria-hidden="true" /> Buka Kembali
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 text-[13.5px]">
        <p className="text-fg-muted">
          Status kembali <span className="font-medium text-fg">Dipublikasikan</span>. Seluruh pengisian — termasuk Seminar Kit dan Check-in — <span className="font-medium text-fg">ditutup</span> sampai Anda membukanya secara eksplisit. QR tidak berubah. Finalisasi ulang akan membuat versi arsip baru.
        </p>
        <ReasonField id="reopen-reason" value={reason} onChange={setReason} label="Alasan membuka kembali *" />
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="reopen-typed">
            Ketik <span className="font-semibold">BUKA</span> untuk mengonfirmasi
          </Label>
          <Input id="reopen-typed" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" data-testid="reopen-typed" />
          <FieldError id="reopen-typed-err">{typed && typed.trim().toUpperCase() !== "BUKA" ? "Teks konfirmasi belum sesuai." : null}</FieldError>
        </div>
        {error ? (
          <p role="alert" className="rounded-[10px] border border-danger/30 bg-danger-soft px-3 py-2 text-[13px] text-danger">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
