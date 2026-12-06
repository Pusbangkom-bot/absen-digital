"use client";

import {
  ArrowLeft,
  ArrowRight,
  Building2,
  CheckCircle2,
  CircleAlert,
  CircleCheck,
  Download,
  FileSpreadsheet,
  Info,
  ListChecks,
  RotateCcw,
  ShieldAlert,
  TriangleAlert,
  Upload,
  Users,
  X,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import * as React from "react";
import { FIELD_LABEL, OUTCOME_LABEL, TEMPLATE_COLUMNS, type ImportField, type ImportOutcome, type PersonKind } from "@/modules/master-data/client";
import { Badge } from "@/shared/ui/badge";
import { Button, buttonVariants } from "@/shared/ui/button";
import { cn } from "@/shared/ui/cn";
import { clientUploadMaxBytes, uploadLimitLabel } from "@/shared/config/upload-limit";
import { ConfirmDialog } from "@/shared/ui/dialog";
import { Select } from "@/shared/ui/select";
import { useAdmin, useAdminApi } from "../admin-context";

type Message = { level: "error" | "warning" | "info"; text: string };
type Candidate = { id: string; name: string; nip: string | null; positionTitle: string; unitOrInstitution: string; exact: boolean };
type Row = {
  rowNumber: number;
  outcome: ImportOutcome;
  raw: Partial<Record<ImportField, string>>;
  value: null | { name: string; nip: string | null; positionTitle: string; unitName: string | null; institution: string | null; rankScheme: "PNS" | "PPPK" | null; rankGrade: string | null };
  changes: Array<{ field: string; before: string; after: string }>;
  messages: Message[];
  candidates: Candidate[];
  conflictType: "NAME_MISMATCH" | "OTHER_KIND" | null;
  resolution: "MATCH_EXISTING" | "CREATE_NEW" | null;
  resolutionPersonId: string | null;
};
type CommitSummary = { created: number; updated: number; unchanged: number; unitsCreated: number };
type Summary = {
  id: string;
  kind: PersonKind;
  status: string;
  fileName: string;
  sheetName: string;
  totalRows: number;
  counts: Record<ImportOutcome, number>;
  columnMapping: { fields: Record<string, { col: number; letter: string; header: string }>; ignored: Array<{ letter: string; header: string }>; headerRow: number; blankRows: number };
  newUnits: Array<{ name: string; rows: number }>;
  newUnitsConfirmed: boolean;
  expiresAt: string;
  unresolved: { possibleDuplicates: number; conflicts: number };
  blockers: string[];
  canCommit: boolean;
  commitSummary?: CommitSummary | null;
  commitSummaryMissing?: boolean;
};
const RECONCILE_BACKOFF_MS = [1500, 3000, 4500] as const;
type PreviewPage = { summary: Summary; rows: Row[]; total: number; page: number; pageCount: number };
type UploadResult =
  | { status: "PREVIEW"; batchId: string }
  | { status: "NEEDS_SHEET"; sheets: string[] }
  | { status: "NEEDS_MAPPING"; sheetName: string; headerRow: number; headers: Array<{ col: number; letter: string; text: string }>; mapping: Partial<Record<ImportField, number>>; ambiguous: Partial<Record<ImportField, number[]>>; fields: ImportField[] };

const MAX_BYTES = clientUploadMaxBytes();
const MAX_LABEL = uploadLimitLabel(MAX_BYTES);
const OUTCOME_ORDER: ImportOutcome[] = ["NEW", "CHANGED", "SAME", "DUPLICATE_IN_FILE", "CONFLICT", "POSSIBLE_DUPLICATE", "ERROR"];
const OUTCOME_TONE: Record<ImportOutcome, "success" | "gold" | "neutral" | "danger" | "warning"> = {
  NEW: "success",
  CHANGED: "gold",
  SAME: "neutral",
  DUPLICATE_IN_FILE: "danger",
  CONFLICT: "danger",
  POSSIBLE_DUPLICATE: "warning",
  ERROR: "danger",
};
const OUTCOME_HINT: Record<ImportOutcome, string> = {
  NEW: "Akan ditambahkan",
  CHANGED: "Akan diperbarui",
  SAME: "Tidak ada perubahan",
  DUPLICATE_IN_FILE: "Perbaiki di berkas",
  CONFLICT: "Perlu keputusan / perbaikan",
  POSSIBLE_DUPLICATE: "Perlu keputusan",
  ERROR: "Perbaiki di berkas",
};
const CHANGE_LABEL: Record<string, string> = { name: "Nama", positionTitle: "Jabatan", unit: "Unit Kerja", institution: "Instansi", rank: "Golongan", positionLevel: "Tingkat jabatan" };
const fmt = new Intl.NumberFormat("id-ID");
const timeFmt = new Intl.DateTimeFormat("id-ID", { timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit" });

function Steps({ current }: { current: number }) {
  const steps = ["Unggah berkas", "Periksa kolom", "Validasi & pratinjau", "Selesai"];
  return (
    <ol className="grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="Langkah impor">
      {steps.map((s, i) => {
        const state = i < current ? "done" : i === current ? "current" : "todo";
        return (
          <li
            key={s}
            aria-current={state === "current" ? "step" : undefined}
            className={cn(
              "flex items-center gap-2.5 rounded-[12px] border px-3 py-2.5 text-[12.5px] font-medium",
              state === "current" ? "border-accent/60 bg-accent-soft text-accent-soft-fg shadow-[0_0_0_3px_var(--focus-glow)]" : state === "done" ? "border-success/30 bg-surface/60 text-fg" : "border-glass-line bg-surface/40 text-fg-muted",
            )}
          >
            <span className={cn("tabular flex size-6 shrink-0 items-center justify-center rounded-[8px] border text-[11.5px]", state === "done" ? "border-success/40 text-success" : "border-accent/45 text-accent-fg")}>
              {state === "done" ? <CircleCheck className="size-3.5" aria-hidden="true" /> : i + 1}
            </span>
            {s}
          </li>
        );
      })}
    </ol>
  );
}

function Msg({ m }: { m: Message }) {
  const Icon = m.level === "error" ? CircleAlert : m.level === "warning" ? TriangleAlert : Info;
  return (
    <li className={cn("flex gap-1.5", m.level === "error" ? "text-danger" : m.level === "warning" ? "text-warning" : "text-fg-muted")}>
      <Icon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span>{m.text}</span>
    </li>
  );
}

export function ImportWizard({ initialKind }: { initialKind: PersonKind }) {
  const { csrfToken } = useAdmin();
  const api = useAdminApi();
  const router = useRouter();
  const [kind, setKind] = React.useState<PersonKind>(initialKind);
  const [step, setStep] = React.useState<"upload" | "sheet" | "mapping" | "preview" | "done">("upload");
  const [file, setFile] = React.useState<File | null>(null);
  const [dragOver, setDragOver] = React.useState(false);
  const [uploading, setUploading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [sheetChoice, setSheetChoice] = React.useState<{ sheets: string[]; chosen: string } | null>(null);
  const [mappingNeed, setMappingNeed] = React.useState<Extract<UploadResult, { status: "NEEDS_MAPPING" }> | null>(null);
  const [mapping, setMapping] = React.useState<Partial<Record<ImportField, number>>>({});
  const [batchId, setBatchId] = React.useState<string | null>(null);
  const [preview, setPreview] = React.useState<PreviewPage | null>(null);
  const [filter, setFilter] = React.useState<ImportOutcome | "PROBLEMS" | null>(null);
  const [page, setPage] = React.useState(1);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [commitError, setCommitError] = React.useState<string | null>(null);
  const [commitUncertain, setCommitUncertain] = React.useState(false);
  const [unitsOptimistic, setUnitsOptimistic] = React.useState<boolean | null>(null);
  const [result, setResult] = React.useState<null | CommitSummary>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const headingRef = React.useRef<HTMLHeadingElement>(null);
  const mountedRef = React.useRef(true);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const internal = kind === "INTERNAL";
  const dbLabel = internal ? "Database Pegawai" : "Database Eksternal";
  const dbHref = internal ? "/pegawai" : "/eksternal";

  React.useEffect(() => {
    headingRef.current?.focus();
  }, [step]);

  const loadPreview = React.useCallback(
    async (id: string, f: ImportOutcome | "PROBLEMS" | null, p: number) => {
      const params = new URLSearchParams({ page: String(p) });
      if (f) params.set("outcome", f);
      const res = await api<PreviewPage>(`/api/admin/master/import/${id}?${params.toString()}`);
      if (res.ok) setPreview(res.data);
      else setError(res.message);
    },
    [api],
  );

  function pick(f: File | null) {
    setError(null);
    if (!f) return;
    if (!/\.xlsx$/i.test(f.name)) return setError("Hanya berkas Excel .xlsx yang diterima.");
    if (f.size > MAX_BYTES) return setError(`Ukuran berkas melebihi batas ${MAX_LABEL}.`);
    if (f.size === 0) return setError("Berkas kosong.");
    setFile(f);
  }

  async function upload(opts: { sheet?: string; mapping?: Partial<Record<ImportField, number>> } = {}) {
    if (!file) return;
    setUploading(true);
    setError(null);
    const params = new URLSearchParams({ kind });
    if (opts.sheet) params.set("sheet", opts.sheet);
    if (opts.mapping && Object.keys(opts.mapping).length) params.set("mapping", JSON.stringify(opts.mapping));
    let res: Response;
    try {
      res = await fetch(`/api/admin/master/import?${params.toString()}`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "X-CSRF-Token": csrfToken, "X-File-Name": encodeURIComponent(file.name), "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
        body: file,
      });
    } catch {
      setUploading(false);
      return setError("Tidak dapat terhubung ke server. Periksa koneksi lalu coba lagi.");
    }
    if (res.status === 401) {
      router.replace("/masuk?alasan=sesi-berakhir");
      return;
    }
    const json = (await res.json().catch(() => null)) as UploadResult | { error?: { message?: string } } | null;
    setUploading(false);
    if (!res.ok || !json || !("status" in json)) {
      return setError((json as { error?: { message?: string } } | null)?.error?.message ?? "Berkas gagal diproses.");
    }
    if (json.status === "NEEDS_SHEET") {
      setSheetChoice({ sheets: json.sheets, chosen: json.sheets[0] ?? "" });
      setStep("sheet");
    } else if (json.status === "NEEDS_MAPPING") {
      setMappingNeed(json);
      setMapping(json.mapping);
      setStep("mapping");
    } else {
      setBatchId(json.batchId);
      setFilter(null);
      setPage(1);
      await loadPreview(json.batchId, null, 1);
      setStep("preview");
    }
  }

  async function act(label: string, body: Record<string, unknown>) {
    if (!batchId) return false;
    setBusy(label);
    setError(null);
    const res = await api(`/api/admin/master/import/${batchId}`, { method: "POST", body });
    setBusy(null);
    if (!res.ok) {
      setError(res.message);
      await loadPreview(batchId, filter, page);
      return false;
    }
    await loadPreview(batchId, filter, page);
    return true;
  }

  const applyReconciledPreview = React.useCallback(
    (data: PreviewPage): "committed" | "terminal" | "preview" => {
      const sum = data.summary;
      if (sum.status === "COMMITTED") {
        if (sum.commitSummary && !sum.commitSummaryMissing) {
          setConfirmOpen(false);
          setCommitError(null);
          setCommitUncertain(false);
          setResult(sum.commitSummary);
          setStep("done");
          router.refresh();
          return "committed";
        }
        setPreview(data);
        setCommitUncertain(false);
        setCommitError(
          "Impor tercatat sudah tersimpan di server, tetapi ringkasan hasil tidak dapat diverifikasi. Periksa daftar master secara langsung sebelum melakukan impor ulang.",
        );
        return "terminal";
      }
      setPreview(data);
      if (sum.status === "EXPIRED") {
        setCommitUncertain(false);
        setCommitError("Pratinjau sudah kedaluwarsa. Unggah ulang berkas.");
        return "terminal";
      }
      if (sum.status === "ABANDONED") {
        setCommitUncertain(false);
        setCommitError("Pratinjau ini telah dibatalkan.");
        return "terminal";
      }
      return "preview";
    },
    [router],
  );

  /**
   * M9.3B.2-R1 (OPT-5): rekonsiliasi status read-only terbatas (maks. 3 kali GET, tanpa retry POST otomatis)
   * ketika jawaban commit terputus di jaringan/gateway (status 0 atau >= 500).
   */
  const reconcileCommitStatus = React.useCallback(
    async (id: string, maxAttempts: number) => {
      setBusy("reconcile");
      let sawPreview = false;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        if (attempt > 0) {
          const delay = RECONCILE_BACKOFF_MS[Math.min(attempt - 1, RECONCILE_BACKOFF_MS.length - 1)]!;
          await new Promise((resolve) => setTimeout(resolve, delay));
          if (!mountedRef.current) return;
        }
        const check = await api<PreviewPage>(`/api/admin/master/import/${id}?page=1`);
        if (!mountedRef.current) return;
        if (check.ok) {
          const outcome = applyReconciledPreview(check.data);
          if (outcome === "committed" || outcome === "terminal") {
            setBusy(null);
            return;
          }
          sawPreview = true;
        } else if (check.status === 401) {
          setBusy(null);
          return;
        } else if (check.status >= 400 && check.status < 500) {
          setCommitUncertain(false);
          setCommitError(check.message);
          setBusy(null);
          return;
        }
      }
      setBusy(null);
      setCommitUncertain(true);
      setCommitError(
        sawPreview
          ? "Koneksi terputus sebelum jawaban server diterima. Status saat ini masih pratinjau — transaksi sebelumnya mungkin masih berjalan atau batal. Gunakan tombol Periksa status terlebih dahulu sebelum mencoba simpan ulang."
          : "Tidak dapat memastikan status penyimpanan karena gangguan koneksi. Gunakan tombol Periksa status atau periksa daftar master sebelum mencoba lagi.",
      );
    },
    [api, applyReconciledPreview],
  );

  async function commit() {
    if (!batchId) return;
    setBusy("commit");
    setCommitError(null);
    setCommitUncertain(false);
    const res = await api<{ summary: CommitSummary; replayed?: boolean }>(`/api/admin/master/import/${batchId}`, { method: "POST", body: { action: "commit" } });
    if (!mountedRef.current) return;
    if (!res.ok) {
      if (res.status === 0 || res.status >= 500) {
        setCommitError("Koneksi terputus saat menyimpan. Memeriksa status di server tanpa mengirim ulang…");
        await reconcileCommitStatus(batchId, 3);
        return;
      }
      setBusy(null);
      setCommitError(res.message);
      await loadPreview(batchId, filter, page);
      return;
    }
    setBusy(null);
    setConfirmOpen(false);
    setCommitUncertain(false);
    setResult(res.data.summary);
    setStep("done");
    router.refresh();
  }

  async function abandon() {
    if (batchId) await api(`/api/admin/master/import/${batchId}`, { method: "POST", body: { action: "abandon" } });
    reset();
  }

  function reset() {
    setStep("upload");
    setFile(null);
    setBatchId(null);
    setPreview(null);
    setResult(null);
    setError(null);
    setCommitError(null);
    setCommitUncertain(false);
    setMappingNeed(null);
    setSheetChoice(null);
  }

  const stepIndex = step === "upload" ? 0 : step === "sheet" || step === "mapping" ? 1 : step === "preview" ? 2 : 3;
  const s = preview?.summary;

  return (
    <div className="flex flex-col gap-6">
      <section className="glass relative overflow-hidden rounded-[var(--radius-panel)] px-6 py-6 sm:px-8">
        <div aria-hidden="true" className="pointer-events-none absolute inset-0">
          <div className="grid-pattern absolute inset-0 [mask-image:linear-gradient(90deg,transparent_45%,#000_100%)]" />
          <div className="hairline-gold absolute inset-x-8 bottom-0 h-px" />
        </div>
        <div className="relative flex flex-col gap-4">
          <Link href={dbHref} className="inline-flex w-fit items-center gap-1.5 rounded-[6px] text-[12.5px] font-medium text-fg-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-focus">
            <ArrowLeft className="size-3.5" aria-hidden="true" /> Kembali ke {dbLabel}
          </Link>
          <div className="flex flex-col gap-1.5">
            <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-accent-fg">Impor Excel</p>
            <h1 ref={headingRef} tabIndex={-1} className="text-[26px] font-semibold leading-tight tracking-[-0.025em] text-fg focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-focus">
              Impor {dbLabel}
            </h1>
            <p className="max-w-3xl text-sm text-fg-muted">
              Berkas diperiksa dahulu tanpa mengubah data. Impor ditahan seluruhnya bila masih ada GALAT, KONFLIK, atau GANDA DALAM BERKAS. Data yang tidak tercantum di berkas tidak dinonaktifkan.
            </p>
          </div>
          <Steps current={stepIndex} />
        </div>
      </section>

      {error ? (
        <div role="alert" className="flex items-start gap-2.5 rounded-[12px] border border-danger/30 bg-danger-soft px-4 py-3 text-[13px] text-danger" data-testid="import-error">
          <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      ) : null}

      {step === "upload" ? (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
          <section className="glass rounded-[var(--radius-card)] p-5 sm:p-6" aria-labelledby="pilih-berkas">
            <h2 id="pilih-berkas" className="text-[15px] font-semibold text-fg">1. Pilih jenis database dan berkas</h2>
            <div role="radiogroup" aria-label="Jenis database" className="mt-4 grid gap-3 sm:grid-cols-2">
              {(["INTERNAL", "EXTERNAL"] as const).map((k) => {
                const Icon = k === "INTERNAL" ? Users : Building2;
                const checked = kind === k;
                return (
                  <button
                    key={k}
                    type="button"
                    role="radio"
                    aria-checked={checked}
                    onClick={() => setKind(k)}
                    className={cn(
                      "flex items-start gap-3 rounded-[12px] border p-3.5 text-left transition-[border-color,box-shadow] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus",
                      checked ? "border-accent bg-accent-soft/60 shadow-[0_0_0_3px_var(--focus-glow)]" : "border-line-input/60 bg-surface/60 hover:border-accent/70",
                    )}
                  >
                    <Icon className={cn("mt-0.5 size-4 shrink-0", checked ? "text-accent-fg" : "text-fg-muted")} aria-hidden="true" />
                    <span>
                      <span className="block text-[13.5px] font-medium text-fg">{k === "INTERNAL" ? "Database Pegawai" : "Database Eksternal"}</span>
                      <span className="block text-[12px] text-fg-muted">{TEMPLATE_COLUMNS[k].map((f) => FIELD_LABEL[f]).join(" · ")}</span>
                    </span>
                  </button>
                );
              })}
            </div>

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                pick(e.dataTransfer.files[0] ?? null);
              }}
              className={cn(
                "relative mt-5 flex flex-col items-center gap-3 overflow-hidden rounded-[16px] border border-dashed px-6 py-10 text-center transition-colors",
                dragOver ? "border-accent bg-accent-soft/50" : "border-line-input/70 bg-surface/40",
              )}
            >
              <div aria-hidden="true" className="grid-pattern pointer-events-none absolute inset-0 [mask-image:radial-gradient(ellipse_50%_70%_at_50%_40%,#000,transparent_75%)]" />
              <span aria-hidden="true" className="relative flex size-12 items-center justify-center rounded-[14px] border border-accent/45 bg-surface text-accent-fg shadow-[0_0_0_6px_var(--focus-glow)]">
                <FileSpreadsheet className="size-5" strokeWidth={1.6} />
              </span>
              {file ? (
                <p className="relative text-[13.5px] text-fg">
                  <span className="font-medium">{file.name}</span> <span className="tabular text-fg-muted">({fmt.format(Math.ceil(file.size / 1024))} KB)</span>
                </p>
              ) : (
                <p className="relative text-[13.5px] text-fg">Seret berkas .xlsx ke sini, atau pilih dari perangkat.</p>
              )}
              <p className="relative text-[12px] text-fg-muted">Maksimal {MAX_LABEL} dan 10.000 baris data. Berkas asli tidak diubah.</p>
              <input ref={inputRef} type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="sr-only" id="berkas-impor" onChange={(e) => pick(e.target.files?.[0] ?? null)} data-testid="import-file" />
              <div className="relative flex flex-wrap justify-center gap-2">
                <label htmlFor="berkas-impor" className={cn(buttonVariants({ variant: "secondary", size: "sm" }), "cursor-pointer focus-within:outline-2 focus-within:outline-focus")}>
                  <Upload aria-hidden="true" /> {file ? "Ganti berkas" : "Pilih berkas"}
                </label>
                {file ? (
                  <Button variant="ghost" size="sm" onClick={() => setFile(null)}>
                    <X aria-hidden="true" /> Hapus
                  </Button>
                ) : null}
              </div>
            </div>
            <div className="mt-5 flex justify-end">
              <Button onClick={() => upload()} disabled={!file} loading={uploading} loadingLabel="Memeriksa berkas…" data-testid="import-upload">
                Periksa berkas <ArrowRight aria-hidden="true" />
              </Button>
            </div>
          </section>

          <aside className="glass flex flex-col gap-4 rounded-[var(--radius-card)] p-5 sm:p-6" aria-labelledby="ketentuan">
            <h2 id="ketentuan" className="text-[15px] font-semibold text-fg">Ketentuan berkas</h2>
            <ul className="flex flex-col gap-2.5 text-[13px] text-fg-muted">
              <li className="flex gap-2"><ListChecks className="mt-0.5 size-4 shrink-0 text-accent-fg" aria-hidden="true" />Kolom: {TEMPLATE_COLUMNS[kind].map((f) => FIELD_LABEL[f]).join(", ")}. Urutan bebas; kolom No. diabaikan.</li>
              <li className="flex gap-2"><ListChecks className="mt-0.5 size-4 shrink-0 text-accent-fg" aria-hidden="true" />NIP diketik sebagai teks, angka saja (6–32 digit; tidak harus 18). NIP berformat angka/notasi ilmiah ditolak — digit tidak pernah ditebak.</li>
              <li className="flex gap-2"><ListChecks className="mt-0.5 size-4 shrink-0 text-accent-fg" aria-hidden="true" />Golongan PNS (III/a) atau PPPK (IX atau 9). Kosong bila tidak ada.</li>
              <li className="flex gap-2"><ListChecks className="mt-0.5 size-4 shrink-0 text-accent-fg" aria-hidden="true" />Tanpa rumus. Sel berisi rumus ditolak.</li>
            </ul>
            <a href={`/api/admin/master/template?kind=${kind}`} download className={cn(buttonVariants({ variant: "secondary", size: "sm" }), "w-full")}>
              <Download aria-hidden="true" /> Unduh Template {internal ? "Pegawai" : "Eksternal"}
            </a>
          </aside>
        </div>
      ) : null}

      {step === "sheet" && sheetChoice ? (
        <section className="glass rounded-[var(--radius-card)] p-5 sm:p-6" aria-labelledby="pilih-sheet">
          <h2 id="pilih-sheet" className="text-[15px] font-semibold text-fg">2. Pilih sheet</h2>
          <p className="mt-1 text-[13px] text-fg-muted">Lebih dari satu sheet memiliki judul kolom yang dikenali. Pilih sheet yang berisi data.</p>
          <fieldset className="mt-4 flex flex-col gap-2">
            <legend className="sr-only">Sheet</legend>
            {sheetChoice.sheets.map((name) => (
              <label key={name} className="flex items-center gap-2.5 rounded-[10px] border border-glass-line bg-surface/60 px-3 py-2.5 text-[13.5px] text-fg">
                <input type="radio" name="sheet" checked={sheetChoice.chosen === name} onChange={() => setSheetChoice({ ...sheetChoice, chosen: name })} className="size-4 accent-[var(--accent)]" />
                {name}
              </label>
            ))}
          </fieldset>
          <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="secondary" size="sm" onClick={reset}>Batal</Button>
            <Button size="sm" loading={uploading} onClick={() => upload({ sheet: sheetChoice.chosen })}>Lanjutkan <ArrowRight aria-hidden="true" /></Button>
          </div>
        </section>
      ) : null}

      {step === "mapping" && mappingNeed ? (
        <section className="glass rounded-[var(--radius-card)] p-5 sm:p-6" aria-labelledby="pemetaan">
          <h2 id="pemetaan" className="text-[15px] font-semibold text-fg">2. Konfirmasi pemetaan kolom</h2>
          <p className="mt-1 text-[13px] text-fg-muted">
            Sheet <strong className="text-fg">{mappingNeed.sheetName}</strong>, judul kolom di baris {mappingNeed.headerRow}. Beberapa kolom ambigu atau tidak ditemukan — pilih kolom yang sesuai.
          </p>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            {mappingNeed.fields.map((f) => {
              const amb = mappingNeed.ambiguous[f];
              const id = `map-${f}`;
              return (
                <div key={f} className="flex flex-col gap-1.5">
                  <label htmlFor={id} className="text-[13px] font-medium text-fg">
                    {FIELD_LABEL[f]} {amb ? <Badge tone="warning">ambigu</Badge> : mapping[f] === undefined ? <Badge tone="danger">tidak ditemukan</Badge> : null}
                  </label>
                  <Select id={id} value={mapping[f] === undefined ? "" : String(mapping[f])} onChange={(e) => setMapping({ ...mapping, [f]: e.target.value ? Number(e.target.value) : undefined })}>
                    <option value="">— Pilih kolom —</option>
                    {mappingNeed.headers.map((h) => (
                      <option key={h.col} value={h.col}>
                        Kolom {h.letter}: {h.text}
                      </option>
                    ))}
                  </Select>
                </div>
              );
            })}
          </div>
          <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="secondary" size="sm" onClick={reset}>Batal</Button>
            <Button size="sm" loading={uploading} disabled={mappingNeed.fields.some((f) => mapping[f] === undefined)} onClick={() => upload({ sheet: mappingNeed.sheetName, mapping })}>
              Gunakan pemetaan ini <ArrowRight aria-hidden="true" />
            </Button>
          </div>
        </section>
      ) : null}

      {step === "preview" && preview && s ? (
        <>
          <section className="glass rounded-[var(--radius-card)] p-5 sm:p-6" aria-labelledby="ringkasan">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <h2 id="ringkasan" className="text-[15px] font-semibold text-fg">3. Validasi & pratinjau</h2>
                <p className="mt-1 text-[13px] text-fg-muted">
                  <span className="font-medium text-fg">{s.fileName}</span> · sheet {s.sheetName} · {fmt.format(s.totalRows)} baris data
                  {s.columnMapping.blankRows ? ` · ${fmt.format(s.columnMapping.blankRows)} baris kosong diabaikan` : ""} · pratinjau berlaku sampai {timeFmt.format(new Date(s.expiresAt))} WIB
                </p>
              </div>
              <Badge tone={s.canCommit ? "success" : "danger"} dot data-testid="import-readiness">
                {s.canCommit ? "Siap disimpan" : "Impor ditahan"}
              </Badge>
            </div>
            <dl className="mt-4 flex flex-wrap gap-x-5 gap-y-1.5 text-[12.5px]">
              {Object.entries(s.columnMapping.fields).map(([f, m]) => (
                <div key={f} className="flex gap-1.5">
                  <dt className="text-fg-muted">{FIELD_LABEL[f as ImportField]}</dt>
                  <dd className="text-fg">← kolom {m.letter} “{m.header}”</dd>
                </div>
              ))}
              {s.columnMapping.ignored.length ? (
                <div className="flex gap-1.5">
                  <dt className="text-fg-muted">Diabaikan</dt>
                  <dd className="text-fg">{s.columnMapping.ignored.map((c) => `kolom ${c.letter} “${c.header}”`).join(", ")}</dd>
                </div>
              ) : null}
            </dl>
            <div className="mt-5 grid grid-cols-2 gap-2.5 sm:grid-cols-4 xl:grid-cols-7" role="group" aria-label="Filter kategori">
              {OUTCOME_ORDER.map((o) => {
                const active = filter === o;
                return (
                  <button
                    key={o}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      const next = active ? null : o;
                      setFilter(next);
                      setPage(1);
                      void loadPreview(s.id, next, 1);
                    }}
                    className={cn(
                      "flex flex-col items-start gap-1 rounded-[12px] border px-3 py-2.5 text-left transition-[border-color,box-shadow] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus",
                      active ? "border-accent bg-accent-soft/60 shadow-[0_0_0_3px_var(--focus-glow)]" : "border-glass-line bg-surface/60 hover:border-accent/60",
                    )}
                    data-testid={`count-${o}`}
                  >
                    <Badge tone={OUTCOME_TONE[o]}>{OUTCOME_LABEL[o]}</Badge>
                    <span className="tabular text-[20px] font-semibold leading-none text-fg">{fmt.format(s.counts[o] ?? 0)}</span>
                    <span className="text-[11px] text-fg-muted">{OUTCOME_HINT[o]}</span>
                  </button>
                );
              })}
            </div>
          </section>

          {s.blockers.length ? (
            <section role="alert" className="rounded-[var(--radius-card)] border border-danger/30 bg-danger-soft/70 p-4 sm:p-5" data-testid="import-blockers">
              <p className="flex items-center gap-2 text-[13.5px] font-semibold text-danger">
                <ShieldAlert className="size-4" aria-hidden="true" /> Impor ditahan — tidak ada data yang disimpan sampai semua masalah selesai
              </p>
              <ul className="mt-2 list-disc pl-6 text-[13px] text-fg">
                {s.blockers.map((b) => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
              {s.counts.ERROR + s.counts.DUPLICATE_IN_FILE > 0 ? (
                <Button className="mt-3" size="sm" variant="secondary" onClick={() => { setFilter("PROBLEMS"); setPage(1); void loadPreview(s.id, "PROBLEMS", 1); }}>
                  Tampilkan baris bermasalah
                </Button>
              ) : null}
            </section>
          ) : (
            <section role="status" className="flex items-center gap-2 rounded-[var(--radius-card)] border border-success/30 bg-success/10 px-4 py-3 text-[13.5px] text-fg">
              <CheckCircle2 className="size-4 text-success" aria-hidden="true" /> Semua baris valid dan keputusan lengkap. Periksa pratinjau lalu konfirmasi penyimpanan.
            </section>
          )}

          {s.newUnits.length ? (
            <section className="glass rounded-[var(--radius-card)] p-5" aria-labelledby="unit-baru">
              <h3 id="unit-baru" className="text-[14px] font-semibold text-fg">Unit kerja baru ({fmt.format(s.newUnits.length)})</h3>
              <p className="mt-1 text-[13px] text-fg-muted">Nilai Unit Kerja berikut belum ada di Referensi Unit Kerja. Nama ditambahkan persis seperti di berkas setelah dikonfirmasi.</p>
              <ul className="mt-3 max-h-48 overflow-y-auto rounded-[10px] border border-glass-line bg-surface/50 text-[13px]">
                {s.newUnits.map((u) => (
                  <li key={u.name} className="flex justify-between gap-3 border-b border-glass-line px-3 py-2 last:border-0">
                    <span className="text-fg">{u.name}</span>
                    <span className="tabular shrink-0 text-fg-muted">{fmt.format(u.rows)} baris</span>
                  </li>
                ))}
              </ul>
              <label className="mt-3 flex items-start gap-2.5 text-[13px] text-fg">
                <input
                  type="checkbox"
                  checked={unitsOptimistic ?? s.newUnitsConfirmed}
                  disabled={busy === "units"}
                  onChange={(e) => {
                    const v = e.target.checked;
                    setUnitsOptimistic(v);
                    void act("units", { action: "confirmUnits", confirmed: v }).finally(() => setUnitsOptimistic(null));
                  }} className="mt-0.5 size-4 accent-[var(--accent)]" data-testid="confirm-units" />
                <span>Saya konfirmasi {fmt.format(s.newUnits.length)} unit kerja di atas ditambahkan ke referensi.</span>
              </label>
            </section>
          ) : null}

          <section className="glass overflow-hidden rounded-[var(--radius-card)]" aria-labelledby="baris-pratinjau">
            <div className="flex flex-col gap-2 border-b border-glass-line px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
              <h3 id="baris-pratinjau" className="text-[14px] font-semibold text-fg">
                Baris {filter ? (filter === "PROBLEMS" ? "bermasalah" : OUTCOME_LABEL[filter]) : "(semua)"} <span className="tabular font-normal text-fg-muted">· {fmt.format(preview.total)}</span>
              </h3>
              <div className="flex flex-wrap gap-2">
                {s.unresolved.possibleDuplicates > 0 ? (
                  <Button size="sm" variant="secondary" loading={busy === "identical"} onClick={() => void act("identical", { action: "resolveIdentical" })}>
                    Cocokkan semua yang identik
                  </Button>
                ) : null}
                {filter ? (
                  <Button size="sm" variant="ghost" onClick={() => { setFilter(null); setPage(1); void loadPreview(s.id, null, 1); }}>
                    Tampilkan semua
                  </Button>
                ) : null}
              </div>
            </div>
            <div className="relative overflow-x-auto">
              <table className="w-full min-w-[980px] text-left text-[13px]" data-testid="preview-table">
                <caption className="sr-only">Pratinjau baris impor</caption>
                <thead className="bg-surface-muted/70 text-[11.5px] uppercase tracking-[0.06em] text-fg-muted">
                  <tr>
                    <th scope="col" className="w-16 px-4 py-2.5 font-semibold">Baris</th>
                    <th scope="col" className="px-4 py-2.5 font-semibold">Kategori</th>
                    <th scope="col" className="px-4 py-2.5 font-semibold">Nama</th>
                    <th scope="col" className="px-4 py-2.5 font-semibold">NIP</th>
                    <th scope="col" className="px-4 py-2.5 font-semibold">Jabatan · {internal ? "Unit Kerja" : "Instansi"}</th>
                    <th scope="col" className="px-4 py-2.5 font-semibold">Gol.</th>
                    <th scope="col" className="w-[34%] px-4 py-2.5 font-semibold">Keterangan</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-glass-line">
                  {preview.rows.map((r) => {
                    const v = r.value;
                    return (
                      <tr key={r.rowNumber} className="bg-surface/35 align-top" data-testid={`row-${r.rowNumber}`}>
                        <td className="tabular px-4 py-3 text-fg-muted">{r.rowNumber}</td>
                        <td className="px-4 py-3">
                          <Badge tone={OUTCOME_TONE[r.outcome]}>{OUTCOME_LABEL[r.outcome]}</Badge>
                        </td>
                        <td className="px-4 py-3 font-medium text-fg">{v?.name ?? r.raw.name ?? "-"}</td>
                        <td className="tabular whitespace-nowrap px-4 py-3 text-fg">{(v ? v.nip : r.raw.nip) || "-"}</td>
                        <td className="px-4 py-3 text-fg">
                          <span className="block">{v?.positionTitle ?? r.raw.position ?? "-"}</span>
                          <span className="block text-[12px] text-fg-muted">{internal ? (v?.unitName ?? r.raw.unit) : (v?.institution ?? r.raw.institution)}</span>
                        </td>
                        <td className="tabular whitespace-nowrap px-4 py-3 text-fg">{v ? (v.rankGrade ? (v.rankScheme === "PPPK" ? `PPPK ${v.rankGrade}` : v.rankGrade) : "-") : r.raw.rank || "-"}</td>
                        <td className="px-4 py-3">
                          {r.changes.length ? (
                            <ul className="mb-1.5 flex flex-col gap-0.5 text-[12.5px]">
                              {r.changes.map((c) => (
                                <li key={c.field} className="text-fg">
                                  <span className="text-fg-muted">{CHANGE_LABEL[c.field] ?? c.field}: </span>
                                  <del className="text-fg-muted decoration-danger/60">{c.before}</del> → <ins className="font-medium text-fg no-underline">{c.after}</ins>
                                </li>
                              ))}
                            </ul>
                          ) : null}
                          <ul className="flex flex-col gap-1 text-[12.5px]">
                            {r.messages.map((m, i) => (
                              <Msg key={i} m={m} />
                            ))}
                          </ul>
                          {r.outcome === "POSSIBLE_DUPLICATE" ? (
                            <fieldset className="mt-2 flex flex-col gap-1.5 rounded-[10px] border border-warning/35 bg-warning/5 p-2.5">
                              <legend className="px-1 text-[12px] font-medium text-fg">Keputusan admin</legend>
                              {r.candidates.map((c) => (
                                <label key={c.id} className="flex items-start gap-2 text-[12.5px] text-fg">
                                  <input
                                    type="radio"
                                    name={`res-${r.rowNumber}`}
                                    checked={r.resolution === "MATCH_EXISTING" && r.resolutionPersonId === c.id}
                                    onChange={() => void act(`row-${r.rowNumber}`, { action: "resolve", rowNumber: r.rowNumber, resolution: "MATCH_EXISTING", personId: c.id })}
                                    className="mt-0.5 size-4 accent-[var(--accent)]"
                                  />
                                  <span>
                                    Cocokkan dengan <strong>{c.name}</strong> · {c.positionTitle} · {c.unitOrInstitution}
                                    {c.nip ? ` · NIP ${c.nip}` : ""} {c.exact ? <Badge tone="info">identik</Badge> : null}
                                  </span>
                                </label>
                              ))}
                              <label className="flex items-start gap-2 text-[12.5px] text-fg">
                                <input
                                  type="radio"
                                  name={`res-${r.rowNumber}`}
                                  checked={r.resolution === "CREATE_NEW"}
                                  onChange={() => void act(`row-${r.rowNumber}`, { action: "resolve", rowNumber: r.rowNumber, resolution: "CREATE_NEW" })}
                                  className="mt-0.5 size-4 accent-[var(--accent)]"
                                />
                                <span>Buat identitas baru (orang berbeda)</span>
                              </label>
                            </fieldset>
                          ) : null}
                          {r.outcome === "CONFLICT" && r.conflictType === "NAME_MISMATCH" ? (
                            <div className="mt-2 flex flex-wrap items-center gap-2">
                              {r.resolution === "MATCH_EXISTING" ? (
                                <>
                                  <Badge tone="gold">Diputuskan: perbarui sesuai berkas</Badge>
                                  <Button size="sm" variant="ghost" onClick={() => void act(`row-${r.rowNumber}`, { action: "resolve", rowNumber: r.rowNumber, resolution: null })}>
                                    Batalkan keputusan
                                  </Button>
                                </>
                              ) : (
                                <Button size="sm" variant="secondary" loading={busy === `row-${r.rowNumber}`} onClick={() => void act(`row-${r.rowNumber}`, { action: "resolve", rowNumber: r.rowNumber, resolution: "MATCH_EXISTING" })}>
                                  Benar orang yang sama — perbarui sesuai berkas
                                </Button>
                              )}
                            </div>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {preview.pageCount > 1 ? (
              <nav aria-label="Paginasi pratinjau" className="flex items-center justify-end gap-2 border-t border-glass-line px-4 py-3">
                <Button size="sm" variant="secondary" aria-label="Halaman sebelumnya" disabled={preview.page <= 1} onClick={() => { const p = preview.page - 1; setPage(p); void loadPreview(s.id, filter, p); }}>
                  <ArrowLeft aria-hidden="true" />
                </Button>
                <span className="tabular text-[12.5px] text-fg">{preview.page} / {preview.pageCount}</span>
                <Button size="sm" variant="secondary" aria-label="Halaman berikutnya" disabled={preview.page >= preview.pageCount} onClick={() => { const p = preview.page + 1; setPage(p); void loadPreview(s.id, filter, p); }}>
                  <ArrowRight aria-hidden="true" />
                </Button>
              </nav>
            ) : null}
          </section>

          {commitUncertain && batchId ? (
            <section role="status" className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-warning/40 bg-warning/10 p-4 sm:flex-row sm:items-center sm:justify-between" data-testid="import-uncertain">
              <div className="flex items-start gap-2.5 text-[13px] text-fg">
                <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
                <span>{commitError ?? "Status penyimpanan belum dapat dipastikan. Periksa status terlebih dahulu sebelum mencoba simpan ulang."}</span>
              </div>
              <Button
                size="sm"
                variant="secondary"
                loading={busy === "reconcile"}
                loadingLabel="Memeriksa status…"
                onClick={() => void reconcileCommitStatus(batchId, 1)}
                data-testid="import-check-status"
              >
                Periksa status
              </Button>
            </section>
          ) : null}

          <div className="glass sticky bottom-3 z-10 flex flex-col gap-2 rounded-[var(--radius-card)] p-3 sm:flex-row sm:items-center sm:justify-between sm:p-4">
            <p className="px-1 text-[12.5px] text-fg-muted">
              {s.canCommit
                ? `BARU ${fmt.format(s.counts.NEW)} · BERUBAH ${fmt.format(s.counts.CHANGED)} · SAMA ${fmt.format(s.counts.SAME)} · keputusan admin ${fmt.format(s.counts.POSSIBLE_DUPLICATE + s.counts.CONFLICT)}`
                : "Perbaiki berkas sumber lalu unggah ulang, atau selesaikan keputusan pada baris terkait."}
            </p>
            <div className="flex flex-col-reverse gap-2 sm:flex-row">
              <Button variant="ghost" size="sm" onClick={() => void abandon()}>
                <X aria-hidden="true" /> Batalkan impor
              </Button>
              <Button variant="secondary" size="sm" onClick={() => void abandon()}>
                <RotateCcw aria-hidden="true" /> Unggah ulang
              </Button>
              <Button size="sm" disabled={!s.canCommit || busy === "reconcile"} onClick={() => { setCommitError(null); setConfirmOpen(true); }} data-testid="import-commit">
                Konfirmasi & Simpan
              </Button>
            </div>
          </div>

          <ConfirmDialog
            open={confirmOpen}
            onOpenChange={setConfirmOpen}
            tone="primary"
            title="Simpan hasil impor?"
            confirmLabel={busy === "reconcile" ? "Memeriksa status…" : "Ya, simpan semua"}
            busy={busy === "commit" || busy === "reconcile"}
            error={commitError}
            onConfirm={() => void commit()}
            description={
              <span>
                Seluruh baris disimpan dalam satu transaksi ke {dbLabel}. Bila terjadi kegagalan atau data master berubah sejak pratinjau, tidak ada yang disimpan. Data yang tidak tercantum di berkas tidak diubah.
              </span>
            }
          />
        </>
      ) : null}

      {step === "done" && result ? (
        <section className="glass relative overflow-hidden rounded-[var(--radius-card)] p-6 sm:p-8" aria-labelledby="hasil" data-testid="import-result">
          <div aria-hidden="true" className="hairline-gold absolute inset-x-8 top-0 h-px" />
          <span aria-hidden="true" className="flex size-12 items-center justify-center rounded-[14px] border border-success/40 bg-success/10 text-success">
            <CheckCircle2 className="size-6" strokeWidth={1.6} />
          </span>
          <h2 id="hasil" className="mt-4 text-[18px] font-semibold text-fg">Impor berhasil disimpan</h2>
          <p className="mt-1 text-[13px] text-fg-muted">Ringkasan perubahan pada {dbLabel}. Tindakan ini tercatat di log audit.</p>
          <dl className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              ["Ditambahkan", result.created],
              ["Diperbarui", result.updated],
              ["Tidak berubah", result.unchanged],
              ["Unit kerja baru", result.unitsCreated],
            ].map(([l, n]) => (
              <div key={l as string} className="rounded-[14px] border border-glass-line bg-surface/60 px-4 py-3">
                <dt className="text-[12px] text-fg-muted">{l}</dt>
                <dd className="tabular mt-1 text-[22px] font-semibold text-fg">{fmt.format(n as number)}</dd>
              </div>
            ))}
          </dl>
          <div className="mt-6 flex flex-wrap gap-2">
            <Link href={dbHref} className={buttonVariants({ size: "sm" })}>
              Lihat {dbLabel}
            </Link>
            <Button variant="secondary" size="sm" onClick={reset}>
              Impor berkas lain
            </Button>
          </div>
        </section>
      ) : null}
    </div>
  );
}
