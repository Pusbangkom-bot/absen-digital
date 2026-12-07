"use client";

import { Activity, ArrowRight, CalendarRange, ChevronLeft, ChevronRight, FileText, FilterX, RotateCcw, Search, SearchX } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import * as React from "react";
import { useQueryNavigate } from "../use-query-navigate";
import type { CenterItem, CenterResult } from "@/modules/monitoring";
import { Button, buttonVariants } from "@/shared/ui/button";
import { cn } from "@/shared/ui/cn";
import { EmptyState } from "@/shared/ui/empty-state";
import { Input } from "@/shared/ui/field";
import { Select } from "@/shared/ui/select";
import { AvailabilityBadge, dateRange, FormLabel, FreshnessBar, hhmm, KpiTile, longDate, nf, pct, ProgressBar, shortDate, StaleBanner } from "./monitoring-ui";
import { useSmartPolling } from "./use-smart-polling";

type Option = { id: string; name: string };
type Filters = { q: string; kategori: string; penyelenggara: string; status: string; dari: string; sampai: string; hal: string };
const KEYS: Array<keyof Filters> = ["q", "kategori", "penyelenggara", "status", "dari", "sampai", "hal"];

const PHASE: Record<CenterItem["phase"], { label: string; cls: string }> = {
  BERLANGSUNG: { label: "Berlangsung", cls: "border-accent/50 bg-accent-soft text-accent-soft-fg" },
  TERJADWAL: { label: "Terjadwal", cls: "border-line-input/60 bg-surface/70 text-fg-muted" },
  SELESAI: { label: "Selesai", cls: "border-line-input/60 bg-surface-muted text-fg" },
  FINAL: { label: "Final", cls: "border-line-input/60 bg-surface-muted text-fg" },
};

/** Input tanggal berlabel lengkap; nilai internal ISO (YYYY-MM-DD), tampilan pendamping DD/MM/YYYY Indonesia. */
export function DateFilter({ label, value, onChange, testId }: { label: string; value: string; onChange: (v: string) => void; testId?: string }) {
  const id = React.useId();
  const shown = /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value.slice(8, 10)}/${value.slice(5, 7)}/${value.slice(0, 4)}` : null;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="inline-flex items-center gap-1.5 text-[12px] font-medium text-fg-muted">
        <CalendarRange className="size-3.5" aria-hidden="true" /> {label}
      </label>
      <Input id={id} type="date" value={value} onChange={(e) => onChange(e.target.value)} className="h-10 min-w-0 text-[13px]" aria-describedby={shown ? `${id}-v` : undefined} data-testid={testId} />
      {shown ? (
        <span id={`${id}-v`} className="tabular text-[11.5px] text-fg-muted">
          {shown} ({longDate(value)})
        </span>
      ) : null}
    </div>
  );
}

function PhaseBadge({ phase }: { phase: CenterItem["phase"] }) {
  return <span className={cn("inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-[11.5px] font-medium leading-5", PHASE[phase].cls)}>{PHASE[phase].label}</span>;
}

/** M6.1: form pendukung yang sedang dibuka — terpisah dari progres pembelajaran. */
function AuxOpen({ item }: { item: CenterItem }) {
  if (!item.auxOpen?.length) return null;
  return (
    <span className="flex flex-wrap gap-1" data-testid="mc-aux">
      {item.auxOpen.map((x) => (
        <span key={x.formType} className="inline-flex items-center rounded-full border border-accent/40 bg-accent-soft px-2 py-0.5 text-[11.5px] font-medium text-accent-soft-fg">
          {FormLabel(x.formType)} dibuka · {nf.format(x.H)}/{nf.format(x.R)}
        </span>
      ))}
    </span>
  );
}

function OpenSummary({ item }: { item: CenterItem }) {
  if (item.openPairs === 0)
    return item.auxOpen?.length ? (
      <span className="flex min-w-0 flex-col gap-1">
        <span className="text-[12.5px] text-fg-muted">Tidak ada sesi pembelajaran yang dibuka</span>
        <AuxOpen item={item} />
      </span>
    ) : (
      <span className="text-[12.5px] text-fg-muted">Tidak ada sesi yang sedang dibuka</span>
    );
  const first = item.openLabels[0]!;
  return (
    <span className="flex min-w-0 flex-col gap-1">
      <span className="flex flex-wrap items-center gap-1.5">
        <AvailabilityBadge value={item.openLabels.some((l) => l.reopened) ? "DIBUKA_KEMBALI" : "DIBUKA"} />
        <span className="text-[12px] text-fg-muted">{item.openPairs} sesi × daftar hadir</span>
      </span>
      <span className="line-clamp-2 text-[12px] leading-snug text-fg-muted" title={first.title ?? undefined}>
        {FormLabel(first.formType)} · {first.title ? `${first.title} · ` : ""}
        {shortDate(first.date)} {hhmm(first.start)}–{hhmm(first.end)}
        {item.openLabels.length > 1 || item.openPairs > 1 ? ` · +${item.openPairs - 1} lainnya` : ""}
      </span>
      <AuxOpen item={item} />
    </span>
  );
}

function Progress({ item }: { item: CenterItem }) {
  if (item.openPairs === 0) return <span className="text-[13px] text-fg-muted">—</span>;
  const p = item.progress;
  return (
    <span className="flex w-full min-w-[150px] flex-col gap-1.5">
      <span className="flex items-baseline justify-between gap-2">
        <span className="tabular text-[13.5px] font-semibold text-fg">
          {p.R === 0 ? (
            "—"
          ) : (
            <>
              {nf.format(p.H)}
              <span className="font-normal text-fg-muted">/{nf.format(p.R)}</span>
            </>
          )}
        </span>
        <span className="tabular text-[13px] font-semibold text-fg">{pct(p.P)}</span>
      </span>
      <ProgressBar value={p.P} label={`Progres sesi aktif ${item.name}`} />
      <span className="text-[11.5px] text-fg-muted">{p.R === 0 ? "Belum ada terdaftar pada sesi aktif" : `${nf.format(p.B)} isian belum mengisi`}</span>
    </span>
  );
}

export function MonitoringCenter({ initial, filters, categories, organizers }: { initial: CenterResult; filters: Filters; categories: Array<{ code: string; name: string }>; organizers: Option[] }) {
  const router = useRouter();
  const pathname = usePathname();
  const [q, setQ] = React.useState(filters.q);
  const qs = React.useMemo(() => {
    const p = new URLSearchParams();
    for (const k of KEYS) if (filters[k]) p.set(k, filters[k]);
    return p.toString();
  }, [filters]);
  const poll = useSmartPolling<CenterResult>(`/api/admin/monitoring${qs ? `?${qs}` : ""}`, initial);
  const data = poll.data ?? initial;

  const { navigate } = useQueryNavigate();

  React.useEffect(() => {
    if (q.trim() === filters.q) return;
    const t = window.setTimeout(() => navigate({ q: q.trim() }), 350);
    return () => window.clearTimeout(t);
  }, [q, filters.q, navigate]);

  const activeFilters = (["kategori", "penyelenggara", "status", "dari", "sampai"] as const).filter((k) => filters[k]).length + (filters.q ? 1 : 0);
  const back = qs ? `?kembali=${encodeURIComponent(`/monitoring?${qs}`)}` : "";

  return (
    <div className="flex flex-col gap-6">
      <section className="glass relative overflow-hidden rounded-[var(--radius-panel)] px-5 py-6 sm:px-8 sm:py-7" aria-labelledby="mc-title">
        <div aria-hidden="true" className="pointer-events-none absolute inset-0">
          <div className="grid-pattern absolute inset-0 [mask-image:linear-gradient(90deg,transparent_45%,#000_100%)]" />
          <div className="absolute -right-24 -top-24 size-72 rounded-full bg-[radial-gradient(circle,var(--glow-gold),transparent_70%)]" />
          <div className="hairline-gold absolute inset-x-8 bottom-0 h-px" />
        </div>
        <div className="relative flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
          <div className="flex max-w-2xl flex-col gap-1.5">
            <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-accent-fg">Monitoring</p>
            <h1 id="mc-title" className="text-[26px] font-semibold leading-tight tracking-[-0.025em] text-fg sm:text-[28px]">
              Monitoring Center
            </h1>
            <p className="text-sm text-fg-muted">Pusat pemantauan kehadiran: sesi yang sedang dibuka, progres pengisian, dan siapa yang belum mengisi.</p>
          </div>
          <FreshnessBar lastSuccess={poll.lastSuccess} intervalMs={poll.intervalMs} refreshing={poll.refreshing} error={poll.error} paused={poll.paused} onRefresh={poll.refresh} />
        </div>
        <dl className="relative mt-6 grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 xl:grid-cols-4" aria-label="Ringkasan pada cakupan filter">
          <KpiTile testId="kpi-ongoing" label="Kegiatan berlangsung" value={nf.format(data.kpi.ongoing)} unit="kegiatan" hint="Berlangsung hari ini atau memiliki sesi yang sedang dibuka" tone="gold" />
          <KpiTile testId="kpi-open" label="Sesi absensi dibuka" value={nf.format(data.kpi.openPairs)} unit="sesi × daftar hadir" hint="Daftar hadir peserta dan pengajar dihitung terpisah" />
          <KpiTile testId="kpi-records" label="Catatan kehadiran" value={nf.format(data.kpi.records)} unit="isian" hint="Seluruh catatan aktif kegiatan dalam filter" />
          <KpiTile testId="kpi-missing" label="Belum mengisi" value={nf.format(data.kpi.missingActive)} unit="isian" hint={`Pada sesi yang sedang dibuka · bukan jumlah orang unik${data.kpi.otherActive ? ` · ${nf.format(data.kpi.otherActive)} tambahan (Lainnya)` : ""}`} />
        </dl>
      </section>

      <StaleBanner error={poll.error} lastSuccess={poll.lastSuccess} onRetry={poll.refresh} />

      <section className="glass rounded-[var(--radius-card)] p-4 sm:p-5" aria-label="Filter monitoring">
        <div className="flex flex-col gap-3">
          <div className="relative">
            <label htmlFor="mc-q" className="sr-only">
              Cari kegiatan
            </label>
            <Search aria-hidden="true" className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-fg-muted" strokeWidth={1.75} />
            <Input id="mc-q" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cari nama kegiatan atau penyelenggara…" className="pl-10" maxLength={100} data-testid="mc-search" />
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Select aria-label="Filter status kegiatan" value={filters.status} onChange={(e) => navigate({ status: e.target.value })} data-testid="mc-status">
              <option value="">Semua status aktif</option>
              <option value="AKTIF">Aktif (berlangsung / ada sesi dibuka)</option>
              <option value="BERLANGSUNG">Berlangsung</option>
              <option value="TERJADWAL">Terjadwal</option>
              <option value="SELESAI">Selesai (menunggu finalisasi)</option>
            </Select>
            <Select aria-label="Filter jenis kegiatan" value={filters.kategori} onChange={(e) => navigate({ kategori: e.target.value })}>
              <option value="">Semua jenis kegiatan</option>
              {categories.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name}
                </option>
              ))}
            </Select>
            <Select aria-label="Filter penyelenggara" value={filters.penyelenggara} onChange={(e) => navigate({ penyelenggara: e.target.value })} className="sm:col-span-2 lg:col-span-1">
              <option value="">Semua penyelenggara</option>
              {organizers.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </Select>
          </div>
          <fieldset className="grid gap-3 sm:grid-cols-2" data-testid="mc-period">
            <legend className="sr-only">Periode kegiatan</legend>
            <DateFilter label="Dari tanggal" value={filters.dari} onChange={(v) => navigate({ dari: v })} testId="mc-from" />
            <DateFilter label="Sampai tanggal" value={filters.sampai} onChange={(v) => navigate({ sampai: v })} testId="mc-to" />
          </fieldset>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-glass-line pt-3 text-[12.5px] text-fg-muted">
            <span aria-live="polite" data-testid="mc-count">
              {nf.format(data.total)} kegiatan{activeFilters ? ` · ${activeFilters} filter aktif` : ""}
            </span>
            {activeFilters ? (
              <button
                type="button"
                className="inline-flex items-center gap-1.5 rounded-[6px] font-medium text-accent-fg underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-focus"
                onClick={() => {
                  setQ("");
                  router.replace(pathname, { scroll: false });
                }}
                data-testid="mc-reset"
              >
                <FilterX className="size-3.5" aria-hidden="true" /> Reset filter
              </button>
            ) : null}
          </div>
        </div>
      </section>

      <section className="glass relative overflow-hidden rounded-[var(--radius-card)]" aria-labelledby="mc-list" aria-busy={poll.refreshing}>
        <div className="flex items-center justify-between gap-3 border-b border-glass-line px-4 py-3.5 sm:px-5">
          <h2 id="mc-list" className="text-[15px] font-semibold text-fg">
            Kegiatan
          </h2>
          <span className="text-[12.5px] text-fg-muted">Sesi yang sedang dibuka ditampilkan lebih dulu · Kegiatan Final otomatis pindah ke Arsip</span>
        </div>
        {data.items.length === 0 ? (
          activeFilters ? (
            <EmptyState icon={SearchX} title="Tidak ada kegiatan yang cocok" description="Ubah kata kunci atau reset filter untuk melihat kegiatan lain." action={<Button size="sm" variant="secondary" onClick={() => router.replace(pathname, { scroll: false })}><RotateCcw aria-hidden="true" /> Reset filter</Button>} />
          ) : (
            <EmptyState icon={Activity} title="Belum ada kegiatan untuk dipantau" description="Monitoring menampilkan kegiatan yang sudah dipublikasikan. Draf tidak dipantau." action={<Link href="/kegiatan" className={buttonVariants({ variant: "secondary", size: "sm" })}>Buka daftar Kegiatan</Link>} />
          )
        ) : (
          <>
            <div className="relative hidden overflow-x-auto xl:block">
              <table className="w-full min-w-[920px] table-fixed text-left text-[13px]" data-testid="mc-table">
                <caption className="sr-only">Daftar kegiatan terpantau, halaman {data.page} dari {data.pageCount}</caption>
                <colgroup>
                  <col className="w-[28%]" />
                  <col className="w-[15%]" />
                  <col className="w-[24%]" />
                  <col className="w-[17%]" />
                  <col className="w-[16%]" />
                </colgroup>
                <thead className="bg-surface-muted/70 text-[11.5px] uppercase tracking-[0.06em] text-fg-muted">
                  <tr>
                    <th scope="col" className="px-5 py-3 font-semibold">Kegiatan</th>
                    <th scope="col" className="px-4 py-3 font-semibold">Tanggal · Kategori</th>
                    <th scope="col" className="px-4 py-3 font-semibold">Sesi dibuka</th>
                    <th scope="col" className="px-4 py-3 font-semibold">Progres sesi aktif</th>
                    <th scope="col" className="px-5 py-3 text-right font-semibold">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-glass-line">
                  {data.items.map((it) => (
                    <tr key={it.id} className="align-top transition-colors hover:bg-surface/70" data-testid="mc-row">
                      <td className="px-5 py-4">
                        <span className="flex flex-col gap-1">
                          <span className="font-semibold leading-snug text-fg [overflow-wrap:anywhere]">{it.name}</span>
                          <span className="text-[12.5px] text-fg-muted [overflow-wrap:anywhere]">{it.organizerName ?? "—"}</span>
                          <span className="mt-0.5 flex flex-wrap items-center gap-1.5">
                            <PhaseBadge phase={it.phase} />
                            {it.other ? <span className="text-[11.5px] text-fg-muted">+{nf.format(it.other)} tambahan (Lainnya)</span> : null}
                          </span>
                        </span>
                      </td>
                      <td className="px-4 py-4">
                        <span className="tabular block text-fg">{dateRange(it.startDate, it.endDate)}</span>
                        <span className="text-[12.5px] text-fg-muted">{it.category}</span>
                      </td>
                      <td className="px-4 py-4">
                        <OpenSummary item={it} />
                      </td>
                      <td className="px-4 py-4">
                        <Progress item={it} />
                      </td>
                      <td className="px-5 py-4 text-right">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                          <Link prefetch={false} href={`/kegiatan/${it.id}${back ? `${back}&tab=monitoring` : "?tab=monitoring"}`} className={cn(buttonVariants({ variant: "secondary", size: "sm" }), "whitespace-nowrap")} aria-label={`Lihat monitoring ${it.name}`} data-testid="mc-open">
                            Lihat <ArrowRight aria-hidden="true" />
                          </Link>
                          <Link prefetch={false} href={`/kegiatan/${it.id}${back ? `${back}&tab=dokumen` : "?tab=dokumen"}`} className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "whitespace-nowrap border border-glass-line")} aria-label={`Buka dokumen ${it.name}`} title="Buka tab Dokumen kegiatan" data-testid="mc-docs">
                            <FileText aria-hidden="true" /> Dokumen
                          </Link>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ul className="divide-y divide-glass-line md:grid md:grid-cols-2 md:divide-y-0 md:gap-px md:bg-glass-line xl:hidden" aria-label="Daftar kegiatan terpantau">
              {data.items.map((it) => (
                <li key={it.id} className="flex flex-col gap-3 bg-surface/40 px-4 py-4 sm:px-5" data-testid="mc-card">
                  <div className="flex flex-col gap-1">
                    <span className="flex flex-wrap items-center gap-1.5">
                      <PhaseBadge phase={it.phase} />
                      <span className="text-[12px] text-fg-muted">
                        {dateRange(it.startDate, it.endDate)} · {it.category}
                      </span>
                    </span>
                    <p className="font-semibold leading-snug text-fg [overflow-wrap:anywhere]">{it.name}</p>
                    <p className="text-[12.5px] text-fg-muted [overflow-wrap:anywhere]">{it.organizerName ?? "—"}</p>
                  </div>
                  <OpenSummary item={it} />
                  {it.openPairs ? <Progress item={it} /> : null}
                  <div className="grid grid-cols-2 gap-2">
                    <Link prefetch={false} href={`/kegiatan/${it.id}${back ? `${back}&tab=monitoring` : "?tab=monitoring"}`} className={cn(buttonVariants({ variant: "secondary", size: "sm" }), "w-full")} aria-label={`Lihat monitoring ${it.name}`}>
                      Monitoring <ArrowRight aria-hidden="true" />
                    </Link>
                    <Link prefetch={false} href={`/kegiatan/${it.id}${back ? `${back}&tab=dokumen` : "?tab=dokumen"}`} className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "w-full border border-glass-line")} aria-label={`Buka dokumen ${it.name}`} data-testid="mc-docs-mobile">
                      <FileText aria-hidden="true" /> Dokumen
                    </Link>
                  </div>
                </li>
              ))}
            </ul>
            <nav aria-label="Paginasi kegiatan" className="flex items-center justify-between gap-3 border-t border-glass-line px-4 py-3 text-[12.5px] text-fg-muted sm:px-5">
              <span className="tabular">
                Halaman {data.page} dari {data.pageCount}
              </span>
              <span className="flex items-center gap-2">
                <Button type="button" variant="secondary" size="sm" aria-label="Halaman sebelumnya" disabled={data.page <= 1} onClick={() => navigate({ hal: String(data.page - 1) }, false)}>
                  <ChevronLeft aria-hidden="true" />
                </Button>
                <Button type="button" variant="secondary" size="sm" aria-label="Halaman berikutnya" disabled={data.page >= data.pageCount} onClick={() => navigate({ hal: String(data.page + 1) }, false)}>
                  <ChevronRight aria-hidden="true" />
                </Button>
              </span>
            </nav>
          </>
        )}
      </section>
    </div>
  );
}
