"use client";

import { CalendarPlus, CalendarRange, ChevronLeft, ChevronRight, Copy, MoreHorizontal, Pencil, Search, SearchX, Trash2 } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { DropdownMenu } from "radix-ui";
import * as React from "react";
import { useQueryNavigate } from "../use-query-navigate";
import { CATEGORIES } from "@/modules/activities/client";
import { Button, buttonVariants } from "@/shared/ui/button";
import { cn } from "@/shared/ui/cn";
import { EmptyState } from "@/shared/ui/empty-state";
import { Input } from "@/shared/ui/field";
import { Select } from "@/shared/ui/select";
import { DeleteActivityDialog } from "./delete-activity-dialog";
import { DuplicateDialog } from "./duplicate-dialog";
import { LifecycleBadge, Notice, nf, PageHero, rentang } from "./shared";

export type ListItem = {
  id: string;
  trial?: "UJI_COBA" | "UJI_COBA_LAMA" | null;
  name: string;
  kind: "PELATIHAN" | "NONPELATIHAN";
  category: string;
  organizerName: string | null;
  startDate: string | null;
  endDate: string | null;
  status: "DRAF" | "DIPUBLIKASIKAN" | "FINAL";
  timeLabel: "TERJADWAL" | "BERLANGSUNG" | "SELESAI" | null;
  participants: number;
  teachers: number;
  sessions: number;
  version: number;
};
export type ListData = { items: ListItem[]; total: number; page: number; pageSize: number; pageCount: number };
export type ListFilters = { q: string; kategori: string; status: string; penyelenggara: string; dari: string; sampai: string };

/** Daftar Kegiatan (FR-ACT-14): filter & paginasi server-side; aksi sesuai status. */
export function ActivityList({ data, filters, organizers }: { data: ListData; filters: ListFilters; organizers: Array<{ id: string; name: string }> }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [q, setQ] = React.useState(filters.q);
  const [ownPending, startTransition] = React.useTransition();
  const [deleting, setDeleting] = React.useState<ListItem | null>(null);
  const [dup, setDup] = React.useState<ListItem | null>(null);
  // Hasil hapus dari Workspace (?dihapus=permanen|logis) — ditampilkan sekali lalu parameter dibersihkan.
  const deletedParam = params.get("dihapus");
  const [toast, setToast] = React.useState<string | null>(deletedParam === "permanen" ? "Draf berhasil dihapus." : deletedParam === "logis" ? "Kegiatan berhasil dihapus. QR tidak dapat digunakan lagi; riwayat dan arsip yang sah tetap tersimpan." : null);
  React.useEffect(() => {
    if (!deletedParam) return;
    const p = new URLSearchParams(params.toString());
    p.delete("dihapus");
    router.replace(`${pathname}${p.toString() ? `?${p}` : ""}`, { scroll: false });
  }, [deletedParam, params, pathname, router]);
  const ids = React.useId();

  const { navigate, pending: navPending } = useQueryNavigate();
  const pending = ownPending || navPending;

  React.useEffect(() => {
    if (q === filters.q) return;
    const t = window.setTimeout(() => navigate({ q: q.trim() || null }), 350);
    return () => window.clearTimeout(t);
  }, [q, filters.q, navigate]);

  const filtered = !!(filters.q || filters.kategori || filters.status || filters.penyelenggara || filters.dari || filters.sampai);
  return (
    <div className="flex flex-col gap-6">
      <PageHero
        eyebrow="Ruang Kerja"
        title="Kegiatan"
        description="Pelatihan dan nonpelatihan: draf, publikasi, jadwal, peserta, dan pengajar."
        actions={
          <Link prefetch={false} href="/kegiatan/baru" className={buttonVariants({ size: "sm" })} data-testid="new-activity">
            <CalendarPlus aria-hidden="true" /> Buat Kegiatan Baru
          </Link>
        }
      />
      <section className="glass rounded-[var(--radius-card)] p-4 sm:p-5" aria-label="Pencarian dan filter">
        <div className="flex flex-col gap-3">
          <div className="relative">
            <label htmlFor={`${ids}-q`} className="sr-only">
              Cari kegiatan
            </label>
            <Search aria-hidden="true" className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-fg-muted" />
            <Input id={`${ids}-q`} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cari nama kegiatan atau penyelenggara…" className="pl-10" autoComplete="off" data-testid="activity-search" />
          </div>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
            <Select aria-label="Filter jenis kegiatan" value={filters.kategori} onChange={(e) => navigate({ kategori: e.target.value || null })}>
              <option value="">Semua jenis kegiatan</option>
              {CATEGORIES.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name}
                </option>
              ))}
            </Select>
            <Select aria-label="Filter status" value={filters.status} onChange={(e) => navigate({ status: e.target.value || null })}>
              <option value="">Semua status</option>
              <option value="DRAF">Draf</option>
              <option value="DIPUBLIKASIKAN">Dipublikasikan</option>
              <option value="TERJADWAL">Terjadwal</option>
              <option value="BERLANGSUNG">Berlangsung</option>
              <option value="SELESAI">Selesai</option>
              <option value="FINAL">Final</option>
            </Select>
            <Select aria-label="Filter penyelenggara" value={filters.penyelenggara} onChange={(e) => navigate({ penyelenggara: e.target.value || null })}>
              <option value="">Semua penyelenggara</option>
              {organizers.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </Select>
            <Input type="date" aria-label="Dari tanggal" value={filters.dari} onChange={(e) => navigate({ dari: e.target.value || null })} className="h-10" />
            <Input type="date" aria-label="Sampai tanggal" value={filters.sampai} onChange={(e) => navigate({ sampai: e.target.value || null })} className="h-10" />
          </div>
          <div className="flex items-center justify-between text-[12.5px] text-fg-muted">
            <span aria-live="polite" data-testid="activity-count">
              {pending ? "Memuat…" : `${nf.format(data.total)} kegiatan`}
            </span>
            {filtered ? (
              <button type="button" className="font-medium text-accent-fg underline-offset-2 hover:underline" onClick={() => { setQ(""); startTransition(() => router.replace(pathname)); }}>
                Hapus filter
              </button>
            ) : null}
          </div>
        </div>
      </section>
      {toast ? <Notice tone="success">{toast}</Notice> : null}
      <section className="glass relative overflow-hidden rounded-[var(--radius-card)]" aria-label="Daftar kegiatan" aria-busy={pending}>
        {data.items.length === 0 ? (
          filtered ? (
            <EmptyState icon={SearchX} title="Tidak ada kegiatan yang cocok" description="Ubah kata kunci atau hapus filter." />
          ) : (
            <EmptyState
              icon={CalendarRange}
              title="Belum ada kegiatan"
              description="Buat kegiatan pelatihan atau nonpelatihan pertama melalui Smart Activity Wizard."
              action={
                <Link prefetch={false} href="/kegiatan/baru" className={buttonVariants({ size: "sm" })}>
                  <CalendarPlus aria-hidden="true" /> Buat Kegiatan Baru
                </Link>
              }
            />
          )
        ) : (
          <div className={cn(pending && "opacity-60")}>
            <div className="relative hidden overflow-x-auto md:block">
              <table className="w-full min-w-[920px] text-left text-[13px]" data-testid="activity-table">
                <caption className="sr-only">Daftar kegiatan, halaman {data.page} dari {data.pageCount}</caption>
                <thead className="bg-surface-muted/70 text-[11.5px] uppercase tracking-[0.06em] text-fg-muted">
                  <tr>
                    <th scope="col" className="px-4 py-3">Kegiatan</th>
                    <th scope="col" className="px-4 py-3">Penyelenggara</th>
                    <th scope="col" className="px-4 py-3">Tanggal</th>
                    <th scope="col" className="px-4 py-3">Status</th>
                    <th scope="col" className="px-4 py-3 text-right">Peserta</th>
                    <th scope="col" className="px-4 py-3 text-right">Pengajar</th>
                    <th scope="col" className="px-4 py-3 text-right">Sesi</th>
                    <th scope="col" className="w-14 px-4 py-3">
                      <span className="sr-only">Aksi</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-glass-line">
                  {data.items.map((a) => (
                    <tr key={a.id} className="bg-surface/35 align-top hover:bg-surface/80">
                      <td className="px-4 py-3">
                        <Link prefetch={false} href={a.status === "DRAF" ? `/kegiatan/${a.id}/wizard` : `/kegiatan/${a.id}`} className="font-medium text-fg underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-focus">
                          {a.name || <span className="italic text-fg-muted">(Nama belum diisi)</span>}
                        </Link>
                        <span className="block text-[12px] text-fg-muted">{a.category}</span>
                      </td>
                      <td className="px-4 py-3 text-fg">{a.organizerName ?? "-"}</td>
                      <td className="px-4 py-3 text-fg">{rentang(a.startDate, a.endDate)}</td>
                      <td className="px-4 py-3">
                        <LifecycleBadge status={a.status} timeLabel={a.timeLabel} />
                      </td>
                      <td className="tabular px-4 py-3 text-right text-fg">{nf.format(a.participants)}</td>
                      <td className="tabular px-4 py-3 text-right text-fg">{a.kind === "PELATIHAN" ? nf.format(a.teachers) : "—"}</td>
                      <td className="tabular px-4 py-3 text-right text-fg">{nf.format(a.sessions)}</td>
                      <td className="px-4 py-2 text-right">
                        <Actions a={a} onDuplicate={() => setDup(a)} onDelete={() => setDeleting(a)} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ul className="divide-y divide-glass-line md:hidden" aria-label="Daftar kegiatan">
              {data.items.map((a) => (
                <li key={a.id} className="flex flex-col gap-1.5 px-4 py-4">
                  <div className="flex items-start justify-between gap-2">
                    <Link prefetch={false} href={a.status === "DRAF" ? `/kegiatan/${a.id}/wizard` : `/kegiatan/${a.id}`} className="font-medium text-fg">
                      {a.name || "(Nama belum diisi)"}
                    </Link>
                    <Actions a={a} onDuplicate={() => setDup(a)} onDelete={() => setDeleting(a)} />
                  </div>
                  <p className="text-[12.5px] text-fg-muted">
                    {a.category} · {rentang(a.startDate, a.endDate)}
                  </p>
                  <span className="flex flex-wrap items-center gap-1.5">
                    <LifecycleBadge status={a.status} timeLabel={a.timeLabel} />
                  </span>
                  <p className="tabular text-[12.5px] text-fg-muted">
                    {nf.format(a.participants)} peserta{a.kind === "PELATIHAN" ? ` · ${nf.format(a.teachers)} pengajar` : ""} · {nf.format(a.sessions)} sesi
                  </p>
                </li>
              ))}
            </ul>
            <nav aria-label="Paginasi" className="flex items-center justify-between gap-3 border-t border-glass-line px-4 py-3 text-[12.5px] text-fg-muted sm:px-5">
              <span className="tabular">
                Halaman {data.page} dari {data.pageCount}
              </span>
              <span className="flex items-center gap-2">
                <Button type="button" variant="secondary" size="sm" aria-label="Halaman sebelumnya" disabled={data.page <= 1 || pending} onClick={() => navigate({ hal: String(data.page - 1) }, false)}>
                  <ChevronLeft aria-hidden="true" />
                </Button>
                <Button type="button" variant="secondary" size="sm" aria-label="Halaman berikutnya" disabled={data.page >= data.pageCount || pending} onClick={() => navigate({ hal: String(data.page + 1) }, false)}>
                  <ChevronRight aria-hidden="true" />
                </Button>
              </span>
            </nav>
          </div>
        )}
      </section>
      {deleting ? (
        <DeleteActivityDialog
          activityId={deleting.id}
          onClose={() => setDeleting(null)}
          onDeleted={(mode, name) => {
            setDeleting(null);
            setToast(mode === "PERMANENT" ? `Draf “${name || "tanpa nama"}” berhasil dihapus.` : `Kegiatan “${name}” berhasil dihapus. QR tidak dapat digunakan lagi.`);
            router.refresh();
          }}
        />
      ) : null}
      {dup ? <DuplicateDialog source={{ id: dup.id, name: dup.name || "Kegiatan", startDate: dup.startDate, endDate: dup.endDate }} onOpenChange={(o) => !o && setDup(null)} /> : null}
    </div>
  );
}

function Actions({ a, onDuplicate, onDelete }: { a: ListItem; onDuplicate: () => void; onDelete: () => void }) {
  const cls = "flex cursor-pointer select-none items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-[13px] text-fg outline-offset-[-2px] data-[highlighted]:bg-accent-soft data-[highlighted]:text-accent-soft-fg";
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger aria-label={`Aksi untuk ${a.name || "draf"}`} className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "size-8")}>
        <MoreHorizontal aria-hidden="true" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={4} className="glass-strong z-50 min-w-[200px] rounded-[12px] p-1">
          <DropdownMenu.Item asChild className={cls}>
            <Link prefetch={false} href={a.status === "DRAF" ? `/kegiatan/${a.id}/wizard` : `/kegiatan/${a.id}`}>
              <Pencil className="size-4" aria-hidden="true" /> {a.status === "DRAF" ? "Lanjutkan draf" : "Buka workspace"}
            </Link>
          </DropdownMenu.Item>
          <DropdownMenu.Item className={cls} onSelect={onDuplicate}>
            <Copy className="size-4" aria-hidden="true" /> Duplikasi…
          </DropdownMenu.Item>
          <DropdownMenu.Separator className="my-1 h-px bg-glass-line" />
          <DropdownMenu.Item className={cn(cls, "text-danger data-[highlighted]:bg-danger-soft data-[highlighted]:text-danger")} onSelect={onDelete} data-testid="action-delete">
            <Trash2 className="size-4" aria-hidden="true" /> Hapus Kegiatan…
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
