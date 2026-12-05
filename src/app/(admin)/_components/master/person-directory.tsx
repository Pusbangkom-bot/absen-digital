"use client";

import {
  ArrowDownAZ,
  ChevronLeft,
  ChevronRight,
  Download,
  FileSpreadsheet,
  ListOrdered,
  MoreHorizontal,
  Pencil,
  Plus,
  Power,
  Search,
  SearchX,
  Trash2,
  UserPlus,
  Users,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { DropdownMenu } from "radix-ui";
import * as React from "react";
import { formatRank, PNS_GRADES, POSITION_LEVEL_LABEL, POSITION_LEVELS, PPPK_GRADES, type PersonKind } from "@/modules/master-data/client";
import { Badge } from "@/shared/ui/badge";
import { Button, buttonVariants } from "@/shared/ui/button";
import { cn } from "@/shared/ui/cn";
import { ConfirmDialog } from "@/shared/ui/dialog";
import { EmptyState } from "@/shared/ui/empty-state";
import { Input } from "@/shared/ui/field";
import { Select } from "@/shared/ui/select";
import { useAdminApi } from "../admin-context";
import { useQueryNavigate } from "../use-query-navigate";
import { BulkDeleteDialog, type BulkFilterInput, type BulkSelection } from "./bulk-delete";
import { PersonFormDialog, type PersonDto } from "./person-form-dialog";
import { UnitCombobox, type UnitOption } from "./unit-combobox";

export type DirectoryData = { items: PersonDto[]; total: number; page: number; pageSize: number; pageCount: number };
export type DirectoryStats = { total: number; active: number; inactive: number; pns: number; pppk: number; noRank: number };
export type DirectoryFilters = { q: string; status: string; level: string; rank: string; unit: string; sort: "admin" | "name"; pageSize: number };

const fmt = new Intl.NumberFormat("id-ID");
const MAX_SELECTED = 500;

/** Checkbox header: tercentang / tidak / sebagian (indeterminate). */
function HeaderCheckbox({ checked, indeterminate, disabled, onChange, label }: { checked: boolean; indeterminate: boolean; disabled?: boolean; onChange: (v: boolean) => void; label: string }) {
  const ref = React.useRef<HTMLInputElement | null>(null);
  React.useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);
  return <input ref={ref} type="checkbox" className="size-4 accent-[#C5A66D]" checked={checked} disabled={disabled} aria-label={label} onChange={(e) => onChange(e.target.checked)} data-testid="select-page" />;
}

function StatTile({ label, value, hint, tone }: { label: string; value: number; hint?: string; tone?: "gold" }) {
  return (
    <div className={cn("relative overflow-hidden rounded-[14px] border border-glass-line bg-surface/60 px-4 py-3.5", tone === "gold" && "border-accent/40")}>
      {tone === "gold" ? <div aria-hidden="true" className="hairline-gold absolute inset-x-3 top-0 h-px" /> : null}
      <dt className="text-[12px] text-fg-muted">{label}</dt>
      <dd className="tabular mt-1 text-[22px] font-semibold leading-none tracking-[-0.02em] text-fg">{fmt.format(value)}</dd>
      {hint ? <dd className="mt-1 text-[11.5px] text-fg-muted">{hint}</dd> : null}
    </div>
  );
}

export function PersonDirectory({
  kind,
  data: serverData,
  stats,
  filters,
  unitFilter,
}: {
  kind: PersonKind;
  data: DirectoryData;
  stats: DirectoryStats;
  filters: DirectoryFilters;
  unitFilter: UnitOption | null;
}) {
  const internal = kind === "INTERNAL";
  const router = useRouter();
  const api = useAdminApi();
  const [pending, startTransition] = React.useTransition();
  const [q, setQ] = React.useState(filters.q);
  const [formOpen, setFormOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<PersonDto | null>(null);
  const [formKey, setFormKey] = React.useState(0);
  const [toast, setToast] = React.useState<string | null>(null);
  const [confirm, setConfirm] = React.useState<null | { type: "delete" | "deactivate" | "activate"; person: PersonDto; deletable?: boolean; checking?: boolean }>(null);
  const [actionBusy, setActionBusy] = React.useState(false);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const searchId = React.useId();
  // ── Seleksi massal (internal saja; ID stabil, tidak disimpan antar peramban) ──
  const [sel, setSel] = React.useState<BulkSelection>({ mode: "ids", ids: new Map() });
  const [selNotice, setSelNotice] = React.useState<string | null>(null);
  const [bulk, setBulk] = React.useState<null | { selection: BulkSelection; filter: BulkFilterInput }>(null);

  // Navigasi filter: dasar = target navigasi terakhir yang belum selesai (bukan parameter basi).
  const { navigate, pending: navPending } = useQueryNavigate();

  // Kata kunci berisi deret angka (mis. NIP) TIDAK pernah dimasukkan ke URL (riwayat/log):
  // dicari lewat body POST dan ditampilkan di klien. Kata kunci lain memakai URL (server-side render).
  const qSensitive = /\d{6,}/.test(q.replace(/\s+/g, ""));
  const [privateData, setPrivateData] = React.useState<DirectoryData | null>(null);
  const [privateBusy, setPrivateBusy] = React.useState(false);
  const runPrivate = React.useCallback(
    async (page: number) => {
      setPrivateBusy(true);
      const res = await api<DirectoryData>("/api/admin/master/persons/search", {
        method: "POST",
        body: { kind, q: q.trim(), status: filters.status || null, level: filters.level || null, rank: filters.rank || null, unit: filters.unit || null, sort: filters.sort, page, pageSize: filters.pageSize },
      });
      setPrivateBusy(false);
      if (res.ok) setPrivateData(res.data);
    },
    [api, kind, q, filters.status, filters.level, filters.rank, filters.unit, filters.sort, filters.pageSize],
  );
  const data = qSensitive && privateData ? privateData : serverData;

  // Pencarian dengan jeda (debounce).
  React.useEffect(() => {
    if (qSensitive) {
      const t = window.setTimeout(() => {
        if (filters.q) navigate({ q: null });
        void runPrivate(1);
      }, 350);
      return () => window.clearTimeout(t);
    }
    if (q === filters.q) return;
    const t = window.setTimeout(() => navigate({ q: q.trim() || null }), 350);
    return () => window.clearTimeout(t);
  }, [q, qSensitive, filters.q, navigate, runPrivate]);

  const refresh = React.useCallback(() => {
    startTransition(() => router.refresh());
    if (qSensitive) void runPrivate(data.page);
  }, [router, qSensitive, runPrivate, data.page]);
  const goPage = (page: number) => (qSensitive ? void runPrivate(page) : navigate({ hal: String(page) }, false));
  const busy = pending || navPending || privateBusy;

  React.useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 4000);
    return () => window.clearTimeout(t);
  }, [toast]);

  function openCreate() {
    setEditing(null);
    setFormKey((k) => k + 1);
    setFormOpen(true);
  }
  function openEdit(p: PersonDto) {
    setEditing(p);
    setFormKey((k) => k + 1);
    setFormOpen(true);
  }

  async function askDelete(p: PersonDto) {
    setActionError(null);
    setConfirm({ type: "delete", person: p, checking: true });
    const res = await api<{ usage: { deletable: boolean } }>(`/api/admin/master/persons/${p.id}`);
    setConfirm({ type: "delete", person: p, deletable: res.ok ? res.data.usage.deletable : false, checking: false });
  }

  async function runAction() {
    if (!confirm) return;
    setActionBusy(true);
    setActionError(null);
    const { person, type } = confirm;
    const body = type === "delete" ? { action: "delete", version: person.version, confirm: true } : { action: type, version: person.version };
    const res = await api(`/api/admin/master/persons/${person.id}`, { method: "POST", body });
    setActionBusy(false);
    if (!res.ok) {
      setActionError(res.message);
      return;
    }
    setConfirm(null);
    if (type === "delete" && sel.mode === "ids" && sel.ids.has(person.id)) {
      const next = new Map(sel.ids);
      next.delete(person.id);
      setSel({ mode: "ids", ids: next });
    }
    setToast(type === "delete" ? `${person.name} dihapus permanen.` : type === "deactivate" ? `${person.name} dinonaktifkan.` : `${person.name} diaktifkan kembali.`);
    refresh();
  }

  // Cakupan filter berubah → pilihan direset (tidak pernah diperluas/dipersempit diam-diam).
  const qApplied = qSensitive ? q.trim() : filters.q;
  const filterKey = JSON.stringify([qApplied, filters.status, filters.level, filters.rank, filters.unit]);
  const [selKey, setSelKey] = React.useState(filterKey);
  const selCount = sel.mode === "filter" ? sel.total : sel.ids.size;
  if (selKey !== filterKey) {
    setSelKey(filterKey);
    if (selCount > 0) {
      setSel({ mode: "ids", ids: new Map() });
      setSelNotice("Pilihan dibatalkan karena pencarian atau filter berubah.");
    }
  }
  const pageIds = data.items.map((p) => p.id);
  const pageSelected = sel.mode === "filter" ? pageIds.length : pageIds.filter((id) => sel.ids.has(id)).length;
  function toggleRow(p: PersonDto, on: boolean) {
    if (sel.mode !== "ids") return;
    const next = new Map(sel.ids);
    if (on) {
      if (next.size >= MAX_SELECTED) {
        setSelNotice(`Pilihan per baris maksimal ${MAX_SELECTED}. Gunakan "Pilih semua hasil filter" untuk cakupan yang lebih besar.`);
        return;
      }
      next.set(p.id, p.name);
    } else next.delete(p.id);
    setSelNotice(null);
    setSel({ mode: "ids", ids: next });
  }
  function togglePage(on: boolean) {
    if (sel.mode !== "ids") return;
    const next = new Map(sel.ids);
    for (const p of data.items) {
      if (on && next.size < MAX_SELECTED) next.set(p.id, p.name);
      if (!on) next.delete(p.id);
    }
    setSelNotice(null);
    setSel({ mode: "ids", ids: next });
  }
  function clearSelection() {
    setSel({ mode: "ids", ids: new Map() });
    setSelNotice(null);
  }
  const currentFilter: BulkFilterInput = { q: qApplied || null, status: filters.status || null, level: filters.level || null, rank: filters.rank || null, unit: filters.unit || null };

  const label = internal ? "pegawai" : "data eksternal";
  const filtered = !!(filters.q || qSensitive || filters.status || filters.level || filters.rank || filters.unit);
  const from = data.total === 0 ? 0 : (data.page - 1) * data.pageSize + 1;
  const to = Math.min(data.total, data.page * data.pageSize);

  return (
    <div className="flex flex-col gap-6">
      {/* Kepala halaman */}
      <section className="glass relative overflow-hidden rounded-[var(--radius-panel)] px-6 py-6 sm:px-8 sm:py-7">
        <div aria-hidden="true" className="pointer-events-none absolute inset-0">
          <div className="grid-pattern absolute inset-0 [mask-image:linear-gradient(90deg,transparent_40%,#000_100%)]" />
          <div className="absolute -right-20 -top-24 size-72 rounded-full bg-[radial-gradient(circle,var(--glow-gold),transparent_70%)]" />
          <div className="hairline-gold absolute inset-x-8 bottom-0 h-px" />
        </div>
        <div className="relative flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div className="flex max-w-2xl flex-col gap-1.5">
            <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-accent-fg">Master Data</p>
            <h1 className="text-[28px] font-semibold leading-tight tracking-[-0.025em] text-fg">{internal ? "Database Pegawai" : "Database Eksternal"}</h1>
            <p className="text-sm text-fg-muted">
              {internal
                ? "Data induk pegawai Setjen DPR RI untuk pemilihan peserta dan daftar hadir. Urutan bawaan mengikuti hierarki administratif."
                : "Data induk peserta dari luar Setjen DPR RI, ASN maupun non-ASN. Instansi diisi teks bebas."}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <a href={`/api/admin/master/template?kind=${kind}`} className={buttonVariants({ variant: "secondary", size: "sm" })} download>
              <Download aria-hidden="true" /> Unduh Template
            </a>
            <Link href={internal ? "/pegawai/impor" : "/eksternal/impor"} className={buttonVariants({ variant: "secondary", size: "sm" })}>
              <FileSpreadsheet aria-hidden="true" /> Impor Excel
            </Link>
            <Button size="sm" onClick={openCreate}>
              <Plus aria-hidden="true" /> {internal ? "Tambah Pegawai" : "Tambah Data"}
            </Button>
          </div>
        </div>
        <dl className="relative mt-6 grid grid-cols-2 gap-3 md:grid-cols-4" aria-label="Ringkasan jumlah data">
          <StatTile label={internal ? "Total pegawai" : "Total data"} value={stats.total} tone="gold" />
          <StatTile label="Aktif" value={stats.active} hint={`${fmt.format(stats.inactive)} nonaktif`} />
          <StatTile label="Golongan PNS" value={stats.pns} />
          <StatTile label="Golongan PPPK" value={stats.pppk} hint={`${fmt.format(stats.noRank)} tanpa golongan`} />
        </dl>
      </section>

      {/* Toolbar */}
      <section className="glass rounded-[var(--radius-card)] p-4 sm:p-5" aria-label="Pencarian dan filter">
        <div className="flex flex-col gap-3">
          <div className="relative">
            <label htmlFor={searchId} className="sr-only">
              Cari {label}
            </label>
            <Search aria-hidden="true" className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-fg-muted" strokeWidth={1.75} />
            <Input
              id={searchId}
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={internal ? "Cari nama, NIP, jabatan, atau unit kerja…" : "Cari nama, NIP, jabatan, atau instansi…"}
              className="pl-10"
              maxLength={100}
              data-testid="directory-search"
            />
          </div>
          <div className={cn("grid gap-3 sm:grid-cols-2", internal ? "xl:grid-cols-[repeat(3,minmax(0,1fr))_minmax(0,1.6fr)]" : "xl:grid-cols-3")}>
            <Select aria-label="Filter status" value={filters.status} onChange={(e) => navigate({ status: e.target.value || null })}>
              <option value="">Semua status</option>
              <option value="ACTIVE">Aktif</option>
              <option value="INACTIVE">Nonaktif</option>
            </Select>
            <Select aria-label="Filter tingkat jabatan" value={filters.level} onChange={(e) => navigate({ tingkat: e.target.value || null })}>
              <option value="">Semua tingkat jabatan</option>
              {POSITION_LEVELS.map((l) => (
                <option key={l} value={l}>
                  {POSITION_LEVEL_LABEL[l]}
                </option>
              ))}
            </Select>
            <Select aria-label="Filter golongan" value={filters.rank} onChange={(e) => navigate({ gol: e.target.value || null })}>
              <option value="">Semua golongan</option>
              <option value="PNS">PNS (semua)</option>
              <option value="PPPK">PPPK (semua)</option>
              <option value="NONE">Tanpa golongan</option>
              <optgroup label="PNS">
                {PNS_GRADES.map((g) => (
                  <option key={g} value={`PNS:${g}`}>
                    {g}
                  </option>
                ))}
              </optgroup>
              <optgroup label="PPPK">
                {PPPK_GRADES.map((g) => (
                  <option key={g} value={`PPPK:${g}`}>
                    PPPK {g}
                  </option>
                ))}
              </optgroup>
            </Select>
            {internal ? (
              <UnitCombobox
                id={`${searchId}-unit`}
                label="Filter unit kerja"
                compact
                allowClear
                value={unitFilter}
                placeholder="Semua unit kerja"
                onChange={(u) => navigate({ unit: u?.id ?? null })}
              />
            ) : null}
          </div>
          <div className="flex flex-col gap-2 border-t border-glass-line pt-3 sm:flex-row sm:items-center sm:justify-between">
            <div role="group" aria-label="Urutan" className="inline-flex w-fit rounded-[10px] border border-glass-line bg-surface/60 p-0.5">
              {(
                [
                  { v: "admin", label: "Urutan administratif", icon: ListOrdered },
                  { v: "name", label: "Nama A–Z", icon: ArrowDownAZ },
                ] as const
              ).map(({ v, label: l, icon: Icon }) => (
                <button
                  key={v}
                  type="button"
                  aria-pressed={filters.sort === v}
                  onClick={() => navigate({ urut: v === "admin" ? null : v })}
                  className={cn(
                    "inline-flex h-8 items-center gap-1.5 rounded-[8px] px-3 text-[12.5px] font-medium transition-colors",
                    "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus",
                    filters.sort === v ? "bg-primary text-primary-fg shadow-sm" : "text-fg-muted hover:text-fg",
                  )}
                >
                  <Icon className="size-3.5" aria-hidden="true" /> {l}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-3 text-[12.5px] text-fg-muted">
              {filtered ? (
                <button
                  type="button"
                  className="rounded-[6px] font-medium text-accent-fg underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-focus"
                  onClick={() => {
                    setQ("");
                    navigate({ q: null, status: null, tingkat: null, gol: null, unit: null });
                  }}
                >
                  Hapus filter
                </button>
              ) : null}
              <span aria-live="polite" data-testid="directory-count">
                {busy ? "Memuat…" : `${fmt.format(data.total)} ${label}`}
              </span>
            </div>
          </div>
        </div>
      </section>

      {toast ? (
        <div role="status" className="glass-strong fixed bottom-5 right-5 z-50 max-w-sm rounded-[12px] border-l-[3px] border-l-success px-4 py-3 text-[13px] text-fg">
          {toast}
        </div>
      ) : null}

      {internal && data.items.length > 0 ? (
        <section className="glass flex flex-col gap-2 rounded-[var(--radius-card)] px-4 py-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:px-5" aria-label="Pilihan massal" data-testid="bulk-bar">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
            <span className="font-medium text-fg" aria-live="polite" data-testid="selected-count">
              {fmt.format(selCount)} dipilih
            </span>
            <span className="text-fg-muted" data-testid="selected-scope">
              {sel.mode === "filter" ? (filtered ? "Cakupan: seluruh hasil filter (lintas halaman)" : "Cakupan: seluruh Database Pegawai") : selCount > 0 ? "Cakupan: baris yang dicentang (dapat lintas halaman)" : "Centang baris atau pilih seluruh hasil."}
            </span>
            {selNotice ? <span className="text-[12.5px] text-fg" role="status">{selNotice}</span> : null}
          </div>
          <div className="flex flex-wrap gap-2">
            {sel.mode === "ids" ? (
              <Button type="button" variant="secondary" size="sm" onClick={() => { setSel({ mode: "filter", total: data.total }); setSelNotice(null); }} data-testid="select-all-filtered">
                {filtered ? `Pilih semua ${fmt.format(data.total)} hasil filter` : `Pilih seluruh ${fmt.format(data.total)} pegawai`}
              </Button>
            ) : null}
            {selCount > 0 ? (
              <Button type="button" variant="ghost" size="sm" onClick={clearSelection} data-testid="clear-selection">
                Batalkan Pilihan
              </Button>
            ) : null}
            <Button type="button" variant="destructive" size="sm" disabled={selCount === 0} onClick={() => setBulk({ selection: sel, filter: currentFilter })} data-testid="bulk-delete">
              <Trash2 aria-hidden="true" /> Hapus terpilih
            </Button>
          </div>
        </section>
      ) : null}

      {/* Tabel / kartu */}
      <section className="glass relative overflow-hidden rounded-[var(--radius-card)]" aria-labelledby="judul-daftar" aria-busy={busy}>
        <h2 id="judul-daftar" className="sr-only">
          Daftar {label}
        </h2>
        {data.items.length === 0 ? (
          filtered ? (
            <EmptyState icon={SearchX} title="Tidak ada data yang cocok" description="Ubah kata kunci atau hapus filter untuk melihat data lainnya." />
          ) : (
            <EmptyState
              icon={internal ? Users : UserPlus}
              title={internal ? "Belum ada data pegawai" : "Belum ada data eksternal"}
              description={internal ? "Impor database pegawai dari Excel atau tambahkan pegawai satu per satu." : "Impor data peserta eksternal dari Excel atau tambahkan secara manual."}
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  <Link href={internal ? "/pegawai/impor" : "/eksternal/impor"} className={buttonVariants({ variant: "secondary", size: "sm" })}>
                    <FileSpreadsheet aria-hidden="true" /> Impor Excel
                  </Link>
                  <Button size="sm" onClick={openCreate}>
                    <Plus aria-hidden="true" /> {internal ? "Tambah Pegawai" : "Tambah Data"}
                  </Button>
                </div>
              }
            />
          )
        ) : (
          <>
            <div className={cn("transition-opacity duration-150", busy && "opacity-55")}>
              {/* Desktop */}
              <div className="relative hidden overflow-x-auto md:block">
                <table className="w-full min-w-[1000px] text-left text-[13px]" data-testid="person-table">
                  <caption className="sr-only">
                    Daftar {label}, {filters.sort === "name" ? "urut nama A–Z" : "urutan administratif"}, halaman {data.page} dari {data.pageCount}
                  </caption>
                  <thead className="bg-surface-muted/70 text-[12px] uppercase tracking-[0.06em] text-fg-muted">
                    {internal ? (
                      <tr>
                        <th scope="col" className="w-10 py-3 pl-4 pr-1">
                          <HeaderCheckbox
                            checked={pageIds.length > 0 && pageSelected === pageIds.length}
                            indeterminate={pageSelected > 0 && pageSelected < pageIds.length}
                            disabled={sel.mode === "filter"}
                            onChange={togglePage}
                            label="Pilih semua baris di halaman ini"
                          />
                        </th>
                        <th scope="col" className="w-12 px-3 py-3 font-semibold">No.</th>
                        <th scope="col" className="px-4 py-3 font-semibold">Nama</th>
                        <th scope="col" className="px-4 py-3 font-semibold">NIP</th>
                        <th scope="col" className="px-4 py-3 font-semibold">Golongan</th>
                        <th scope="col" className="px-4 py-3 font-semibold">Jabatan</th>
                        <th scope="col" className="px-4 py-3 font-semibold">Unit Kerja</th>
                        <th scope="col" className="px-4 py-3 font-semibold">Status</th>
                        <th scope="col" className="w-14 px-4 py-3 text-right font-semibold">Aksi</th>
                      </tr>
                    ) : (
                      <tr>
                        <th scope="col" className="w-12 px-4 py-3 font-semibold">No.</th>
                        <th scope="col" className="px-4 py-3 font-semibold">Nama</th>
                        <th scope="col" className="px-4 py-3 font-semibold">NIP</th>
                        <th scope="col" className="px-4 py-3 font-semibold">Jabatan</th>
                        <th scope="col" className="px-4 py-3 font-semibold">Instansi</th>
                        <th scope="col" className="px-4 py-3 font-semibold">Golongan</th>
                        <th scope="col" className="px-4 py-3 font-semibold">Status</th>
                        <th scope="col" className="w-14 px-4 py-3 text-right font-semibold">
                          <span className="sr-only">Aksi</span>
                        </th>
                      </tr>
                    )}
                  </thead>
                  <tbody className="divide-y divide-glass-line">
                    {data.items.map((p, i) => (
                      <tr key={p.id} className="bg-surface/35 align-top transition-colors hover:bg-surface/80" data-selected={internal && (sel.mode === "filter" || sel.ids.has(p.id)) ? "true" : undefined}>
                        {internal ? (
                          <td className="py-3 pl-4 pr-1">
                            <input
                              type="checkbox"
                              className="size-4 accent-[#C5A66D]"
                              checked={sel.mode === "filter" || sel.ids.has(p.id)}
                              disabled={sel.mode === "filter"}
                              onChange={(e) => toggleRow(p, e.target.checked)}
                              aria-label={`Pilih ${p.name}`}
                              data-testid="select-row"
                            />
                          </td>
                        ) : null}
                        <td className={cn("tabular py-3 text-fg-muted", internal ? "px-3" : "px-4")}>{from + i}</td>
                        <td className="px-4 py-3">
                          <span className="font-medium text-fg">{p.name}</span>
                        </td>
                        <td className="tabular whitespace-nowrap px-4 py-3 text-fg">{p.nip ?? <span className="text-fg-muted">-</span>}</td>
                        {internal ? <td className="tabular whitespace-nowrap px-4 py-3 text-fg">{formatRank(p.rankScheme && p.rankGrade ? { scheme: p.rankScheme, grade: p.rankGrade } : null)}</td> : null}
                        <td className="px-4 py-3 text-fg">
                          <span className="block">{p.positionTitle}</span>
                          {p.positionLevel !== "NON_ESELON" || p.positionLevelSource === "MANUAL" ? (
                            <span className="mt-1 inline-flex gap-1">
                              <Badge tone="gold">{POSITION_LEVEL_LABEL[p.positionLevel]}</Badge>
                              {p.positionLevelSource === "MANUAL" ? <Badge tone="info">koreksi manual</Badge> : null}
                            </span>
                          ) : null}
                        </td>
                        <td className="px-4 py-3 text-fg">{internal ? p.workUnitName : p.institution}</td>
                        {!internal ? <td className="tabular whitespace-nowrap px-4 py-3 text-fg">{formatRank(p.rankScheme && p.rankGrade ? { scheme: p.rankScheme, grade: p.rankGrade } : null)}</td> : null}
                        <td className="px-4 py-3">
                          <Badge tone={p.status === "ACTIVE" ? "success" : "neutral"} dot>
                            {p.status === "ACTIVE" ? "Aktif" : "Nonaktif"}
                          </Badge>
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <RowMenu person={p} onEdit={openEdit} onToggle={(x) => { setActionError(null); setConfirm({ type: x.status === "ACTIVE" ? "deactivate" : "activate", person: x }); }} onDelete={askDelete} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {/* Ponsel: kartu */}
              <ul className="divide-y divide-glass-line md:hidden" aria-label={`Daftar ${label}`}>
                {data.items.map((p, i) => (
                  <li key={p.id} className="flex gap-3 px-4 py-4">
                    {internal ? (
                      <label className="-m-2 flex size-10 shrink-0 items-start justify-center p-2">
                        <input
                          type="checkbox"
                          className="size-5 accent-[#C5A66D]"
                          checked={sel.mode === "filter" || sel.ids.has(p.id)}
                          disabled={sel.mode === "filter"}
                          onChange={(e) => toggleRow(p, e.target.checked)}
                          aria-label={`Pilih ${p.name}`}
                        />
                      </label>
                    ) : null}
                    <span className="tabular w-7 shrink-0 pt-0.5 text-[12px] text-fg-muted">{from + i}.</span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <p className="font-medium text-fg">{p.name}</p>
                        <RowMenu person={p} onEdit={openEdit} onToggle={(x) => { setActionError(null); setConfirm({ type: x.status === "ACTIVE" ? "deactivate" : "activate", person: x }); }} onDelete={askDelete} />
                      </div>
                      <dl className="mt-1.5 grid grid-cols-[88px_minmax(0,1fr)] gap-x-2 gap-y-1 text-[12.5px]">
                        <dt className="text-fg-muted">NIP</dt>
                        <dd className="tabular break-all text-fg">{p.nip ?? "-"}</dd>
                        {internal ? (
                          <>
                            <dt className="text-fg-muted">Golongan</dt>
                            <dd className="text-fg">{formatRank(p.rankScheme && p.rankGrade ? { scheme: p.rankScheme, grade: p.rankGrade } : null)}</dd>
                          </>
                        ) : null}
                        <dt className="text-fg-muted">Jabatan</dt>
                        <dd className="text-fg">
                          {p.positionTitle}
                          {p.positionLevel !== "NON_ESELON" ? <span className="text-fg-muted"> · {POSITION_LEVEL_LABEL[p.positionLevel]}</span> : null}
                        </dd>
                        <dt className="text-fg-muted">{internal ? "Unit Kerja" : "Instansi"}</dt>
                        <dd className="text-fg">{internal ? p.workUnitName : p.institution}</dd>
                        {!internal ? (
                          <>
                            <dt className="text-fg-muted">Golongan</dt>
                            <dd className="text-fg">{formatRank(p.rankScheme && p.rankGrade ? { scheme: p.rankScheme, grade: p.rankGrade } : null)}</dd>
                          </>
                        ) : null}
                        <dt className="text-fg-muted">Status</dt>
                        <dd>
                          <Badge tone={p.status === "ACTIVE" ? "success" : "neutral"} dot>
                            {p.status === "ACTIVE" ? "Aktif" : "Nonaktif"}
                          </Badge>
                        </dd>
                      </dl>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
            {/* Paginasi */}
            <nav aria-label="Paginasi" className="flex flex-col gap-3 border-t border-glass-line px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
              <p className="tabular text-[12.5px] text-fg-muted">
                Menampilkan {fmt.format(from)}–{fmt.format(to)} dari {fmt.format(data.total)}
              </p>
              <div className="flex items-center gap-2">
                <Select aria-label="Jumlah baris per halaman" wrapperClassName="w-auto" className="h-9 w-[92px]" value={String(filters.pageSize)} onChange={(e) => navigate({ per: e.target.value === "25" ? null : e.target.value })}>
                  {[25, 50, 100].map((n) => (
                    <option key={n} value={n}>
                      {n} / hal
                    </option>
                  ))}
                </Select>
                <Button variant="secondary" size="sm" aria-label="Halaman sebelumnya" disabled={data.page <= 1 || busy} onClick={() => goPage(data.page - 1)}>
                  <ChevronLeft aria-hidden="true" />
                </Button>
                <span className="tabular min-w-[84px] text-center text-[12.5px] text-fg" aria-current="page">
                  {data.page} / {data.pageCount}
                </span>
                <Button variant="secondary" size="sm" aria-label="Halaman berikutnya" disabled={data.page >= data.pageCount || busy} onClick={() => goPage(data.page + 1)}>
                  <ChevronRight aria-hidden="true" />
                </Button>
              </div>
            </nav>
          </>
        )}
      </section>

      {formOpen ? (
        <PersonFormDialog
          key={formKey}
          kind={kind}
          open={formOpen}
          onOpenChange={setFormOpen}
          person={editing}
          onSaved={(p, mode) => {
            setFormOpen(false);
            setToast(mode === "create" ? `${p.name} ditambahkan.` : `Perubahan ${p.name} disimpan.`);
            refresh();
          }}
        />
      ) : null}

      {bulk ? (
        <BulkDeleteDialog
          selection={bulk.selection}
          filter={bulk.filter}
          onClose={() => setBulk(null)}
          onDone={(n) => {
            setBulk(null);
            clearSelection();
            setToast(`${fmt.format(n)} pegawai dihapus permanen.`);
            refresh();
          }}
        />
      ) : null}

      {confirm ? (
        <ConfirmDialog
          open
          onOpenChange={(o) => !o && setConfirm(null)}
          tone={confirm.type === "activate" ? "primary" : "danger"}
          title={
            confirm.type === "delete"
              ? "Hapus permanen data ini?"
              : confirm.type === "deactivate"
                ? "Nonaktifkan data ini?"
                : "Aktifkan kembali data ini?"
          }
          confirmLabel={confirm.type === "delete" ? (confirm.deletable === false ? "Nonaktifkan sebagai gantinya" : "Hapus permanen") : confirm.type === "deactivate" ? "Nonaktifkan" : "Aktifkan"}
          busy={actionBusy || !!confirm.checking}
          error={actionError}
          onConfirm={() => {
            if (confirm.type === "delete" && confirm.deletable === false) {
              setActionError(null);
              setConfirm({ type: "deactivate", person: confirm.person });
              return;
            }
            void runAction();
          }}
          description={
            confirm.type === "delete" ? (
              confirm.checking ? (
                <span>Memeriksa apakah data pernah digunakan…</span>
              ) : confirm.deletable ? (
                <span>
                  <strong className="text-fg">{confirm.person.name}</strong> belum pernah digunakan dalam kegiatan atau daftar hadir sehingga dapat dihapus permanen. Tindakan ini dicatat di log audit dan tidak dapat dibatalkan.
                </span>
              ) : (
                <span>
                  <strong className="text-fg">{confirm.person.name}</strong> sudah pernah digunakan sehingga tidak dapat dihapus permanen agar riwayat tetap utuh. Nonaktifkan sebagai gantinya.
                </span>
              )
            ) : confirm.type === "deactivate" ? (
              <span>
                <strong className="text-fg">{confirm.person.name}</strong> tidak dapat dipilih untuk kegiatan baru. Riwayat kegiatan, daftar hadir, dan dokumen tetap tersimpan.
              </span>
            ) : (
              <span>
                <strong className="text-fg">{confirm.person.name}</strong> dapat dipilih kembali untuk kegiatan baru.
              </span>
            )
          }
        />
      ) : null}
    </div>
  );
}

function RowMenu({ person, onEdit, onToggle, onDelete }: { person: PersonDto; onEdit: (p: PersonDto) => void; onToggle: (p: PersonDto) => void; onDelete: (p: PersonDto) => void }) {
  const item =
    "flex cursor-pointer select-none items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-[13px] text-fg outline-offset-[-2px] data-[highlighted]:bg-accent-soft data-[highlighted]:text-accent-soft-fg";
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger aria-label={`Aksi untuk ${person.name}`} className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "size-8")}>
        <MoreHorizontal aria-hidden="true" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={4} className="glass-strong z-50 min-w-[210px] rounded-[12px] p-1 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95">
          <DropdownMenu.Item className={item} onSelect={() => onEdit(person)}>
            <Pencil className="size-4" aria-hidden="true" /> Ubah data
          </DropdownMenu.Item>
          <DropdownMenu.Item className={item} onSelect={() => onToggle(person)}>
            <Power className="size-4" aria-hidden="true" /> {person.status === "ACTIVE" ? "Nonaktifkan" : "Aktifkan kembali"}
          </DropdownMenu.Item>
          <DropdownMenu.Separator className="my-1 h-px bg-glass-line" />
          <DropdownMenu.Item className={cn(item, "text-danger data-[highlighted]:bg-danger-soft data-[highlighted]:text-danger")} onSelect={() => onDelete(person)}>
            <Trash2 className="size-4" aria-hidden="true" /> Hapus permanen…
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
