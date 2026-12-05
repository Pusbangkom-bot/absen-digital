"use client";

import { ArrowUpFromLine, Building, Check, ChevronLeft, ChevronRight, ListOrdered, MoreHorizontal, RefreshCw, Search, SortAsc, UserMinus, UserPlus, Users } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import * as React from "react";
import type { AttendanceProgress, AuxRowStatus, FormType } from "@/modules/activities/client";
import { formatRank, POSITION_LEVEL_LABEL, type PositionLevel } from "@/modules/master-data/client";
import { Badge } from "@/shared/ui/badge";
import { Button, buttonVariants } from "@/shared/ui/button";
import { cn } from "@/shared/ui/cn";
import { ConfirmDialog } from "@/shared/ui/dialog";
import { EmptyState } from "@/shared/ui/empty-state";
import { Input } from "@/shared/ui/field";
import { useAdminApi } from "../admin-context";
import { ManualEntryDialog, MasterPickerDialog, RefreshDialog, resultText, UnitAddDialog } from "./roster-dialogs";
import { Notice, nf, ReasonField } from "./shared";

export type RosterItem = {
  id: string;
  origin: "MASTER" | "MANUAL" | "LAINNYA";
  personId: string | null;
  personKind: "INTERNAL" | "EXTERNAL";
  name: string;
  nip: string | null;
  positionTitle: string;
  unitName: string;
  positionLevel: PositionLevel;
  rankScheme: "PNS" | "PPPK" | null;
  rankGrade: string | null;
  addedAt: string;
  addedAfterPublish: boolean;
  status: "ACTIVE" | "REMOVED";
  version: number;
  personInactive: boolean;
  assignmentCount: number;
  attendanceCount: number;
  otherMasterMatch: boolean;
  otherPossibleDuplicate: boolean;
  progress: AttendanceProgress;
  /** M6.1: indikator ringkas Seminar Kit / Check-in (hanya form PESERTA pelatihan dengan form pendukung aktif). */
  aux?: AuxRowStatus;
};

const KIT_TEXT = { LENGKAP: ["Lengkap", "success"], SEBAGIAN: ["Sebagian", "warning"], BELUM: ["Belum mengisi", "neutral"], BELUM_DIBUKA: ["Belum dibuka", "info"], TIDAK_SIAP: ["Belum siap", "info"] } as const;
const CHECKIN_TEXT = { SUDAH: ["Sudah", "success"], BELUM: ["Belum", "neutral"], BELUM_DIBUKA: ["Belum dibuka", "info"], TIDAK_SIAP: ["Belum siap", "info"] } as const;

/** Indikator administrasi pendukung — terpisah dari progres pembelajaran (teks selalu menyertai warna). */
function AuxIndicators({ aux }: { aux?: AuxRowStatus | undefined }) {
  if (!aux || (!aux.kit && !aux.checkin)) return null;
  return (
    <span className="mt-1.5 flex flex-wrap gap-1" data-testid="roster-aux">
      {aux.kit ? <Badge tone={KIT_TEXT[aux.kit][1]}>Kit: {KIT_TEXT[aux.kit][0]}</Badge> : null}
      {aux.checkin ? <Badge tone={CHECKIN_TEXT[aux.checkin][1]}>Check-in: {CHECKIN_TEXT[aux.checkin][0]}</Badge> : null}
    </span>
  );
}
type RosterPage = { items: RosterItem[]; total: number; page: number; pageSize: number; pageCount: number; breakdown: { total: number; internal: number; external: number; manual: number; other?: number } };

/**
 * Roster satu daftar hadir (Peserta / Pengajar / Daftar Hadir umum). Data dimuat per halaman via POST
 * (kata kunci & NIP tidak masuk URL). Dipakai wizard (langkah 2/3) dan Workspace (Partisipan/Pengajar).
 */
export function RosterPanel({
  activityId,
  formType,
  published,
  noun,
  title,
  onChanged,
  compact,
  refreshKey,
}: {
  activityId: string;
  formType: FormType;
  published: boolean;
  noun: string;
  title: string;
  onChanged?: () => void;
  compact?: boolean;
  refreshKey?: number;
}) {
  const api = useAdminApi();
  const [q, setQ] = React.useState("");
  const [sort, setSort] = React.useState<"admin" | "name">("admin");
  const [page, setPage] = React.useState(1);
  const [data, setData] = React.useState<RosterPage | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [tick, setTick] = React.useState(0);
  const [toast, setToast] = React.useState<string | null>(null);
  const [dialog, setDialog] = React.useState<null | "picker" | "unit" | "manual">(null);
  const [refreshId, setRefreshId] = React.useState<string | null>(null);
  const [removing, setRemoving] = React.useState<RosterItem | null>(null);
  const [removeReason, setRemoveReason] = React.useState("");
  const [promoting, setPromoting] = React.useState<RosterItem | null>(null);
  const [promoteDup, setPromoteDup] = React.useState<string | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const ids = React.useId();

  React.useEffect(() => {
    let alive = true;
    const t = window.setTimeout(async () => {
      const r = await api<RosterPage>(`/api/admin/activities/${activityId}/roster`, { method: "POST", body: { action: "list", formType, q: q.trim() || undefined, sort, page, pageSize: compact ? 25 : 25 } });
      if (!alive) return;
      if (r.ok) {
        setData(r.data);
        setLoadError(null);
      } else setLoadError(r.message);
    }, q ? 300 : 0);
    return () => {
      alive = false;
      window.clearTimeout(t);
    };
  }, [api, activityId, formType, q, sort, page, tick, refreshKey, compact]);

  React.useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 6000);
    return () => window.clearTimeout(t);
  }, [toast]);

  function changed(msg: string) {
    setToast(msg);
    setTick((x) => x + 1);
    onChanged?.();
  }

  async function doRemove() {
    if (!removing) return;
    setBusy(true);
    setActionError(null);
    const r = await api(`/api/admin/activities/${activityId}/roster`, { method: "POST", body: { action: "remove", entryId: removing.id, version: removing.version, reason: removeReason || null } });
    setBusy(false);
    if (!r.ok) return setActionError(r.message);
    setRemoving(null);
    setRemoveReason("");
    changed(`${removing.name} dikeluarkan dari daftar${published ? " (riwayat tetap tersimpan)" : ""}.`);
  }

  async function doPromote(confirm: boolean) {
    if (!promoting) return;
    setBusy(true);
    setActionError(null);
    const r = await api(`/api/admin/activities/${activityId}/roster`, { method: "POST", body: { action: "promote", entryId: promoting.id, version: promoting.version, confirmPossibleDuplicate: confirm } });
    setBusy(false);
    if (!r.ok) {
      if (r.code === "DUPLICATE") setPromoteDup(r.message);
      else setActionError(r.fields ? Object.values(r.fields).join(" ") : r.message);
      return;
    }
    setPromoting(null);
    setPromoteDup(null);
    changed(`${promoting.name} dimasukkan ke ${promoting.personKind === "INTERNAL" ? "Database Pegawai" : "Database Eksternal"} dan ditautkan.`);
  }

  const b = data?.breakdown;
  return (
    <section className="glass relative overflow-hidden rounded-[var(--radius-card)]" aria-labelledby={`${ids}-title`} data-testid={`roster-${formType}`}>
      <div className="flex flex-col gap-3 border-b border-glass-line p-4 sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h2 id={`${ids}-title`} className="text-[15px] font-semibold text-fg">
              {title}
            </h2>
            <p className="text-[12.5px] text-fg-muted" aria-live="polite" data-testid={`roster-count-${formType}`}>
              {b ? `${noun.charAt(0).toUpperCase() + noun.slice(1)} terdaftar: ${nf.format(b.total)} (${nf.format(b.internal)} internal, ${nf.format(b.external)} eksternal, ${nf.format(b.manual)} manual${b.other ? `, ${nf.format(b.other)} via Lainnya` : ""})` : "Memuat…"}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setDialog("manual")} data-testid={`roster-manual-${formType}`}>
              <UserPlus aria-hidden="true" /> Tambah Manual
            </Button>
            <Button type="button" variant="secondary" size="sm" onClick={() => setDialog("unit")} data-testid={`roster-unit-${formType}`}>
              <Building aria-hidden="true" /> Tambah per Unit
            </Button>
            <Button type="button" size="sm" onClick={() => setDialog("picker")} data-testid={`roster-pick-${formType}`}>
              <Users aria-hidden="true" /> Pilih dari Master
            </Button>
          </div>
        </div>
        {published ? (
          <Notice tone="info">Kegiatan sudah dipublikasikan. Penambahan tetap diperbolehkan dan dicatat sebagai tambahan setelah publikasi; QR tidak berubah dan daftar lama tidak hilang.</Notice>
        ) : null}
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <label htmlFor={`${ids}-q`} className="sr-only">
              Cari pada daftar
            </label>
            <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg-muted" />
            <Input id={`${ids}-q`} value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} placeholder="Cari nama, NIP, jabatan, unit pada daftar ini…" className="h-10 pl-9" autoComplete="off" />
          </div>
          <div role="group" aria-label="Urutan" className="inline-flex w-fit rounded-[10px] border border-glass-line bg-surface/60 p-0.5">
            {([
              { v: "admin", l: "Administratif", icon: ListOrdered },
              { v: "name", l: "Nama A–Z", icon: SortAsc },
            ] as const).map(({ v, l, icon: Icon }) => (
              <button key={v} type="button" aria-pressed={sort === v} onClick={() => { setSort(v); setPage(1); }} className={cn("inline-flex h-8 items-center gap-1.5 rounded-[8px] px-3 text-[12.5px] font-medium", sort === v ? "bg-primary text-primary-fg" : "text-fg-muted hover:text-fg")}>
                <Icon className="size-3.5" aria-hidden="true" /> {l}
              </button>
            ))}
          </div>
        </div>
      </div>

      {toast ? (
        <div role="status" className="border-b border-glass-line bg-success/10 px-5 py-2.5 text-[13px] text-fg" data-testid="roster-toast">
          {toast}
        </div>
      ) : null}
      {loadError ? (
        <div className="p-4">
          <Notice tone="danger">
            {loadError}{" "}
            <button type="button" className="underline" onClick={() => setTick((x) => x + 1)}>
              Coba lagi
            </button>
          </Notice>
        </div>
      ) : null}

      {data && data.items.length === 0 ? (
        <EmptyState icon={Users} title={q ? "Tidak ada yang cocok" : `Belum ada ${noun}`} description={q ? "Ubah kata kunci pencarian." : `Tambahkan ${noun} dari Database Pegawai/Eksternal, per unit kerja, atau secara manual.`} />
      ) : null}

      {data && data.items.length > 0 ? (
        <>
          {published ? (
            <p className="border-b border-glass-line px-4 py-2 text-[12px] text-fg-muted sm:px-5" data-testid="progress-note">
              Progres pengisian dihitung dari seluruh sesi terjadwal{formType === "UMUM" ? "" : " yang tidak dibatalkan"}, termasuk yang akan datang — sisa belum berarti tidak hadir. Rincian per sesi tersedia di tab Monitoring.
            </p>
          ) : null}
          <div className="relative hidden overflow-x-auto md:block">
            <table className="w-full min-w-[880px] text-left text-[13px]">
              <caption className="sr-only">
                Daftar {noun}, {sort === "name" ? "urut nama A–Z" : "urutan administratif"}
              </caption>
              <thead className="bg-surface-muted/70 text-[11.5px] uppercase tracking-[0.06em] text-fg-muted">
                <tr>
                  <th scope="col" className="w-12 px-4 py-2.5">No.</th>
                  <th scope="col" className="px-4 py-2.5">Nama</th>
                  <th scope="col" className="px-4 py-2.5">NIP</th>
                  <th scope="col" className="px-4 py-2.5">Jabatan</th>
                  <th scope="col" className="px-4 py-2.5">Unit Kerja / Instansi</th>
                  {published ? (
                    <th scope="col" className="w-[150px] px-4 py-2.5">
                      Progres pengisian
                    </th>
                  ) : null}
                  <th scope="col" className="px-4 py-2.5">Sumber</th>
                  <th scope="col" className="w-14 px-4 py-2.5 text-right">
                    <span className="sr-only">Aksi</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-glass-line">
                {data.items.map((p, i) => (
                  <tr key={p.id} className="bg-surface/35 align-top hover:bg-surface/80">
                    <td className="tabular px-4 py-3 text-fg-muted">{(data.page - 1) * data.pageSize + i + 1}</td>
                    <td className="px-4 py-3 font-medium text-fg">{p.name}</td>
                    <td className="tabular whitespace-nowrap px-4 py-3 text-fg">{p.nip ?? <span className="text-fg-muted">-</span>}</td>
                    <td className="px-4 py-3 text-fg">
                      {p.positionTitle}
                      <span className="mt-0.5 block text-[11.5px] text-fg-muted">
                        {POSITION_LEVEL_LABEL[p.positionLevel]} · {formatRank(p.rankScheme && p.rankGrade ? { scheme: p.rankScheme, grade: p.rankGrade } : null)}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-fg">{p.unitName}</td>
                    {published ? (
                      <td className="px-4 py-3" data-testid="roster-progress">
                        <ProgressIndicator p={p.progress} name={p.name} />
                        <AuxIndicators aux={p.aux} />
                      </td>
                    ) : null}
                    <td className="px-4 py-3">
                      <span className="flex flex-wrap gap-1">
                        <OriginBadges p={p} />
                        {p.personInactive ? <Badge tone="info">Master nonaktif</Badge> : null}
                        {formType === "PENGAJAR" && !published ? <Badge tone="neutral">{p.assignmentCount} sesi</Badge> : null}
                      </span>
                    </td>
                    <td className="px-4 py-2 text-right">
                      <RowActions item={p} onRefresh={() => setRefreshId(p.id)} onPromote={() => { setPromoting(p); setPromoteDup(null); setActionError(null); }} onRemove={() => { setRemoving(p); setActionError(null); }} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="divide-y divide-glass-line md:hidden" aria-label={`Daftar ${noun}`}>
            {data.items.map((p, i) => (
              <li key={p.id} className="flex gap-3 px-4 py-3.5">
                <span className="tabular w-7 shrink-0 pt-0.5 text-[12px] text-fg-muted">{(data.page - 1) * data.pageSize + i + 1}.</span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-2">
                    <p className="font-medium text-fg">{p.name}</p>
                    <RowActions item={p} onRefresh={() => setRefreshId(p.id)} onPromote={() => { setPromoting(p); setPromoteDup(null); }} onRemove={() => setRemoving(p)} />
                  </div>
                  <p className="tabular break-all text-[12.5px] text-fg">{p.nip ?? "-"}</p>
                  <p className="text-[12.5px] text-fg-muted">
                    {p.positionTitle} · {p.unitName}
                  </p>
                  {published ? (
                    <div className="mt-1.5 max-w-[220px]" data-testid="roster-progress-mobile">
                      <ProgressIndicator p={p.progress} name={p.name} />
                      <AuxIndicators aux={p.aux} />
                    </div>
                  ) : null}
                  <span className="mt-1 flex flex-wrap gap-1">
                    <OriginBadges p={p} />
                  </span>
                </div>
              </li>
            ))}
          </ul>
          <nav aria-label={`Paginasi ${noun}`} className="flex items-center justify-between gap-3 border-t border-glass-line px-4 py-3 text-[12.5px] text-fg-muted sm:px-5">
            <span className="tabular">
              {nf.format(data.total)} {noun}
            </span>
            <span className="flex items-center gap-2">
              <Button type="button" variant="secondary" size="sm" aria-label="Halaman sebelumnya" disabled={data.page <= 1} onClick={() => setPage((x) => x - 1)}>
                <ChevronLeft aria-hidden="true" />
              </Button>
              <span className="tabular">
                {data.page} / {data.pageCount}
              </span>
              <Button type="button" variant="secondary" size="sm" aria-label="Halaman berikutnya" disabled={data.page >= data.pageCount} onClick={() => setPage((x) => x + 1)}>
                <ChevronRight aria-hidden="true" />
              </Button>
            </span>
          </nav>
        </>
      ) : null}

      {/* Dialog di-mount hanya saat dibuka sehingga isiannya selalu mulai bersih. */}
      {dialog === "picker" ? <MasterPickerDialog open onOpenChange={(o) => setDialog(o ? "picker" : null)} activityId={activityId} formType={formType} noun={noun} onAdded={(r) => changed(resultText(r, noun))} /> : null}
      {dialog === "unit" ? <UnitAddDialog open onOpenChange={(o) => setDialog(o ? "unit" : null)} activityId={activityId} formType={formType} noun={noun} onAdded={changed} /> : null}
      {dialog === "manual" ? <ManualEntryDialog open onOpenChange={(o) => setDialog(o ? "manual" : null)} activityId={activityId} formType={formType} noun={noun} onSaved={changed} /> : null}
      {refreshId ? <RefreshDialog key={refreshId} open onOpenChange={(o) => !o && setRefreshId(null)} activityId={activityId} entryId={refreshId} onDone={changed} /> : null}
      {removing ? (
        <ConfirmDialog
          open
          onOpenChange={(o) => !o && setRemoving(null)}
          title={`Keluarkan ${removing.name}?`}
          description={published ? "Entri tidak dihapus: statusnya menjadi dikeluarkan dan riwayat tetap tersimpan. Alasan wajib diisi." : "Entri dikeluarkan dari daftar draf ini."}
          confirmLabel="Keluarkan"
          onConfirm={doRemove}
          busy={busy}
          error={actionError}
        >
          {published ? (
            <div className="mt-4">
              <ReasonField id={`${ids}-rr`} value={removeReason} onChange={setRemoveReason} />
            </div>
          ) : null}
        </ConfirmDialog>
      ) : null}
      {promoting ? (
        <ConfirmDialog
          open
          onOpenChange={(o) => !o && setPromoting(null)}
          title="Masukkan ke data master?"
          tone="primary"
          description={`${promoting.name} akan ditambahkan ke ${promoting.personKind === "INTERNAL" ? "Database Pegawai" : "Database Eksternal"} dengan pemeriksaan data ganda, lalu entri ini ditautkan ke data master.`}
          confirmLabel={promoteDup ? "Simpan sebagai orang berbeda" : "Masukkan ke master"}
          onConfirm={() => void doPromote(!!promoteDup)}
          busy={busy}
          error={actionError}
        >
          {promoteDup ? <Notice tone="warning" title="Kemungkinan data ganda" className="mt-4">{promoteDup}</Notice> : null}
        </ConfirmDialog>
      ) : null}
    </section>
  );
}

/** Compact Attendance Progress (M6): n/N dari seluruh sesi terjadwal; bukan penanda absen. */
function ProgressIndicator({ p, name }: { p: AttendanceProgress; name: string }) {
  if (p.kind === "STATUS") {
    const map = { SUDAH: { t: "Sudah mengisi", c: "bg-success" }, BELUM: { t: "Belum mengisi", c: "bg-warning" }, BELUM_DIBUKA: { t: "Belum dibuka", c: "bg-fg-muted/50" }, NA: { t: "—", c: "" } } as const;
    const m = map[p.status];
    if (p.status === "NA") return <span className="text-[13px] text-fg-muted" aria-label="Tidak relevan">—</span>;
    return (
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[12.5px] font-medium text-fg">
        <span aria-hidden="true" className={cn("size-1.5 rounded-full", m.c)} />
        {m.t}
      </span>
    );
  }
  if (p.kind === "OTHER") {
    return (
      <span className="flex flex-col text-[12.5px] leading-snug">
        <span className="tabular font-medium text-fg">
          Mengisi {nf.format(p.n)} {p.unit}
        </span>
        <span className="text-[11.5px] text-fg-muted">Isian tambahan (Lainnya)</span>
      </span>
    );
  }
  if (p.N === 0) return <span className="text-[13px] text-fg-muted" aria-label="Belum ada sesi terjadwal">—</span>;
  const done = p.n >= p.N;
  const ratio = Math.min(1, p.n / p.N);
  return (
    <span className="flex w-full max-w-[150px] flex-col gap-1">
      <span className="tabular inline-flex items-center gap-1 whitespace-nowrap text-[12.5px] font-medium text-fg">
        {nf.format(p.n)}/{nf.format(p.N)} {p.unit}
        {done ? <Check className="size-3.5 text-success" aria-label="semua sesi terjadwal sudah diisi" /> : null}
      </span>
      <span role="meter" aria-label={`Progres pengisian ${name}`} aria-valuemin={0} aria-valuemax={p.N} aria-valuenow={p.n} aria-valuetext={`${p.n} dari ${p.N} ${p.unit}`} className="h-1 w-full overflow-hidden rounded-full bg-fg-muted/20">
        <span className={cn("block h-full rounded-full", done ? "bg-success" : "bg-accent")} style={{ width: `${ratio * 100}%` }} />
      </span>
    </span>
  );
}

function OriginBadges({ p }: { p: RosterItem }) {
  return (
    <>
      <Badge tone={p.origin === "MASTER" ? "neutral" : "info"}>{p.origin === "LAINNYA" ? "Lainnya" : p.origin === "MANUAL" ? "Manual" : p.personKind === "INTERNAL" ? "Internal" : "Eksternal"}</Badge>
      {p.addedAfterPublish && p.origin !== "LAINNYA" ? <Badge tone="gold">Setelah publikasi</Badge> : null}
      {p.otherMasterMatch ? <Badge tone="warning">NIP cocok data master</Badge> : null}
      {p.otherPossibleDuplicate ? <Badge tone="warning">Kemungkinan duplikat</Badge> : null}
    </>
  );
}

function RowActions({ item, onRefresh, onPromote, onRemove }: { item: RosterItem; onRefresh: () => void; onPromote: () => void; onRemove: () => void }) {
  const cls = "flex cursor-pointer select-none items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-[13px] text-fg outline-offset-[-2px] data-[highlighted]:bg-accent-soft data-[highlighted]:text-accent-soft-fg";
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger aria-label={`Aksi untuk ${item.name}`} className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "size-8")}>
        <MoreHorizontal aria-hidden="true" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={4} className="glass-strong z-50 min-w-[220px] rounded-[12px] p-1">
          {item.origin === "MASTER" ? (
            <DropdownMenu.Item className={cls} onSelect={onRefresh}>
              <RefreshCw className="size-4" aria-hidden="true" /> Perbarui dari master…
            </DropdownMenu.Item>
          ) : item.origin === "MANUAL" ? (
            <DropdownMenu.Item className={cls} onSelect={onPromote}>
              <ArrowUpFromLine className="size-4" aria-hidden="true" /> Masukkan ke data master…
            </DropdownMenu.Item>
          ) : null}
          <DropdownMenu.Separator className="my-1 h-px bg-glass-line" />
          {item.attendanceCount > 0 ? (
            <DropdownMenu.Item className={cn(cls, "text-fg-muted")} disabled>
              <UserMinus className="size-4" aria-hidden="true" /> Sudah mengisi — tidak dapat dikeluarkan
            </DropdownMenu.Item>
          ) : (
            <DropdownMenu.Item className={cn(cls, "text-danger data-[highlighted]:bg-danger-soft data-[highlighted]:text-danger")} onSelect={onRemove}>
              <UserMinus className="size-4" aria-hidden="true" /> Keluarkan dari daftar…
            </DropdownMenu.Item>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
