"use client";

import { Archive, ChevronLeft, ChevronRight, Download, Printer, SearchX } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import type { ArchiveCenterResult } from "@/modules/archive";
import type { PdfEngine } from "@/shared/config/deploy-target";
import { Badge } from "@/shared/ui/badge";
import { Button, buttonVariants } from "@/shared/ui/button";
import { cn } from "@/shared/ui/cn";
import { EmptyState } from "@/shared/ui/empty-state";
import { Input } from "@/shared/ui/field";
import { Select } from "@/shared/ui/select";
import { useAdmin } from "../admin-context";
import { Notice, nf, tanggal } from "../activities/shared";
import { useQueryNavigate } from "../use-query-navigate";
import { followPdfWorker } from "./pdf-worker-client";

type Filters = { q: string; jenis: string; orientasi: string; status: string };
const KIND: Record<string, string> = { PESERTA: "Peserta", PENGAJAR: "Pengajar", UMUM: "Daftar Hadir", NARASUMBER: "Narasumber", SEMINAR_KIT: "Seminar Kit", CHECKIN: "Check-in" };
const STATE = { BERLAKU: ["Berlaku", "gold"], SEBELUMNYA: ["Sebelumnya", "info"], DIGANTIKAN: ["Digantikan", "neutral"] } as const;
const WIB = 7 * 3600_000;
const tanggalWib = (iso: string) => tanggal(new Date(new Date(iso).getTime() + WIB).toISOString().slice(0, 10));
const size = (b: number) => (b >= 1048576 ? `${(b / 1048576).toLocaleString("id-ID", { maximumFractionDigits: 1 })} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

/** Penanda tampilan Pusat Dokumen: dokumen kegiatan (belum final) vs arsip final. */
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

/** M7 / M9.4 — Pusat Arsip: daftar arsip final snapshot & arsip binary PDF legacy (metadata saja). */
export function ArchiveCenter({ data, filters, pdfEngine = "local" }: { data: ArchiveCenterResult; filters: Filters; pdfEngine?: PdfEngine }) {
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

  const hasSnapshot = data.items.some((i) => i.archiveMode === "snapshot");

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
          {pending ? "Memuat…" : `${nf.format(data.total)} ${hasSnapshot || pdfEngine === "browser-print" ? "dokumen arsip" : "berkas arsip"}`}
        </span>
      </section>
      {error ? <Notice tone="danger">{error}</Notice> : null}
      {hasSnapshot && pdfEngine === "unavailable" ? (
        <Notice tone="info" title="Pencetakan PDF sementara dinonaktifkan (mode unavailable)" testId="archive-center-engine-unavailable">
          Seluruh metadata dan riwayat arsip snapshot tetap utuh dan dapat dilihat. Aktifkan kembali mode browser-print untuk mencetak ulang dokumen.
        </Notice>
      ) : null}
      <section className="glass relative overflow-hidden rounded-[var(--radius-card)]" aria-label="Daftar arsip final" aria-busy={pending}>
        {data.items.length === 0 ? (
          <div className="p-6">
            <EmptyState icon={filters.q || filters.jenis || filters.orientasi || filters.status ? SearchX : Archive} title="Belum ada arsip final" description="Arsip tersedia setelah kegiatan difinalisasi." />
          </div>
        ) : (
          <ul className="divide-y divide-glass-line">
            {data.items.map((it) => {
              const isSnap = it.archiveMode === "snapshot";
              const snapOrientation = it.orientation ?? "portrait";
              const snapHref = `/cetak/dokumen?sumber=arsip&kegiatan=${it.activityId}&versi=${it.versionId}&jenis=${it.kind}&orientasi=${snapOrientation}&kembali=${encodeURIComponent("/dokumen")}`;
              return (
                <li key={it.key} className="flex flex-col gap-2 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-5" data-testid="archive-row">
                  <div className="min-w-0">
                    {it.activityDeleted ? (
                      <span className="font-semibold text-fg [overflow-wrap:anywhere]">{it.activityName}</span>
                    ) : (
                      <Link prefetch={false} href={`/kegiatan/${it.activityId}?tab=dokumen&kembali=${encodeURIComponent("/dokumen")}`} className="font-semibold text-fg underline-offset-2 hover:underline [overflow-wrap:anywhere]">
                        {it.activityName}
                      </Link>
                    )}
                    <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[12.5px] text-fg-muted">
                      <Badge tone={STATE[it.state][1]}>
                        Versi {it.versionNo} · {STATE[it.state][0]}
                      </Badge>
                      {isSnap ? (
                        <Badge tone="info">Arsip Snapshot</Badge>
                      ) : hasSnapshot || pdfEngine === "browser-print" ? (
                        <Badge tone="neutral">Arsip PDF Legacy</Badge>
                      ) : null}
                      {it.activityDeleted ? (
                        <Badge tone="neutral" data-testid="archive-deleted">
                          Kegiatan telah dihapus
                        </Badge>
                      ) : null}
                      {isSnap ? (
                        <>
                          {KIND[it.kind] ?? it.kind} · {nf.format(it.sectionCount ?? 0)} bagian · {nf.format(it.rowCount ?? 0)} baris · {nf.format(it.signatureCount ?? 0)} TTD · {tanggalWib(it.finalizedAt)}
                        </>
                      ) : (
                        <>
                          {KIND[it.kind] ?? it.kind} · A4 {it.orientation === "portrait" ? "Portrait" : "Landscape"} · {nf.format(it.pageCount ?? 0)} hal · {size(it.byteSize ?? 0)} · {tanggalWib(it.finalizedAt)}
                        </>
                      )}
                    </p>
                    {isSnap && it.summary ? (
                      <p className="mt-0.5 text-[12px] text-fg-muted">
                        Ringkasan: {nf.format(it.summary.participants)} peserta{it.summary.teachers ? ` · ${nf.format(it.summary.teachers)} pengajar` : ""}
                        {it.summary.speakers ? ` · ${nf.format(it.summary.speakers)} narasumber` : ""} · {nf.format(it.summary.sessions)} sesi · {nf.format(it.summary.activeRecords)} kehadiran aktif
                      </p>
                    ) : null}
                  </div>
                  {isSnap ? (
                    pdfEngine === "unavailable" ? (
                      <Button type="button" size="sm" variant="secondary" className="shrink-0" disabled data-testid="archive-center-print">
                        <Printer aria-hidden="true" /> Cetak Nonaktif
                      </Button>
                    ) : (
                      <a
                        href={snapHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={cn(buttonVariants({ size: "sm", variant: it.state === "BERLAKU" ? "primary" : "secondary" }), "shrink-0")}
                        aria-label={`Cetak atau simpan PDF arsip ${it.activityName} — ${KIND[it.kind] ?? it.kind} (buka di tab baru)`}
                        data-testid="archive-center-print"
                      >
                        <Printer aria-hidden="true" /> Cetak / Simpan PDF
                      </a>
                    )
                  ) : it.archiveId ? (
                    <Button type="button" size="sm" variant={it.state === "BERLAKU" ? "primary" : "secondary"} className="shrink-0" onClick={() => void download(it.activityId, it.archiveId!)} loading={busy === it.archiveId} loadingLabel="Mengunduh…">
                      <Download aria-hidden="true" /> Unduh Arsip
                    </Button>
                  ) : null}
                </li>
              );
            })}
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
      {hasSnapshot || pdfEngine === "browser-print" ? (
        <p className="text-[12px] text-fg-muted">
          Arsip snapshot menyimpan data kegiatan final yang immutable dan dapat dicetak ulang dalam A4 Portrait maupun Landscape. Pilih <strong>Save as PDF / Simpan sebagai PDF</strong> pada dialog cetak browser untuk menyimpan berkas PDF pada perangkat Anda.
        </p>
      ) : null}
    </div>
  );
}
