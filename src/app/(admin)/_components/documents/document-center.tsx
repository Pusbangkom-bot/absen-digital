"use client";

import { ArrowRight, ChevronLeft, ChevronRight, FilterX, FolderArchive, RotateCcw, Search, SearchX } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import * as React from "react";
import { useQueryNavigate } from "../use-query-navigate";
import type { DocumentCenterItem, DocumentCenterResult } from "@/modules/documents/client";
import type { PdfEngine } from "@/shared/config/deploy-target";
import { Button, buttonVariants } from "@/shared/ui/button";
import { cn } from "@/shared/ui/cn";
import { EmptyState } from "@/shared/ui/empty-state";
import { Input } from "@/shared/ui/field";
import { Select } from "@/shared/ui/select";
import { DateFilter } from "../monitoring/monitoring-center";
import { dateRange, nf } from "../monitoring/monitoring-ui";

type Option = { id: string; name: string };
type Filters = { q: string; kategori: string; penyelenggara: string; status: string; dari: string; sampai: string; hal: string };
const KEYS: Array<keyof Filters> = ["q", "kategori", "penyelenggara", "status", "dari", "sampai", "hal"];

const PHASE: Record<DocumentCenterItem["phase"], { label: string; cls: string }> = {
  BERLANGSUNG: { label: "Berlangsung", cls: "border-accent/50 bg-accent-soft text-accent-soft-fg" },
  TERJADWAL: { label: "Terjadwal", cls: "border-line-input/60 bg-surface/70 text-fg-muted" },
  SELESAI: { label: "Selesai", cls: "border-line-input/60 bg-surface-muted text-fg" },
  FINAL: { label: "Final", cls: "border-line-input/60 bg-surface-muted text-fg" },
};

function PhaseBadge({ phase }: { phase: DocumentCenterItem["phase"] }) {
  return <span className={cn("inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-[11.5px] font-medium leading-5", PHASE[phase].cls)}>{PHASE[phase].label}</span>;
}

/** Ringkasan dokumen dari data nyata (tanpa angka arsip/halaman). */
function DocSummary({ it }: { it: DocumentCenterItem }) {
  if (it.kind === "PELATIHAN") {
    return (
      <span className="flex flex-col gap-0.5">
        <span className="font-medium text-fg">Peserta · Pengajar{(it.auxKinds ?? []).map((k) => (k === "SEMINAR_KIT" ? " · Seminar Kit" : " · Check-in")).join("")}</span>
        <span className="tabular text-[12.5px] text-fg-muted">
          {it.sessions ? `${nf.format(it.sessions)} sesi · ${nf.format(it.days)} hari` : "Belum ada sesi aktif"}
          {it.sessions && it.teacherDays === 0 ? " · belum ada pengajar" : ""}
        </span>
      </span>
    );
  }
  return (
    <span className="flex flex-col gap-0.5">
      <span className="font-medium text-fg">{it.hasNarasumber ? "Peserta · Narasumber" : "Daftar hadir"}</span>
      <span className="tabular text-[12.5px] text-fg-muted">{it.sessions ? (it.mode === "HARIAN" ? `Harian · ${nf.format(it.sessions)} bagian` : "Sekali · 1 bagian") : "Belum ada sesi aktif"}</span>
    </span>
  );
}

/** Dokumen & Arsip — pusat dokumen kegiatan belum final. Detail & cetak/unduh memakai tab Dokumen Workspace. */
export function DocumentCenter({ initial, filters, categories, organizers, pdfEngine = "local" }: { initial: DocumentCenterResult; filters: Filters; categories: Array<{ code: string; name: string }>; organizers: Option[]; pdfEngine?: PdfEngine }) {
  const router = useRouter();
  const pathname = usePathname();
  const [q, setQ] = React.useState(filters.q);
  const data = initial;

  const { navigate } = useQueryNavigate();

  React.useEffect(() => {
    if (q.trim() === filters.q) return;
    const t = window.setTimeout(() => navigate({ q: q.trim() }), 350);
    return () => window.clearTimeout(t);
  }, [q, filters.q, navigate]);

  const qs = React.useMemo(() => {
    const p = new URLSearchParams();
    for (const k of KEYS) if (filters[k]) p.set(k, filters[k]);
    return p.toString();
  }, [filters]);
  const activeFilters = (["kategori", "penyelenggara", "status", "dari", "sampai"] as const).filter((k) => filters[k]).length + (filters.q ? 1 : 0);
  const href = (id: string) => `/kegiatan/${id}?tab=dokumen${qs ? `&kembali=${encodeURIComponent(`/dokumen?${qs}`)}` : `&kembali=${encodeURIComponent("/dokumen")}`}`;

  return (
    <div className="flex flex-col gap-6">
      <section className="glass relative overflow-hidden rounded-[var(--radius-panel)] px-5 py-6 sm:px-8 sm:py-7" aria-labelledby="dc-title">
        <div aria-hidden="true" className="pointer-events-none absolute inset-0">
          <div className="grid-pattern absolute inset-0 [mask-image:linear-gradient(90deg,transparent_45%,#000_100%)]" />
          <div className="absolute -right-24 -top-24 size-72 rounded-full bg-[radial-gradient(circle,var(--glow-gold),transparent_70%)]" />
          <div className="hairline-gold absolute inset-x-8 bottom-0 h-px" />
        </div>
        <div className="relative flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="flex max-w-2xl flex-col gap-1.5">
            <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-accent-fg">Dokumen &amp; Arsip</p>
            <h1 id="dc-title" className="text-[26px] font-semibold leading-tight tracking-[-0.025em] text-fg sm:text-[28px]">
              Dokumen Kegiatan
            </h1>
            <p className="text-sm text-fg-muted">
              {pdfEngine === "browser-print"
                ? "Buka dan cetak / simpan PDF daftar hadir kegiatan yang belum difinalisasi berdasarkan data kehadiran terkini."
                : "Unduh daftar hadir kegiatan yang belum difinalisasi berdasarkan data kehadiran terkini."}
            </p>
          </div>
          <span className="inline-flex w-fit items-center gap-1.5 rounded-full border border-glass-line bg-surface/70 px-3 py-1 text-[12px] text-fg-muted">
            <span aria-hidden="true" className="size-1.5 rounded-full bg-accent" /> Data sebelum finalisasi masih dapat berubah · Kegiatan final tersedia pada tab Arsip final
          </span>
        </div>
      </section>

      <section className="glass rounded-[var(--radius-card)] p-4 sm:p-5" aria-label="Filter dokumen">
        <div className="flex flex-col gap-3">
          <div className="relative">
            <label htmlFor="dc-q" className="sr-only">
              Cari kegiatan
            </label>
            <Search aria-hidden="true" className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-fg-muted" strokeWidth={1.75} />
            <Input id="dc-q" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cari nama kegiatan atau penyelenggara…" className="pl-10" maxLength={100} data-testid="dc-search" />
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Select aria-label="Filter status kegiatan" value={filters.status} onChange={(e) => navigate({ status: e.target.value })} data-testid="dc-status">
              <option value="">Semua status aktif</option>
              <option value="BERLANGSUNG">Berlangsung</option>
              <option value="TERJADWAL">Terjadwal</option>
              <option value="SELESAI">Selesai</option>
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
          <fieldset className="grid gap-3 sm:grid-cols-2" data-testid="dc-period">
            <legend className="sr-only">Periode kegiatan</legend>
            <DateFilter label="Dari tanggal" value={filters.dari} onChange={(v) => navigate({ dari: v })} testId="dc-from" />
            <DateFilter label="Sampai tanggal" value={filters.sampai} onChange={(v) => navigate({ sampai: v })} testId="dc-to" />
          </fieldset>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-glass-line pt-3 text-[12.5px] text-fg-muted">
            <span aria-live="polite" data-testid="dc-count">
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
              >
                <FilterX className="size-3.5" aria-hidden="true" /> Reset filter
              </button>
            ) : null}
          </div>
        </div>
      </section>

      <section className="glass relative overflow-hidden rounded-[var(--radius-card)]" aria-labelledby="dc-list">
        <div className="flex items-center justify-between gap-3 border-b border-glass-line px-4 py-3.5 sm:px-5">
          <h2 id="dc-list" className="text-[15px] font-semibold text-fg">
            Kegiatan
          </h2>
          <span className="text-[12.5px] text-fg-muted">Draf &amp; kegiatan Final tidak ditampilkan di sini</span>
        </div>
        {data.items.length === 0 ? (
          activeFilters ? (
            <EmptyState icon={SearchX} title="Tidak ada kegiatan yang cocok" description="Ubah kata kunci atau reset filter untuk melihat kegiatan lain." action={<Button size="sm" variant="secondary" onClick={() => router.replace(pathname, { scroll: false })}><RotateCcw aria-hidden="true" /> Reset filter</Button>} />
          ) : (
            <EmptyState icon={FolderArchive} title="Belum ada dokumen kegiatan" description="Daftar hadir tersedia setelah kegiatan dipublikasikan." action={<Link href="/kegiatan" className={buttonVariants({ variant: "secondary", size: "sm" })}>Buka daftar Kegiatan</Link>} />
          )
        ) : (
          <>
            <div className="relative hidden overflow-x-auto lg:block">
              <table className="w-full min-w-[680px] table-fixed text-left text-[13px]" data-testid="dc-table">
                <caption className="sr-only">Daftar kegiatan untuk unduhan dokumen, halaman {data.page} dari {data.pageCount}</caption>
                <colgroup>
                  <col className="w-[40%]" />
                  <col className="w-[22%]" />
                  <col className="w-[24%]" />
                  <col className="w-[14%]" />
                </colgroup>
                <thead className="bg-surface-muted/70 text-[11.5px] uppercase tracking-[0.06em] text-fg-muted">
                  <tr>
                    <th scope="col" className="px-5 py-3 font-semibold">Kegiatan</th>
                    <th scope="col" className="px-4 py-3 font-semibold">Tanggal · Kategori</th>
                    <th scope="col" className="px-4 py-3 font-semibold">Dokumen</th>
                    <th scope="col" className="px-5 py-3 text-right font-semibold">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-glass-line">
                  {data.items.map((it) => (
                    <tr key={it.id} className="align-top transition-colors hover:bg-surface/70" data-testid="dc-row">
                      <td className="px-5 py-4">
                        <span className="flex flex-col gap-1">
                          <span className="font-semibold leading-snug text-fg [overflow-wrap:anywhere]">{it.name}</span>
                          <span className="text-[12.5px] text-fg-muted [overflow-wrap:anywhere]">{it.organizerName ?? "—"}</span>
                          <span className="mt-0.5">
                            <PhaseBadge phase={it.phase} />
                          </span>
                        </span>
                      </td>
                      <td className="px-4 py-4">
                        <span className="tabular block text-fg">{dateRange(it.startDate, it.endDate)}</span>
                        <span className="text-[12.5px] text-fg-muted">{it.category}</span>
                      </td>
                      <td className="px-4 py-4">
                        <DocSummary it={it} />
                      </td>
                      <td className="px-5 py-4 text-right">
                        <Link prefetch={false} href={href(it.id)} className={cn(buttonVariants({ variant: "secondary", size: "sm" }), "whitespace-nowrap")} aria-label={`Lihat dokumen ${it.name}`} data-testid="dc-open">
                          Lihat <ArrowRight aria-hidden="true" />
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ul className="divide-y divide-glass-line lg:hidden" aria-label="Daftar kegiatan untuk unduhan dokumen">
              {data.items.map((it) => (
                <li key={it.id} className="flex flex-col gap-3 px-4 py-4 sm:px-5">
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
                  <DocSummary it={it} />
                  <Link prefetch={false} href={href(it.id)} className={cn(buttonVariants({ variant: "secondary", size: "sm" }), "w-full")} aria-label={`Lihat dokumen ${it.name}`}>
                    Lihat dokumen <ArrowRight aria-hidden="true" />
                  </Link>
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
