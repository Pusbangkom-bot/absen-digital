"use client";

import { Archive, ChevronLeft, ChevronRight, Download, SearchX } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import type { ArchiveCenterResult } from "@/modules/archive";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { cn } from "@/shared/ui/cn";
import { EmptyState } from "@/shared/ui/empty-state";
import { Input } from "@/shared/ui/field";
import { Select } from "@/shared/ui/select";
import { useAdmin } from "../admin-context";
import { Notice, nf, tanggal } from "../activities/shared";
import { useQueryNavigate } from "../use-query-navigate";
import { followPdfWorker } from "./pdf-worker-client";

type Filters = { q: string; jenis: string; orientasi: string; status: string };
const KIND: Record<string, string> = { PESERTA: "Peserta", PENGAJAR: "Pengajar", UMUM: "Daftar Hadir", SEMINAR_KIT: "Seminar Kit", CHECKIN: "Check-in" };
const STATE = { BERLAKU: ["Berlaku", "gold"], SEBELUMNYA: ["Sebelumnya", "info"], DIGANTIKAN: ["Digantikan", "neutral"] } as const;
const WIB = 7 * 3600_000;
const tanggalWib = (iso: string) => tanggal(new Date(new Date(iso).getTime() + WIB).toISOString().slice(0, 10));
const size = (b: number) => (b >= 1048576 ? `${(b / 1048576).toLocaleString("id-ID", { maximumFractionDigits: 1 })} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

/** Penanda tampilan Pusat Dokumen: dokumen kegiatan (dinamis) vs arsip final. */
export function DocumentViewSwitch({ view }: { view: "dokumen" | "arsip" }) {
  const item = (v: "dokumen" | "arsip", label: string) => (
    <Link
      href={v === "arsip" ? "/dokumen?tampil=arsip" : "/dokumen"}
      aria-current={view === v ? "page" : undefined}
      className={cn("inline-flex h-9 items-center rounded-[10px] px-3.5 text-[13px] font-medium focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus", view === v ? "bg-primary text-primary-fg" : "text-fg-muted hover:bg-surface-muted hover:text-fg")}
      data-testid={`doc-view-${v}`}
    >
      {label}
    </Link>
  );
  return (
    <nav aria-label="Tampilan Pusat Dokumen" className="glass flex w-fit gap-1 rounded-[14px] p-1">
      {item("dokumen", "Dokumen kegiatan")}
      {item("arsip", "Arsip final")}
    </nav>
  );
}

/** M7 — Pusat Arsip: daftar arsip final (metadata saja; byte diambil hanya saat Unduh). */
export function ArchiveCenter({ data, filters }: { data: ArchiveCenterResult; filters: Filters }) {
  const { navigate, pending } = useQueryNavigate();
  const { csrfToken } = useAdmin();
  const [q, setQ] = React.useState(filters.q);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (q.trim() === filters.q) return;
    const t = window.setTimeout(() => navigate({ q: q.trim() }), 350);
    return () => window.clearTimeout(t);
  }, [q, filters.q, navigate]);

  async function download(activityId: string, archiveId: string) {
    if (busy) return;
    setBusy(archiveId);
    setError(null);
    try {
      const res = await followPdfWorker(await fetch(`/api/admin/activities/${activityId}/arsip/${archiveId}`, { credentials: "same-origin", headers: { "X-CSRF-Token": csrfToken } }));
      if (!res.ok) {
        const j = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        return setError(j?.error?.message ?? "Arsip gagal diunduh.");
      }
      const name = /filename="([A-Za-z0-9._-]{1,160})"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "Arsip-Final.pdf";
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch {
      setError("Tidak dapat terhubung ke server.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-col gap-4" data-testid="archive-center">
      <section className="glass flex flex-col gap-3 rounded-[var(--radius-card)] p-4 sm:p-5" aria-label="Filter arsip">
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cari nama kegiatan…" aria-label="Cari nama kegiatan" autoComplete="off" data-testid="archive-search" />
        <div className="grid gap-3 sm:grid-cols-3">
          <Select aria-label="Filter jenis dokumen" value={filters.jenis} onChange={(e) => navigate({ jenis: e.target.value })} data-testid="archive-kind">
            <option value="">Semua jenis</option>
            {Object.entries(KIND).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </Select>
          <Select aria-label="Filter orientasi" value={filters.orientasi} onChange={(e) => navigate({ orientasi: e.target.value })}>
            <option value="">Semua orientasi</option>
            <option value="portrait">Portrait</option>
            <option value="landscape">Landscape</option>
          </Select>
          <Select aria-label="Filter status versi" value={filters.status} onChange={(e) => navigate({ status: e.target.value })}>
            <option value="">Semua versi</option>
            <option value="BERLAKU">Versi berlaku</option>
            <option value="LAMA">Versi sebelumnya/digantikan</option>
          </Select>
        </div>
        <span className="text-[12.5px] text-fg-muted" aria-live="polite" data-testid="archive-count">
          {pending ? "Memuat…" : `${nf.format(data.total)} berkas arsip`}
        </span>
      </section>
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <section className="glass relative overflow-hidden rounded-[var(--radius-card)]" aria-label="Daftar arsip final" aria-busy={pending}>
        {data.items.length === 0 ? (
          <div className="p-6">
            <EmptyState icon={filters.q || filters.jenis || filters.orientasi || filters.status ? SearchX : Archive} title="Belum ada arsip final" description="Arsip tersedia setelah kegiatan difinalisasi." />
          </div>
        ) : (
          <ul className="divide-y divide-glass-line">
            {data.items.map((it) => (
              <li key={it.archiveId} className="flex flex-col gap-2 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-5" data-testid="archive-row">
                <div className="min-w-0">
                  {it.activityDeleted ? (
                    <span className="font-semibold text-fg [overflow-wrap:anywhere]">{it.activityName}</span>
                  ) : (
                    <Link prefetch={false} href={`/kegiatan/${it.activityId}?tab=dokumen`} className="font-semibold text-fg underline-offset-2 hover:underline [overflow-wrap:anywhere]">
                      {it.activityName}
                    </Link>
                  )}
                  <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[12.5px] text-fg-muted">
                    <Badge tone={STATE[it.state][1]}>
                      Versi {it.versionNo} · {STATE[it.state][0]}
                    </Badge>
                    {it.activityDeleted ? (
                      <Badge tone="neutral" data-testid="archive-deleted">
                        Kegiatan telah dihapus
                      </Badge>
                    ) : null}
                    {KIND[it.kind] ?? it.kind} · A4 {it.orientation === "portrait" ? "Portrait" : "Landscape"} · {nf.format(it.pageCount)} hal · {size(it.byteSize)} · {tanggalWib(it.finalizedAt)}
                  </p>
                </div>
                <Button type="button" size="sm" variant={it.state === "BERLAKU" ? "primary" : "secondary"} className="shrink-0" onClick={() => void download(it.activityId, it.archiveId)} loading={busy === it.archiveId} loadingLabel="Mengunduh…">
                  <Download aria-hidden="true" /> Unduh Arsip
                </Button>
              </li>
            ))}
          </ul>
        )}
        {data.pageCount > 1 ? (
          <div className="flex items-center justify-between gap-3 border-t border-glass-line px-4 py-3 text-[12.5px] text-fg-muted sm:px-5">
            <span>
              Halaman {nf.format(data.page)} dari {nf.format(data.pageCount)}
            </span>
            <div className="flex gap-2">
              <Button type="button" variant="secondary" size="sm" aria-label="Halaman sebelumnya" disabled={data.page <= 1 || pending} onClick={() => navigate({ hal: String(data.page - 1) }, false)}>
                <ChevronLeft aria-hidden="true" />
              </Button>
              <Button type="button" variant="secondary" size="sm" aria-label="Halaman berikutnya" disabled={data.page >= data.pageCount || pending} onClick={() => navigate({ hal: String(data.page + 1) }, false)}>
                <ChevronRight aria-hidden="true" />
              </Button>
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
}
