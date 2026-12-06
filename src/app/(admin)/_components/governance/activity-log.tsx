"use client";

import { ChevronLeft, ChevronRight, History, Lock, SearchX, ShieldCheck, Trash2, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import * as React from "react";
import type { ActivityLogResult } from "@/modules/governance";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Modal } from "@/shared/ui/dialog";
import { EmptyState } from "@/shared/ui/empty-state";
import { Input } from "@/shared/ui/field";
import { Select } from "@/shared/ui/select";
import { useAdminApi } from "../admin-context";
import { nf, Notice, PageHero, ReasonField, uuid } from "../activities/shared";
import { useQueryNavigate } from "../use-query-navigate";

type Filters = { dari: string; sampai: string; aksi: string; hasil: string; kegiatan: string };
const GROUPS: Array<[string, string]> = [
  ["FINALISASI", "Finalisasi"],
  ["ARSIP", "Arsip & unduhan"],
  ["BUKA_KEMBALI", "Buka kembali"],
  ["KOREKSI", "Koreksi & pengisian ulang"],
  ["HAPUS", "Hapus kegiatan"],
  ["LAINNYA_ID", "Identitas Lainnya"],
  ["RETENSI", "Retensi"],
  ["KEGIATAN", "Pengelolaan kegiatan"],
  ["AKSES", "Masuk/keluar"],
];
const OUTCOME_TONE = { BERHASIL: "success", GAGAL: "danger", DIBATALKAN: "neutral" } as const;
const OUTCOME_LABEL = { BERHASIL: "Berhasil", GAGAL: "Gagal", DIBATALKAN: "Dibatalkan" } as const;
const fmt = new Intl.DateTimeFormat("id-ID", { timeZone: "Asia/Jakarta", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
const when = (iso: string) => `${fmt.format(new Date(iso)).replace(".", ":")} WIB`;

/** Pilihan: daftar ID eksplisit (lintas halaman, tetap saat berpindah halaman/filter) ATAU seluruh hasil filter aktif. */
type Selection = { mode: "ids"; ids: Set<string> } | { mode: "filter"; key: string };
type Plan = { scope: "SELECTED" | "FILTER" | "ALL"; count: number; protectedCount: number; cutoffId: string | null; requested: number };

function filterBody(f: Filters) {
  const o: Record<string, string> = {};
  for (const [k, v] of Object.entries(f)) if (v) o[k] = v;
  return o;
}

/**
 * Riwayat Aktivitas: terbaru lebih dulu, filter periode/tindakan/hasil. Akun admin bersama → pelaku ditampilkan sebagai
 * "Administrator" + referensi sesi (bukan nama individu). Tidak menampilkan NIP, tanda tangan, token, atau rahasia.
 * Hapus Terpilih / Hapus Semua = penghapusan dari TAMPILAN; catatan audit asli & peristiwa terlindungi tetap tersimpan.
 */
export function ActivityLogView({ data, filters }: { data: ActivityLogResult; filters: Filters }) {
  const api = useAdminApi();
  const router = useRouter();
  const { navigate, pending } = useQueryNavigate();
  const any = Object.values(filters).some(Boolean);
  const filterKey = JSON.stringify(filterBody(filters));
  const [sel, setSel] = React.useState<Selection>({ mode: "ids", ids: new Set() });
  const [toast, setToast] = React.useState<string | null>(null);
  const [dialog, setDialog] = React.useState<null | { kind: "SELECTED" | "ALL"; plan: Plan | null; error: string | null }>(null);
  const [reason, setReason] = React.useState("");
  const [reasonErr, setReasonErr] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const requestKey = React.useRef<string>("");
  const headRef = React.useRef<HTMLInputElement | null>(null);
  const trace = data.trace;

  // Pilihan "seluruh hasil filter" terikat pada filter saat dipilih — bila filter berubah, pilihan itu tidak berlaku lagi
  // dan pemberitahuan ditampilkan (tidak dibatalkan diam-diam).
  const stale = sel.mode === "filter" && sel.key !== filterKey;
  const cur: Selection = stale ? { mode: "ids", ids: new Set() } : sel;
  const info = stale ? "Pilihan seluruh hasil filter dibatalkan karena filter berubah." : null;

  const selectable = trace ? [] : data.rows.filter((r) => !r.protected);
  const ids = cur.mode === "ids" ? cur.ids : null;
  const onPage = ids ? selectable.filter((r) => ids.has(r.id)).length : selectable.length;
  const allOnPage = selectable.length > 0 && onPage === selectable.length;
  const someOnPage = onPage > 0 && !allOnPage;
  const selectedCount = cur.mode === "filter" ? data.eligible : (ids?.size ?? 0);
  const offPage = ids ? ids.size - onPage : 0;

  React.useEffect(() => {
    if (headRef.current) headRef.current.indeterminate = someOnPage;
  }, [someOnPage]);

  function toggle(id: string) {
    setSel((s) => {
      const next = new Set(s.mode === "ids" && !stale ? s.ids : s.mode === "filter" && !stale ? selectable.map((r) => r.id) : []);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return { mode: "ids", ids: next };
    });
  }
  function togglePage() {
    setSel((s) => {
      const next = new Set(s.mode === "ids" ? s.ids : []);
      if (allOnPage) for (const r of selectable) next.delete(r.id);
      else for (const r of selectable) next.add(r.id);
      return { mode: "ids", ids: next };
    });
  }
  function clear() {
    setSel({ mode: "ids", ids: new Set() });
  }

  async function open(kind: "SELECTED" | "ALL") {
    setToast(null);
    setReason("");
    setReasonErr(null);
    requestKey.current = uuid();
    const target = kind === "ALL" ? { scope: "ALL" } : cur.mode === "filter" ? { scope: "FILTER", filter: filterBody(filters) } : { scope: "SELECTED", ids: [...(ids ?? [])] };
    setDialog({ kind, plan: null, error: null });
    const r = await api<Plan>("/api/admin/riwayat", { method: "POST", body: { action: "preview", target } });
    setDialog((d) => (d ? { ...d, plan: r.ok ? r.data : null, error: r.ok ? null : r.message } : d));
  }

  async function confirm() {
    if (!dialog?.plan) return;
    const plan = dialog.plan;
    if (reason.replace(/\s+/g, " ").trim().length < 3) {
      setReasonErr("Alasan wajib diisi (minimal 3 karakter).");
      return;
    }
    setBusy(true);
    const target = plan.scope === "ALL" ? { scope: "ALL" } : plan.scope === "FILTER" ? { scope: "FILTER", filter: filterBody(filters) } : { scope: "SELECTED", ids: [...(ids ?? [])] };
    const r = await api<{ hidden: number }>("/api/admin/riwayat", { method: "POST", body: { action: "cleanup", requestKey: requestKey.current, reason, target, cutoffId: plan.cutoffId, expected: plan.count } });
    setBusy(false);
    if (!r.ok) {
      if (r.fields?.reason) setReasonErr(r.fields.reason);
      setDialog((d) => (d ? { ...d, error: r.message } : d));
      if (r.status === 409) void open(dialog.kind);
      return;
    }
    setDialog(null);
    clear();
    setToast(r.data.hidden > 0 ? `${nf.format(r.data.hidden)} entri riwayat dihapus dari tampilan.` : "Tidak ada entri yang perlu dihapus.");
    router.refresh();
  }

  const plan = dialog?.plan ?? null;
  const scopeText = !plan
    ? ""
    : plan.scope === "ALL"
      ? any
        ? "Seluruh riwayat, termasuk entri yang tidak tampil karena filter."
        : "Seluruh riwayat pada semua halaman."
      : plan.scope === "FILTER"
        ? "Seluruh hasil filter yang aktif, pada semua halaman."
        : plan.requested > plan.count
          ? `Entri terpilih (${nf.format(plan.requested - plan.count)} tidak lagi tersedia atau terlindungi).`
          : "Entri yang Anda pilih.";

  return (
    <div className="flex flex-col gap-5">
      <PageHero
        eyebrow="Administrasi"
        title="Riwayat Aktivitas"
        description={trace ? "Penelusuran audit lengkap (hanya baca): termasuk entri yang telah dihapus dari tampilan dan catatan pembersihan." : "Jejak tindakan administratif: finalisasi, arsip, koreksi, penghapusan, dan retensi. Jangan menuliskan data pribadi pada alasan."}
        actions={
          trace ? (
            <Link href="/riwayat" className="inline-flex h-8 items-center gap-1.5 rounded-[var(--radius-control)] border border-line-input bg-surface px-3 text-[13px] font-medium text-fg hover:border-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus" data-testid="log-trace-exit">
              <X className="size-4" aria-hidden="true" /> Tutup penelusuran
            </Link>
          ) : (
            <Button type="button" variant="secondary" size="sm" className="border-danger/40 text-danger hover:border-danger hover:bg-danger-soft" disabled={data.eligibleAll === 0} onClick={() => void open("ALL")} data-testid="log-delete-all">
              <Trash2 aria-hidden="true" /> Hapus Semua
            </Button>
          )
        }
      />
      {toast ? (
        <div role="status" className="flex items-start justify-between gap-3 rounded-[12px] border border-success/35 bg-success/10 px-4 py-3 text-[13px] text-fg" data-testid="log-toast">
          <span>
            {toast} <span className="text-fg-muted">Catatan audit yang dilindungi tetap tersimpan.</span>
          </span>
          <button type="button" aria-label="Tutup pemberitahuan" className="rounded-[6px] text-fg-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-focus" onClick={() => setToast(null)}>
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>
      ) : null}
      <section className="glass flex flex-col gap-3 rounded-[var(--radius-card)] p-4 sm:p-5" aria-label="Filter riwayat">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Select aria-label="Filter jenis tindakan" value={filters.aksi} onChange={(e) => navigate({ aksi: e.target.value })} data-testid="log-group">
            <option value="">Semua tindakan</option>
            {GROUPS.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </Select>
          <Select aria-label="Filter hasil" value={filters.hasil} onChange={(e) => navigate({ hasil: e.target.value })} data-testid="log-outcome">
            <option value="">Semua hasil</option>
            <option value="BERHASIL">Berhasil</option>
            <option value="GAGAL">Gagal</option>
            <option value="DIBATALKAN">Dibatalkan</option>
          </Select>
          <Input type="date" aria-label="Dari tanggal" value={filters.dari} onChange={(e) => navigate({ dari: e.target.value })} className="h-10" />
          <Input type="date" aria-label="Sampai tanggal" value={filters.sampai} onChange={(e) => navigate({ sampai: e.target.value })} className="h-10" />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-fg-muted">
          <span aria-live="polite" data-testid="log-count">
            {pending ? "Memuat…" : `${nf.format(data.total)} aktivitas`}
          </span>
          <span className="flex flex-wrap items-center gap-3">
            {any ? (
              <button type="button" className="font-medium text-accent-fg underline-offset-2 hover:underline" onClick={() => navigate({ dari: null, sampai: null, aksi: null, hasil: null, kegiatan: null })}>
                Hapus filter
              </button>
            ) : null}
            {!trace ? (
              <Link href="/riwayat?lengkap=1" className="inline-flex items-center gap-1 font-medium text-fg-muted underline-offset-2 hover:text-fg hover:underline" data-testid="log-trace">
                <ShieldCheck className="size-3.5" aria-hidden="true" /> Penelusuran audit lengkap
              </Link>
            ) : null}
          </span>
        </div>
      </section>

      <section className="glass relative overflow-hidden rounded-[var(--radius-card)]" aria-label="Daftar aktivitas" aria-busy={pending}>
        {!trace && data.rows.length > 0 ? (
          <div className="flex flex-col gap-2 border-b border-glass-line px-4 py-3 sm:px-5" data-testid="log-toolbar">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <label className="inline-flex min-h-9 items-center gap-2.5 text-[13px] font-medium text-fg">
                <input ref={headRef} type="checkbox" className="size-[18px] accent-[var(--accent)]" checked={allOnPage} disabled={selectable.length === 0} onChange={togglePage} aria-label="Pilih semua entri di halaman ini" data-testid="log-select-page" />
                Pilih halaman ini
              </label>
              <span className="text-[13px] text-fg-muted" aria-live="polite" data-testid="log-selected-count">
                {selectedCount > 0 ? (cur.mode === "filter" ? `Seluruh ${nf.format(selectedCount)} hasil filter dipilih` : `${nf.format(selectedCount)} dipilih${offPage > 0 ? ` (${nf.format(offPage)} di halaman lain)` : ""}`) : "Belum ada yang dipilih"}
              </span>
              <span className="ml-auto flex flex-wrap gap-2">
                {selectedCount > 0 ? (
                  <Button type="button" variant="ghost" size="sm" onClick={clear} data-testid="log-clear-selection">
                    Batal Pilihan
                  </Button>
                ) : null}
                <Button type="button" variant="secondary" size="sm" className="border-danger/40 text-danger hover:border-danger hover:bg-danger-soft" disabled={selectedCount === 0} onClick={() => void open("SELECTED")} data-testid="log-delete-selected">
                  <Trash2 aria-hidden="true" /> Hapus Terpilih
                </Button>
              </span>
            </div>
            {cur.mode === "ids" && allOnPage && data.eligible > selectable.length && ids && ids.size === selectable.length ? (
              <p className="text-[12.5px] text-fg-muted" data-testid="log-select-filter-offer">
                Semua {nf.format(selectable.length)} entri di halaman ini dipilih.{" "}
                <button type="button" className="font-medium text-accent-fg underline-offset-2 hover:underline" onClick={() => setSel({ mode: "filter", key: filterKey })} data-testid="log-select-filter">
                  Pilih seluruh {nf.format(data.eligible)} {any ? "hasil filter" : "entri riwayat"}
                </button>
              </p>
            ) : null}
            {info ? <p className="text-[12.5px] text-fg-muted" role="status">{info}</p> : null}
          </div>
        ) : null}
        {data.rows.length === 0 ? (
          <div className="p-6">
            <EmptyState
              icon={any ? SearchX : History}
              title={any ? "Tidak ada aktivitas yang cocok" : data.lastCleanupAt && !trace ? "Riwayat telah dibersihkan" : "Belum ada aktivitas"}
              description={any ? "Ubah filter untuk melihat aktivitas lain." : data.lastCleanupAt && !trace ? `Dibersihkan ${when(data.lastCleanupAt)}. Aktivitas berikutnya akan tampil di sini.` : "Tindakan administratif akan tercatat di sini."}
            />
          </div>
        ) : (
          <ol className="divide-y divide-glass-line" data-testid="log-list">
            {data.rows.map((r) => {
              const checked = cur.mode === "filter" ? !r.protected : !!ids?.has(r.id);
              return (
                <li key={r.id} className="flex gap-3 px-4 py-3.5 sm:px-5" data-testid="log-row">
                  {!trace ? (
                    <span className="flex w-[18px] shrink-0 justify-center pt-0.5">
                      {r.protected ? (
                        <Lock className="mt-0.5 size-4 text-fg-muted" aria-label="Catatan terlindungi — tidak dapat dihapus dari tampilan" />
                      ) : (
                        <input type="checkbox" className="size-[18px] accent-[var(--accent)]" checked={checked} onChange={() => toggle(r.id)} aria-label={`Pilih: ${r.label}, ${when(r.occurredAt)}`} data-testid="log-row-select" />
                      )}
                    </span>
                  ) : null}
                  <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13.5px] font-semibold text-fg">{r.label}</span>
                      <Badge tone={OUTCOME_TONE[r.outcome]}>{OUTCOME_LABEL[r.outcome]}</Badge>
                      {r.protected ? <Badge tone="info">Terlindungi</Badge> : null}
                      {r.hiddenAt ? <Badge tone="neutral">Dihapus dari tampilan · {when(r.hiddenAt)}</Badge> : null}
                    </div>
                    <p className="text-[12.5px] text-fg-muted">
                      {when(r.occurredAt)} · {r.actor}
                      {r.sessionRef ? ` (${r.sessionRef})` : ""}
                      {r.activity ? (
                        <>
                          {" · "}
                          <Link prefetch={false} href={`/kegiatan/${r.activity.id}`} className="font-medium text-accent-fg underline-offset-2 hover:underline [overflow-wrap:anywhere]">
                            {r.activity.name || "Kegiatan"}
                          </Link>
                        </>
                      ) : null}
                    </p>
                    {r.reason ? <p className="text-[13px] text-fg [overflow-wrap:anywhere]">Alasan: {r.reason}</p> : null}
                    {r.details.length ? (
                      <dl className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-fg-muted">
                        {r.details.map((d) => (
                          <div key={d.key} className="flex gap-1">
                            <dt>{d.key}:</dt>
                            <dd className="text-fg">{d.value}</dd>
                          </div>
                        ))}
                      </dl>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
        {data.pageCount > 1 ? (
          <div className="flex items-center justify-between gap-3 border-t border-glass-line px-4 py-3 text-[12.5px] text-fg-muted sm:px-5">
            <span>
              Halaman {nf.format(data.page)} dari {nf.format(data.pageCount)}
            </span>
            <div className="flex gap-2">
              <Button type="button" variant="secondary" size="sm" aria-label="Halaman sebelumnya" disabled={data.page <= 1 || pending} onClick={() => navigate({ hal: String(data.page - 1) }, false)} data-testid="log-prev">
                <ChevronLeft aria-hidden="true" />
              </Button>
              <Button type="button" variant="secondary" size="sm" aria-label="Halaman berikutnya" disabled={data.page >= data.pageCount || pending} onClick={() => navigate({ hal: String(data.page + 1) }, false)} data-testid="log-next">
                <ChevronRight aria-hidden="true" />
              </Button>
            </div>
          </div>
        ) : null}
      </section>

      {dialog ? (
        <Modal
          open
          onOpenChange={(o) => !o && !busy && setDialog(null)}
          title={dialog.kind === "ALL" ? "Hapus Semua Riwayat?" : "Hapus Riwayat Terpilih?"}
          description="Riwayat ini dihapus dari tampilan. Catatan audit yang dilindungi tetap tersimpan."
          initialFocus="[data-autofocus]"
          testId="log-delete-dialog"
          footer={
            <>
              <Button type="button" variant="secondary" size="sm" data-autofocus onClick={() => setDialog(null)} disabled={busy}>
                Batal
              </Button>
              <Button type="button" variant="destructive" size="sm" loading={busy} disabled={!plan || plan.count === 0} onClick={() => void confirm()} data-testid="log-delete-confirm">
                <Trash2 aria-hidden="true" /> Hapus
              </Button>
            </>
          }
        >
          <div className="flex flex-col gap-4">
            {!plan && !dialog.error ? <p className="text-[13px] text-fg-muted">Menghitung entri…</p> : null}
            {plan ? (
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 rounded-[12px] border border-glass-line bg-surface/60 px-4 py-3 text-[13px]" data-testid="log-delete-summary">
                <dt className="text-fg-muted">Tindakan</dt>
                <dd className="font-medium text-fg">{dialog.kind === "ALL" ? "Hapus Semua" : "Hapus Terpilih"}</dd>
                <dt className="text-fg-muted">Jumlah entri</dt>
                <dd className="tabular font-semibold text-fg" data-testid="log-delete-count">
                  {nf.format(plan.count)}
                </dd>
                <dt className="text-fg-muted">Cakupan</dt>
                <dd className="text-fg">{scopeText}</dd>
                {plan.protectedCount > 0 ? (
                  <>
                    <dt className="text-fg-muted">Tetap tampil</dt>
                    <dd className="text-fg">{nf.format(plan.protectedCount)} catatan terlindungi</dd>
                  </>
                ) : null}
              </dl>
            ) : null}
            {plan && plan.count === 0 ? <Notice>Tidak ada entri yang dapat dihapus dari tampilan.</Notice> : null}
            <ReasonField id="log-delete-reason" value={reason} onChange={(v) => { setReason(v); setReasonErr(null); }} label="Alasan singkat *" error={reasonErr} />
            {dialog.error ? <Notice tone="danger">{dialog.error}</Notice> : null}
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
