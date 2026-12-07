"use client";

import { ChevronLeft, ChevronRight, ClipboardCopy, Eye, Info, MoveHorizontal, Search, UserRoundSearch, Users } from "lucide-react";
import * as React from "react";
import type { ActivityMonitoring, MatrixRow, OtherRow, PersonRow, SessionSummary } from "@/modules/monitoring";
import { CELL_LABEL } from "@/modules/monitoring/client";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { cn } from "@/shared/ui/cn";
import { Modal } from "@/shared/ui/dialog";
import { EmptyState } from "@/shared/ui/empty-state";
import { Input } from "@/shared/ui/field";
import { Select } from "@/shared/ui/select";
import { useAdminApi } from "../admin-context";
import { AuxMonitoringView } from "./aux-monitoring";
import { DetailDialog } from "./detail-dialog";
import { AvailabilityBadge, CellIcon, FormLabel, FreshnessBar, Segmented, sessionTitle, hhmm, Legend, longDate, nf, pct, ProgressBar, shortDate, StaleBanner, StatusLabel, wibClock } from "./monitoring-ui";
import { useSmartPolling } from "./use-smart-polling";

type FormType = "PESERTA" | "PENGAJAR" | "UMUM" | "NARASUMBER";
type Mode = "session" | "matrix";
type Filter = "ALL" | "SUDAH" | "BELUM";


function Summary({ s, allowOther }: { s: SessionSummary; allowOther: boolean }) {
  const m = s.metrics;
  const notCounted = !s.countable;
  const reason = s.cancelled ? "Sesi dibatalkan" : notCounted ? "Sesi belum dibuka" : m.R === 0 ? "Belum ada yang terdaftar" : null;
  const tile = "flex min-w-0 flex-col gap-1 rounded-[14px] border border-glass-line bg-surface/65 px-4 py-3.5";
  return (
    <div className="flex flex-col gap-3" data-testid="session-summary">
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className={tile}>
          <dt className="text-[12px] font-medium text-fg-muted">Terdaftar</dt>
          <dd className="tabular text-[26px] font-semibold leading-none tracking-[-0.02em] text-fg" data-testid="m-R">{nf.format(m.R)}</dd>
        </div>
        <div className={tile}>
          <dt className="text-[12px] font-medium text-fg-muted">Sudah mengisi</dt>
          <dd className="tabular text-[26px] font-semibold leading-none tracking-[-0.02em] text-fg" data-testid="m-H">{nf.format(m.H)}</dd>
        </div>
        <div className={tile}>
          <dt className="text-[12px] font-medium text-fg-muted">Belum mengisi</dt>
          <dd className="tabular text-[26px] font-semibold leading-none tracking-[-0.02em] text-fg" data-testid="m-B">{m.B === null ? "—" : nf.format(m.B)}</dd>
        </div>
        <div className={cn(tile, "border-accent/40")}>
          <dt className="text-[12px] font-medium text-fg-muted">Progres</dt>
          <dd className="flex flex-col gap-2">
            <span className="tabular text-[26px] font-semibold leading-none tracking-[-0.02em] text-fg" data-testid="m-P">{pct(m.P)}</span>
            <ProgressBar value={m.P} label="Progres pengisian sesi" />
          </dd>
        </div>
      </dl>
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-fg-muted">
        {reason ? (
          <span className="inline-flex items-center gap-1.5">
            <Info className="size-3.5" aria-hidden="true" /> {reason} — indikator belum mengisi & progres ditampilkan “—”.
          </span>
        ) : null}
        {allowOther || m.A > 0 ? (
          <span data-testid="m-A">
            Tambahan (Lainnya): <span className="tabular font-medium text-fg">{nf.format(m.A)}</span> · Total catatan: <span className="tabular font-medium text-fg">{nf.format(m.T)}</span>
          </span>
        ) : (
          <span>
            Total catatan: <span className="tabular font-medium text-fg">{nf.format(m.T)}</span>
          </span>
        )}
        {m.anomaly ? <span className="text-danger">{nf.format(m.anomaly)} catatan tidak cocok dengan penyebut — perlu ditinjau</span> : null}
      </p>
    </div>
  );
}

type AuxType = "SEMINAR_KIT" | "CHECKIN";
const AUX_SHORT: Record<AuxType, string> = { SEMINAR_KIT: "Seminar Kit", CHECKIN: "Check-in" };

/** Pemilih form + tampilan aux (M6.1). Form pendukung memakai panel terpisah; pembelajaran tidak berubah. */
export function MonitoringPanel(props: { activityId: string; activityName: string; training: boolean; hasNarasumber?: boolean; allowOther: boolean; auxForms?: AuxType[] }) {
  const [aux, setAux] = React.useState<AuxType | null>(null);
  const auxForms = props.training ? (props.auxForms ?? []) : [];
  const current = aux && auxForms.includes(aux) ? aux : null;
  const selector = (learning: FormType, onLearning: (f: FormType) => void) =>
    props.training ? (
      <Segmented<string>
        label="Jenis daftar"
        value={current ?? learning}
        onChange={(v) => {
          if (v === "SEMINAR_KIT" || v === "CHECKIN") setAux(v);
          else {
            setAux(null);
            onLearning(v as FormType);
          }
        }}
        options={[{ value: "PESERTA", label: "Peserta" }, { value: "PENGAJAR", label: "Pengajar" }, ...auxForms.map((t) => ({ value: t, label: AUX_SHORT[t] }))]}
        testId="mon-form"
      />
    ) : props.hasNarasumber ? (
      <Segmented<FormType>
        label="Jenis daftar"
        value={learning}
        onChange={(v) => onLearning(v)}
        options={[{ value: "UMUM", label: "Peserta" }, { value: "NARASUMBER", label: "Narasumber" }]}
        testId="mon-form"
      />
    ) : null;
  if (current) return <AuxMonitoringView key={current} activityId={props.activityId} formType={current} selector={selector("PESERTA", () => undefined)} />;
  return <LearningMonitoring {...props} selector={selector} />;
}

function LearningMonitoring({ activityId, activityName, training, hasNarasumber = false, allowOther, selector }: { activityId: string; activityName: string; training: boolean; hasNarasumber?: boolean; allowOther: boolean; selector: (learning: FormType, onLearning: (f: FormType) => void) => React.ReactNode }) {
  const api = useAdminApi();
  const [formType, setFormType] = React.useState<FormType>(training ? "PESERTA" : "UMUM");
  const [mode, setMode] = React.useState<Mode>("session");
  const [sessionId, setSessionId] = React.useState<string | null>(null);
  const [filter, setFilter] = React.useState<Filter>("ALL");
  const [qInput, setQInput] = React.useState("");
  const [q, setQ] = React.useState("");
  const [page, setPage] = React.useState(1);
  const [colPage, setColPage] = React.useState(1);
  // M8 Final Recovery: jumlah kolom sesi per kelompok mengikuti lebar panel (bukan angka tetap). Saat lebar berubah,
  // sesi pertama yang sedang terlihat dipertahankan.
  const [colSize, setColSize] = React.useState(6);
  const [panelW, setPanelW] = React.useState(1100);
  const panelRef = React.useRef<HTMLElement | null>(null);
  const sizeRef = React.useRef({ colSize: 6, colPage: 1 });
  React.useEffect(() => {
    sizeRef.current = { colSize, colPage };
  }, [colSize, colPage]);
  React.useEffect(() => {
    const el = panelRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => {
      setPanelW(Math.round(e!.contentRect.width));
      const next = matrixFit(e!.contentRect.width).cols;
      const cur = sizeRef.current;
      if (next === cur.colSize) return;
      const first = (cur.colPage - 1) * cur.colSize;
      setColSize(next);
      setColPage(Math.floor(first / next) + 1);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const [sessionSearch, setSessionSearch] = React.useState("");
  const [detail, setDetail] = React.useState<string | null>(null);
  const [toast, setToast] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 7000);
    return () => window.clearTimeout(t);
  }, [toast]);
  const [copy, setCopy] = React.useState<{ state: "idle" | "busy" | "done" | "manual" | "error"; text?: string; count?: number; message?: string }>({ state: "idle" });

  React.useEffect(() => {
    const t = window.setTimeout(() => {
      setQ(qInput.trim());
      setPage(1);
    }, 300);
    return () => window.clearTimeout(t);
  }, [qInput]);

  const url = React.useMemo(() => {
    const p = new URLSearchParams({ form: formType, mode, filter, hal: String(page), kol: String(colPage), ks: String(colSize) });
    if (sessionId) p.set("sesi", sessionId);
    if (q) p.set("q", q);
    return `/api/admin/activities/${activityId}/monitoring?${p}`;
  }, [activityId, formType, mode, sessionId, filter, q, page, colPage, colSize]);
  const poll = useSmartPolling<ActivityMonitoring>(url);
  const data = poll.data;

  // Pilihan sesi dari server (sesi terbuka paling awal, dst.) dikunci di state agar polling tidak memindahkannya.
  if (data && !sessionId && data.selectedSessionId && data.formType === formType) setSessionId(data.selectedSessionId);

  const withTitle = training;
  const selected = data?.sessions.find((s) => s.id === (sessionId ?? data.selectedSessionId)) ?? null;
  const sessionOptions = (data?.sessions ?? []).filter((s) => !sessionSearch || sessionTitle(s, withTitle).toLowerCase().includes(sessionSearch.toLowerCase()));

  function switchForm(f: FormType) {
    setFormType(f);
    setSessionId(null);
    setPage(1);
    setColPage(1);
    setFilter("ALL");
  }

  async function copyMissing() {
    if (!selected) return;
    setCopy({ state: "busy" });
    const r = await api<{ activityName: string; session: { title: string | null; date: string; endDate: string; start: string; end: string }; formType: FormType; names: string[] }>(`/api/admin/activities/${activityId}/monitoring/missing?form=${formType}&sesi=${selected.id}`);
    if (!r.ok) {
      setCopy({ state: "error", message: r.message });
      return;
    }
    const s = r.data.session;
    const who = formType === "PENGAJAR" ? "pengajar" : formType === "NARASUMBER" ? "narasumber" : "peserta";
    const when = s.endDate !== s.date ? `${longDate(s.date)} ${hhmm(s.start)} – ${longDate(s.endDate)} ${hhmm(s.end)} WIB` : `${longDate(s.date)}, ${hhmm(s.start)}–${hhmm(s.end)} WIB`;
    const text = [`Mohon kepada ${who} berikut untuk melengkapi daftar hadir.`, `Kegiatan: ${r.data.activityName}`, `Sesi: ${s.title ? `${s.title} — ` : ""}${when}`, ...r.data.names.map((n, i) => `${i + 1}. ${n}`)].join("\n");
    try {
      if (!navigator.clipboard) throw new Error();
      await navigator.clipboard.writeText(text);
      setCopy({ state: "done", count: r.data.names.length });
      window.setTimeout(() => setCopy((c) => (c.state === "done" ? { state: "idle" } : c)), 4000);
    } catch {
      setCopy({ state: "manual", text, count: r.data.names.length });
    }
  }

  const missingCount = selected?.metrics.B ?? null;
  const copyDisabledReason = !selected ? "Pilih sesi" : !selected.countable ? "Sesi belum dibuka" : selected.cancelled ? "Sesi dibatalkan" : missingCount === 0 ? "Semua sudah mengisi" : null;

  return (
    <section ref={panelRef} className="glass flex flex-col gap-5 rounded-[var(--radius-card)] p-4 sm:p-6" aria-labelledby="mon-title" data-testid="monitoring-panel">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="flex flex-col gap-1">
          <h2 id="mon-title" className="text-[17px] font-semibold tracking-[-0.01em] text-fg">
            Monitoring
          </h2>
          <p className="text-[13px] text-fg-muted">Progres pengisian per sesi dan matriks kehadiran. Hanya baca.</p>
        </div>
        <FreshnessBar lastSuccess={poll.lastSuccess} intervalMs={poll.intervalMs} refreshing={poll.refreshing} error={poll.error} paused={poll.paused} onRefresh={poll.refresh} testId="mon-freshness" />
      </div>
      <StaleBanner error={poll.error} lastSuccess={poll.lastSuccess} onRetry={poll.refresh} />
      {data?.activity.status === "FINAL" ? (
        <div role="status" className="flex items-start gap-2 rounded-[12px] border border-accent/40 bg-accent-soft px-3.5 py-2.5 text-[13px] text-accent-soft-fg" data-testid="mon-final-banner">
          <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>Kegiatan berstatus FINAL. Pemantauan otomatis dihentikan dan absensi ditutup. Data di bawah bersifat riwayat (hanya baca); cetak ulang dokumen tersedia di tab Dokumen (Arsip Final).</span>
        </div>
      ) : null}
      {toast ? (
        <div role="status" className="rounded-[12px] border border-success/35 bg-success/10 px-3.5 py-2.5 text-[13px] text-fg" data-testid="void-toast">
          {toast}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        {selector(formType, switchForm)}
        <Segmented<Mode>
          label="Tampilan"
          value={mode}
          onChange={(v) => {
            setMode(v);
            setPage(1);
          }}
          options={[{ value: "session", label: "Per Sesi" }, { value: "matrix", label: "Matriks" }]}
          testId="mon-mode"
        />
        {data ? (
          <span className="text-[12.5px] text-fg-muted" data-testid="mon-overall">
            Seluruh sesi yang dapat dihitung: <span className="tabular font-medium text-fg">{data.overall.R === 0 ? "—" : `${nf.format(data.overall.H)}/${nf.format(data.overall.R)}`}</span> isian{formType === "PENGAJAR" ? "/penugasan" : ""} · {pct(data.overall.P)}
          </span>
        ) : null}
      </div>

      {!data ? (
        poll.error ? null : (
          <div className="flex flex-col gap-3" aria-busy="true">
            <span className="sr-only">Memuat monitoring…</span>
            <div className="h-11 rounded-[12px] bg-surface-muted motion-safe:animate-pulse" />
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="h-[84px] rounded-[14px] bg-surface-muted motion-safe:animate-pulse" />
              ))}
            </div>
            <div className="h-64 rounded-[14px] bg-surface-muted motion-safe:animate-pulse" />
          </div>
        )
      ) : data.sessions.length === 0 ? (
        <EmptyState icon={Users} title="Belum ada sesi" description="Tambahkan jadwal pada tab Jadwal untuk mulai memantau pengisian." />
      ) : mode === "session" ? (
        <>
          <div className="flex flex-col gap-2">
            <label htmlFor="mon-session" className="text-[12.5px] font-medium text-fg">
              {withTitle ? "Mata pelatihan / sesi" : "Sesi"} · {formType === "UMUM" && hasNarasumber ? "Peserta" : FormLabel(formType)}
            </label>
            {data.sessions.length > 8 ? (
              <div className="relative max-w-md">
                <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg-muted" />
                <Input value={sessionSearch} onChange={(e) => setSessionSearch(e.target.value)} placeholder="Cari sesi (tanggal / mapel)…" aria-label="Cari sesi" className="h-10 pl-9 text-[13px]" />
              </div>
            ) : null}
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <Select
                id="mon-session"
                value={selected?.id ?? ""}
                onChange={(e) => {
                  setSessionId(e.target.value);
                  setPage(1);
                  setFilter("ALL");
                }}
                wrapperClassName="min-w-0 flex-1"
                data-testid="mon-session"
              >
                {sessionOptions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {sessionTitle(s, withTitle)} · {s.open ? "Sedang dibuka" : s.cancelled ? "Dibatalkan" : s.countable ? "Ditutup" : "Belum dibuka"}
                  </option>
                ))}
                {selected && !sessionOptions.some((s) => s.id === selected.id) ? <option value={selected.id}>{sessionTitle(selected, withTitle)}</option> : null}
              </Select>
              {selected ? <AvailabilityBadge value={selected.availability} /> : null}
            </div>
            {data.selectionReason === "LATEST_STARTED" && !sessionId ? <p className="text-[12px] text-fg-muted">Tidak ada sesi yang sedang dibuka — menampilkan sesi terakhir yang sudah dimulai.</p> : null}
          </div>

          {selected ? <Summary s={selected} allowOther={allowOther && formType === "UMUM"} /> : null}
          <p className="text-[12px] text-fg-muted">Penyebut memakai daftar terkini: {formType === "NARASUMBER" ? "narasumber" : "peserta"} yang ditambahkan admin setelah publikasi ikut dihitung pada sesi yang sudah lewat{formType === "PENGAJAR" ? "; pengajar dihitung per penugasan sesi" : ""}. Belum mengisi tidak sama dengan tidak hadir.</p>

          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <div className="relative sm:w-72">
                <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg-muted" />
                <Input value={qInput} onChange={(e) => setQInput(e.target.value)} placeholder="Cari nama / unit…" aria-label="Cari nama atau unit" className="h-10 pl-9 text-[13px]" maxLength={100} data-testid="mon-search" />
              </div>
              <Segmented<Filter>
                label="Filter status"
                value={filter}
                onChange={(v) => {
                  setFilter(v);
                  setPage(1);
                }}
                options={[
                  { value: "ALL", label: `Semua (${nf.format(data.list?.counts.ALL ?? 0)})` },
                  { value: "SUDAH", label: `Sudah (${nf.format(data.list?.counts.SUDAH ?? 0)})` },
                  { value: "BELUM", label: selected?.countable ? `Belum (${nf.format(data.list?.counts.BELUM ?? 0)})` : "Belum (—)", disabled: !selected?.countable },
                ]}
                testId="mon-filter"
              />
            </div>
            <div className="flex flex-col items-start gap-1 lg:items-end">
              <Button type="button" variant="secondary" size="sm" onClick={() => void copyMissing()} disabled={!!copyDisabledReason || copy.state === "busy"} loading={copy.state === "busy"} aria-describedby="copy-help" data-testid="copy-missing">
                <ClipboardCopy aria-hidden="true" /> Salin semua yang belum mengisi{missingCount ? ` (${nf.format(missingCount)})` : ""}
              </Button>
              <span id="copy-help" className="text-[11.5px] text-fg-muted" aria-live="polite" data-testid="copy-status">
                {copy.state === "done" ? `${nf.format(copy.count ?? 0)} nama disalin ke clipboard.` : copy.state === "error" ? copy.message : copyDisabledReason ?? "Seluruh sesi ini, bukan hanya halaman — tanpa NIP."}
              </span>
            </div>
          </div>

          {data.list ? <PeopleList rows={data.list.items} page={data.list.page} pageSize={data.list.pageSize} pageCount={data.list.pageCount} total={data.list.total} onPage={setPage} onDetail={setDetail} teacher={formType === "PENGAJAR"} noun={formType === "PENGAJAR" ? "pengajar" : formType === "NARASUMBER" ? "narasumber" : "orang"} filtered={!!q || filter !== "ALL"} /> : null}
          {formType === "UMUM" && (allowOther || (data.others?.length ?? 0) > 0) ? <OthersSection rows={data.others ?? []} onDetail={setDetail} /> : null}
        </>
      ) : (
        <Matrix data={data} withTitle={withTitle} teacher={formType === "PENGAJAR"} noun={formType === "PENGAJAR" ? "pengajar" : formType === "NARASUMBER" ? "narasumber" : "orang"} q={qInput} onQ={setQInput} onPage={setPage} onColPage={setColPage} onDetail={setDetail} panelWidth={panelW} />
      )}

      {detail ? (
        <DetailDialog
          activityId={activityId}
          entryId={detail}
          withTitle={withTitle}
          context={{ formType, sessionId: mode === "session" ? (selected?.id ?? null) : null }}
          onClose={() => setDetail(null)}
          onVoided={(r) => {
            setToast(`Tanda tangan berhasil dihapus dari daftar hadir aktif. ${r.gateOpen ? "Peserta dapat mengisi ulang melalui tautan yang sama." : "Sesi tetap ditutup."} Unduh ulang PDF untuk mendapatkan daftar hadir terbaru.`);
            poll.refresh();
          }}
        />
      ) : null}
      {copy.state === "manual" ? (
        <Modal open onOpenChange={(o) => !o && setCopy({ state: "idle" })} title="Salin daftar yang belum mengisi" description="Salin otomatis tidak tersedia pada koneksi ini. Pilih teks di bawah lalu salin secara manual." testId="copy-manual">
          <textarea readOnly value={copy.text} rows={Math.min(14, (copy.text ?? "").split("\n").length + 1)} onFocus={(e) => e.currentTarget.select()} className="w-full rounded-[10px] border border-line-input bg-surface px-3 py-2 text-[13px] leading-relaxed text-fg" aria-label="Teks daftar yang belum mengisi" />
          <p className="mt-2 text-[12px] text-fg-muted">{nf.format(copy.count ?? 0)} nama · tanpa NIP, jabatan, kontak, atau tautan.</p>
        </Modal>
      ) : null}
      <span className="sr-only" aria-live="polite">
        {activityName}
      </span>
    </section>
  );
}

function Pager({ page, pageCount, total, onPage, unit }: { page: number; pageCount: number; total: number; onPage: (p: number) => void; unit: string }) {
  return (
    <nav aria-label={`Paginasi ${unit}`} className="flex items-center justify-between gap-3 border-t border-glass-line px-4 py-3 text-[12.5px] text-fg-muted">
      <span className="tabular">
        {nf.format(total)} {unit} · halaman {page}/{pageCount}
      </span>
      <span className="flex items-center gap-2">
        <Button type="button" variant="secondary" size="sm" aria-label="Halaman sebelumnya" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          <ChevronLeft aria-hidden="true" />
        </Button>
        <Button type="button" variant="secondary" size="sm" aria-label="Halaman berikutnya" disabled={page >= pageCount} onClick={() => onPage(page + 1)}>
          <ChevronRight aria-hidden="true" />
        </Button>
      </span>
    </nav>
  );
}

function PeopleList({ rows, page, pageSize, pageCount, total, onPage, onDetail, teacher, noun, filtered }: { rows: PersonRow[]; page: number; pageSize: number; pageCount: number; total: number; onPage: (p: number) => void; onDetail: (id: string) => void; teacher: boolean; noun: string; filtered: boolean }) {
  if (rows.length === 0)
    return (
      <div className="rounded-[14px] border border-glass-line">
        <EmptyState icon={UserRoundSearch} title={filtered ? "Tidak ada yang cocok" : teacher ? "Belum ada pengajar ditugaskan" : noun === "narasumber" ? "Belum ada narasumber terdaftar" : "Belum ada yang terdaftar"} description={filtered ? "Ubah kata kunci atau filter status." : noun === "narasumber" ? "Tambahkan melalui tab Narasumber." : "Tambahkan melalui tab Partisipan/Jadwal."} />
      </div>
    );
  const from = (page - 1) * pageSize;
  return (
    <div className="overflow-hidden rounded-[14px] border border-glass-line" data-testid="people-list">
      <div className="relative hidden overflow-x-auto md:block">
        <table className="w-full min-w-[720px] table-fixed text-left text-[13px]">
          <caption className="sr-only">Daftar {teacher ? "pengajar ditugaskan" : "terdaftar"} pada sesi terpilih</caption>
          <colgroup>
            <col className="w-14" />
            <col />
            <col className="w-[180px]" />
            <col className="w-[116px]" />
            <col className="w-[104px]" />
          </colgroup>
          <thead className="bg-surface-muted/70 text-[11.5px] uppercase tracking-[0.06em] text-fg-muted">
            <tr>
              <th scope="col" className="px-4 py-3 font-semibold">No.</th>
              <th scope="col" className="px-4 py-3 font-semibold">Nama · jabatan · unit</th>
              <th scope="col" className="px-4 py-3 font-semibold">Status</th>
              <th scope="col" className="whitespace-nowrap px-4 py-3 text-right font-semibold">Waktu WIB</th>
              <th scope="col" className="px-4 py-3 text-right font-semibold">Aksi</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-glass-line">
            {rows.map((r, i) => (
              <tr key={r.entryId} className="align-top hover:bg-surface/70" data-testid="person-row">
                <td className="tabular px-4 py-3 text-fg-muted">{from + i + 1}</td>
                <td className="px-4 py-3">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-fg [overflow-wrap:anywhere]">{r.name}</span>
                    {r.late ? <Badge tone="gold">Ditambahkan setelah publikasi</Badge> : null}
                  </span>
                  <span className="mt-0.5 block text-[12px] text-fg-muted [overflow-wrap:anywhere]">
                    {r.positionTitle} · {r.unitName}
                  </span>
                </td>
                <td className="px-4 py-3">
                  <StatusLabel status={r.status} />
                </td>
                <td className="tabular px-4 py-3 text-right text-fg">{r.recordedAt ? wibClock(r.recordedAt) : <span className="text-fg-muted">—</span>}</td>
                <td className="px-4 py-2.5 text-right">
                  <Button type="button" variant="ghost" size="sm" onClick={() => onDetail(r.entryId)} aria-label={`Detail ${r.name}`}>
                    <Eye aria-hidden="true" /> Detail
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="divide-y divide-glass-line md:hidden" aria-label="Daftar pada sesi terpilih">
        {rows.map((r, i) => (
          <li key={r.entryId} className="flex items-start gap-3 px-4 py-3.5">
            <span className="tabular w-6 shrink-0 pt-0.5 text-[12px] text-fg-muted">{from + i + 1}.</span>
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="font-medium text-fg [overflow-wrap:anywhere]">{r.name}</span>
              <span className="text-[12px] text-fg-muted [overflow-wrap:anywhere]">
                {r.positionTitle} · {r.unitName}
              </span>
              <StatusLabel status={r.status} time={r.recordedAt} />
              {r.late ? <Badge tone="gold" className="w-fit">Ditambahkan setelah publikasi</Badge> : null}
            </div>
            <Button type="button" variant="ghost" size="icon" onClick={() => onDetail(r.entryId)} aria-label={`Detail ${r.name}`}>
              <Eye aria-hidden="true" />
            </Button>
          </li>
        ))}
      </ul>
      <Pager page={page} pageCount={pageCount} total={total} onPage={onPage} unit={noun} />
    </div>
  );
}

function OthersSection({ rows, onDetail }: { rows: OtherRow[]; onDetail: (id: string) => void }) {
  return (
    <section className="flex flex-col gap-3" aria-labelledby="others-title" data-testid="others-section">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id="others-title" className="text-[15px] font-semibold text-fg">
          Peserta tambahan (Lainnya)
        </h3>
        <span className="text-[12.5px] text-fg-muted">{nf.format(rows.length)} catatan pada sesi ini · tidak masuk penyebut · hanya baca</span>
      </div>
      {rows.length === 0 ? (
        <p className="rounded-[12px] border border-glass-line px-4 py-3 text-[13px] text-fg-muted">Belum ada isian Lainnya pada sesi ini.</p>
      ) : (
        <ul className="divide-y divide-glass-line overflow-hidden rounded-[14px] border border-glass-line">
          {rows.map((o) => (
            <li key={o.entryId} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between" data-testid="other-row">
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="font-medium text-fg [overflow-wrap:anywhere]">{o.name}</span>
                <span className="text-[12px] text-fg-muted [overflow-wrap:anywhere]">
                  {o.positionTitle} · {o.unitName} · tercatat {wibClock(o.recordedAt)} WIB
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {o.masterMatch ? <Badge tone="warning">NIP cocok dengan master</Badge> : null}
                {o.possibleDuplicate ? <Badge tone="warning">Kemungkinan duplikat</Badge> : null}
                {!o.masterMatch && !o.possibleDuplicate ? <Badge tone="neutral">Tidak ada flag terdeteksi</Badge> : null}
                <Button type="button" variant="ghost" size="sm" onClick={() => onDetail(o.entryId)} aria-label={`Detail ${o.name}`}>
                  <Eye aria-hidden="true" /> Detail
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Judul mapel di kepala matriks: dipotong 2 baris, dapat dibuka penuh dengan klik/Enter/sentuh (bukan hover saja). */
function SessionTitle({ title }: { title: string }) {
  const [open, setOpen] = React.useState(false);
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={() => setOpen((x) => !x)}
      className={cn("mt-0.5 block w-full text-left text-[11.5px] leading-snug text-fg underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-focus [overflow-wrap:anywhere]", !open && "line-clamp-2")}
      title={open ? undefined : title}
      data-testid="matrix-title"
    >
      {title}
      <span className="sr-only">{open ? " (ringkas)" : " (tampilkan judul lengkap)"}</span>
    </button>
  );
}

/**
 * M8 Final Recovery — ukuran matriks adaptif. Lebar kolom Nama/sesi/Isian ditetapkan dari lebar panel; jumlah kolom sesi
 * per kelompok = yang benar-benar muat (2–8). Dengan sedikit sesi, tabel TIDAK meregang (blok ringkas & terpusat).
 */
export function matrixFit(panelWidth: number): { cols: number; name: number; cell: number; isian: number } {
  const inner = Math.max(280, panelWidth - 48);
  const mobile = inner < 600;
  const name = mobile ? 150 : inner < 1000 ? 220 : 250;
  const cell = mobile ? 116 : 128;
  const isian = mobile ? 76 : 96;
  const cols = Math.min(8, Math.max(2, Math.floor((inner - name - isian) / cell)));
  return { cols, name, cell, isian };
}

function Matrix({ data, withTitle, teacher, noun, q, onQ, onPage, onColPage, onDetail, panelWidth }: { data: ActivityMonitoring; withTitle: boolean; teacher: boolean; noun: string; q: string; onQ: (v: string) => void; onPage: (p: number) => void; onColPage: (p: number) => void; onDetail: (id: string) => void; panelWidth: number }) {
  const m = data.matrix;
  if (!m) return null;
  const cols = m.columns.map((id) => data.sessions.find((s) => s.id === id)!).filter(Boolean);
  const firstIdx = (m.colPage - 1) * m.colSize + 1;
  const fit = matrixFit(panelWidth);
  // Sedikit sesi (1–2): kolom sesi lebih lega; tabel selebar isinya, bukan selebar panel.
  const cell = cols.length === 1 ? Math.max(fit.cell, fit.name + 50) : cols.length === 2 ? Math.max(fit.cell, 200) : fit.cell;
  const tableW = fit.name + cols.length * cell + fit.isian;
  const groups = Array.from({ length: m.colPageCount }, (_, i) => {
    const a = data.sessions[i * m.colSize];
    const b = data.sessions[Math.min(data.sessions.length, (i + 1) * m.colSize) - 1];
    return { page: i + 1, label: `Sesi ${i * m.colSize + 1}–${Math.min(data.sessions.length, (i + 1) * m.colSize)}${a && b ? ` · ${shortDate(a.date)}${a.date !== b.date ? ` – ${shortDate(b.date)}` : ""}` : ""}` };
  });
  return (
    <div className="mx-auto flex w-full flex-col gap-3" style={{ maxWidth: Math.max(tableW, 640) }} data-testid="matrix">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div className="relative md:w-72">
          <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg-muted" />
          <Input value={q} onChange={(e) => onQ(e.target.value)} placeholder="Cari nama / unit…" aria-label="Cari nama atau unit pada matriks" className="h-10 pl-9 text-[13px]" maxLength={100} />
        </div>
        <nav aria-label="Kelompok sesi matriks" className="flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-fg-muted md:justify-end" data-testid="matrix-groups">
          <span className="tabular font-medium text-fg" aria-live="polite" data-testid="matrix-range">
            Sesi {firstIdx}–{firstIdx + cols.length - 1} dari {data.sessions.length}
          </span>
          {m.colPageCount > 1 ? (
            <>
              <Button type="button" variant="secondary" size="sm" className="h-9" aria-label="Kelompok sesi sebelumnya" disabled={m.colPage <= 1} onClick={() => onColPage(m.colPage - 1)} data-testid="matrix-prev">
                <ChevronLeft aria-hidden="true" />
              </Button>
              <Select aria-label="Lompat ke kelompok sesi" value={String(m.colPage)} onChange={(e) => onColPage(Number(e.target.value))} wrapperClassName="w-[220px]" className="h-9 text-[12.5px]" data-testid="matrix-jump">
                {groups.map((g) => (
                  <option key={g.page} value={g.page}>
                    {g.label}
                  </option>
                ))}
              </Select>
              <Button type="button" variant="secondary" size="sm" className="h-9" aria-label="Kelompok sesi berikutnya" disabled={m.colPage >= m.colPageCount} onClick={() => onColPage(m.colPage + 1)} data-testid="matrix-next">
                <ChevronRight aria-hidden="true" />
              </Button>
            </>
          ) : null}
        </nav>
      </div>
      {tableW > panelWidth - 40 ? (
        <p className="flex items-center gap-1.5 text-[12px] text-fg-muted" data-testid="matrix-swipe-hint">
          <MoveHorizontal className="size-3.5" aria-hidden="true" /> Geser tabel ke samping untuk melihat seluruh sesi pada kelompok ini
        </p>
      ) : null}
      <Legend />
      <div className="overflow-hidden rounded-[14px] border border-glass-line">
        <div className="relative max-h-[min(70vh,calc(100dvh-240px))] min-h-[240px] overflow-auto" tabIndex={0} role="region" aria-label="Matriks kehadiran" data-testid="matrix-scroll">
          <table className="table-fixed border-separate border-spacing-0 text-[13px]" style={{ width: tableW }}>
            <caption className="sr-only">Matriks kehadiran {FormLabel(data.formType)}: baris = orang, kolom = sesi</caption>
            <colgroup>
              <col style={{ width: fit.name }} />
              {cols.map((s) => (
                <col key={s.id} style={{ width: cell }} />
              ))}
              <col style={{ width: fit.isian }} />
            </colgroup>
            <thead>
              <tr>
                <th scope="col" className="sticky left-0 top-0 z-30 border-b border-r border-glass-line bg-surface px-3 py-3 text-left align-bottom text-[11.5px] font-semibold uppercase tracking-[0.06em] text-fg-muted sm:px-4">
                  Nama
                </th>
                {cols.map((s) => (
                  <th key={s.id} scope="col" className="sticky top-0 z-20 border-b border-glass-line bg-surface px-2.5 py-2.5 text-center align-top font-normal" data-testid="matrix-col">
                    <span className="block text-[12px] font-semibold text-fg">{shortDate(s.date)}</span>
                    <span className="tabular block text-[11.5px] text-fg-muted">
                      {hhmm(s.start)}–{hhmm(s.end)}
                    </span>
                    {withTitle && s.title ? <SessionTitle title={s.title} /> : null}
                    <span className="mt-1.5 flex justify-center">
                      <AvailabilityBadge value={s.availability} className="px-1.5 text-[10.5px]" />
                    </span>
                  </th>
                ))}
                <th scope="col" className="sticky right-0 top-0 z-30 border-b border-l border-glass-line bg-surface px-3 py-3 text-center align-bottom text-[11.5px] font-semibold uppercase tracking-[0.06em] text-fg-muted">
                  Isian
                </th>
              </tr>
            </thead>
            <tbody>
              {m.rows.length === 0 ? (
                <tr>
                  <td colSpan={cols.length + 2} className="px-4 py-8 text-center text-[13px] text-fg-muted">
                    Tidak ada {noun} yang cocok.
                  </td>
                </tr>
              ) : (
                m.rows.map((r: MatrixRow) => (
                  <tr key={r.entryId} className="group" data-testid="matrix-row">
                    <th scope="row" className="sticky left-0 z-10 border-b border-r border-glass-line bg-surface px-3 py-2.5 text-left align-top font-normal group-hover:bg-surface-muted sm:px-4">
                      <button type="button" onClick={() => onDetail(r.entryId)} className="line-clamp-2 text-left font-medium leading-snug text-fg underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-focus [overflow-wrap:anywhere]" title={r.name}>
                        {r.name}
                      </button>
                      <span className="mt-0.5 line-clamp-2 text-[11.5px] leading-snug text-fg-muted [overflow-wrap:anywhere]" title={r.unitName}>
                        {r.unitName}
                      </span>
                    </th>
                    {r.cells.map((c) => {
                      const s = data.sessions.find((x) => x.id === c.sessionId)!;
                      const label = `${r.name} — ${sessionTitle(s, withTitle)} — ${CELL_LABEL[c.status]}${c.recordedAt ? ` pukul ${wibClock(c.recordedAt)} WIB` : ""}`;
                      return (
                        <td key={c.sessionId} className="border-b border-glass-line px-2 py-2.5 text-center align-middle group-hover:bg-surface-muted/60" data-status={c.status}>
                          <span className="inline-flex min-h-8 flex-col items-center justify-center gap-0.5" title={label}>
                            <CellIcon status={c.status} />
                            {c.recordedAt ? <span className="tabular text-[11px] text-fg-muted">{wibClock(c.recordedAt)}</span> : null}
                            <span className="sr-only">{label}</span>
                          </span>
                        </td>
                      );
                    })}
                    <td className="tabular sticky right-0 z-10 border-b border-l border-glass-line bg-surface px-3 py-2.5 text-center align-middle font-medium text-fg group-hover:bg-surface-muted" data-testid="matrix-isian">
                      {r.relevant === 0 ? <span aria-label="Belum ada sesi yang dapat dihitung">—</span> : `${r.filled}/${r.relevant}`}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row" className="sticky bottom-0 left-0 z-30 border-r border-t border-glass-line bg-surface-muted px-3 py-2.5 text-left text-[12px] font-semibold text-fg sm:px-4">
                  {teacher ? "Isian / penugasan" : "Isian terdaftar"}
                </th>
                {cols.map((s) => (
                  <td key={s.id} className="tabular sticky bottom-0 z-20 border-t border-glass-line bg-surface-muted px-2 py-2.5 text-center text-[12.5px] font-semibold text-fg" data-testid="matrix-footer">
                    {s.countable && s.metrics.R > 0 ? `${nf.format(s.metrics.H)}/${nf.format(s.metrics.R)}` : "—"}
                  </td>
                ))}
                <td className="sticky bottom-0 right-0 z-30 border-l border-t border-glass-line bg-surface-muted px-3 py-2.5" />
              </tr>
            </tfoot>
          </table>
        </div>
        <Pager page={m.page} pageCount={m.pageCount} total={m.total} onPage={onPage} unit={noun} />
      </div>
      <p className="text-[12px] text-fg-muted">Kolom “Isian” per orang = seluruh sesi yang sudah diisi / sesi yang dapat dihitung{teacher ? " dan ditugaskan" : ""} (tidak berubah saat berpindah kelompok sesi). Baris bawah dihitung dari seluruh daftar, bukan hanya halaman ini. Tidak ada NIP atau gambar tanda tangan pada matriks.</p>
    </div>
  );
}
