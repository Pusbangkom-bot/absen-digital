"use client";

import { ChevronLeft, ChevronRight, ClipboardCopy, Eye, Info, MapPin, Search, Users } from "lucide-react";
import * as React from "react";
import type { AuxMonitoring } from "@/modules/monitoring";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { cn } from "@/shared/ui/cn";
import { Modal } from "@/shared/ui/dialog";
import { EmptyState } from "@/shared/ui/empty-state";
import { Input } from "@/shared/ui/field";
import { useAdminApi } from "../admin-context";
import { DetailDialog } from "./detail-dialog";
import { AvailabilityBadge, FreshnessBar, hhmm, longDate, nf, pct, ProgressBar, Segmented, shortDate, StaleBanner, wibClock, wibDay } from "./monitoring-ui";
import { useSmartPolling } from "./use-smart-polling";

type AuxType = "SEMINAR_KIT" | "CHECKIN";
type Filter = "ALL" | "SUDAH" | "BELUM" | "LENGKAP" | "SEBAGIAN";
const STATUS_TEXT = { LENGKAP: ["Lengkap", "success"], SEBAGIAN: ["Sebagian", "warning"], SUDAH: ["Sudah", "success"], BELUM: ["Belum mengisi", "neutral"], BELUM_DIBUKA: ["Belum dibuka", "info"] } as const;
const TITLE: Record<AuxType, string> = { SEMINAR_KIT: "Penerimaan Seminar Kit", CHECKIN: "Check-in Bungalow/Wisma" };

/**
 * M6.1 — Monitoring Seminar Kit / Check-in (hanya baca kecuali Hapus Tanda Tangan via Detail). Terpisah dari
 * progres pembelajaran. Tanpa NIP/TTD; isi barang per orang hanya di Detail.
 */
export function AuxMonitoringView({ activityId, formType, selector }: { activityId: string; formType: AuxType; selector: React.ReactNode }) {
  const api = useAdminApi();
  const isKit = formType === "SEMINAR_KIT";
  const [view, setView] = React.useState<"list" | "items">("list");
  const [filter, setFilter] = React.useState<Filter>("ALL");
  const [qInput, setQInput] = React.useState("");
  const [q, setQ] = React.useState("");
  const [page, setPage] = React.useState(1);
  const [detail, setDetail] = React.useState<string | null>(null);
  const [toast, setToast] = React.useState<string | null>(null);
  const [copy, setCopy] = React.useState<{ state: "idle" | "busy" | "done" | "manual" | "error"; text?: string; count?: number; message?: string }>({ state: "idle" });

  React.useEffect(() => {
    const t = window.setTimeout(() => {
      setQ(qInput.trim());
      setPage(1);
    }, 300);
    return () => window.clearTimeout(t);
  }, [qInput]);
  React.useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 7000);
    return () => window.clearTimeout(t);
  }, [toast]);

  const url = React.useMemo(() => {
    const p = new URLSearchParams({ form: formType, mode: isKit ? view : "list", filter, hal: String(page) });
    if (q) p.set("q", q);
    return `/api/admin/activities/${activityId}/monitoring/pendukung?${p}`;
  }, [activityId, formType, isKit, view, filter, q, page]);
  const poll = useSmartPolling<AuxMonitoring>(url);
  const data = poll.data && poll.data.formType === formType ? poll.data : null;
  const m = data?.metrics;

  async function copyMissing() {
    setCopy({ state: "busy" });
    const r = await api<{ activityName: string; names: string[] }>(`/api/admin/activities/${activityId}/monitoring/pendukung?form=${formType}&missing=1`);
    if (!r.ok) {
      setCopy({ state: "error", message: r.message });
      return;
    }
    const text = [`Mohon kepada peserta berikut untuk melengkapi ${isKit ? "penerimaan Seminar Kit" : "check-in Bungalow/Wisma"}.`, `Kegiatan: ${r.data.activityName}`, ...r.data.names.map((n, i) => `${i + 1}. ${n}`)].join("\n");
    try {
      if (!navigator.clipboard) throw new Error();
      await navigator.clipboard.writeText(text);
      setCopy({ state: "done", count: r.data.names.length });
    } catch {
      setCopy({ state: "manual", text, count: r.data.names.length });
    }
  }

  const missing = m?.B ?? null;
  const copyDisabledReason = !data?.window ? "Jadwal belum diatur" : !data.window.countable ? "Pengisian belum dibuka" : missing === 0 ? "Semua sudah mengisi" : null;
  const tile = "flex min-w-0 flex-col gap-1 rounded-[14px] border border-glass-line bg-surface/65 px-4 py-3.5";
  const w = data?.window;
  const windowText = w ? (w.date === w.endDate ? `${shortDate(w.date)} · ${hhmm(w.start)}–${hhmm(w.end)} WIB` : `${shortDate(w.date)} ${hhmm(w.start)} – ${shortDate(w.endDate)} ${hhmm(w.end)} WIB`) : "Jadwal belum diatur";

  return (
    <section className="glass flex flex-col gap-5 rounded-[var(--radius-card)] p-4 sm:p-6" aria-labelledby="aux-mon-title" data-testid={`aux-monitoring-${formType}`}>
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="flex flex-col gap-1">
          <h2 id="aux-mon-title" className="text-[17px] font-semibold tracking-[-0.01em] text-fg">
            Monitoring · {TITLE[formType]}
          </h2>
          <p className="text-[13px] text-fg-muted">Terpisah dari kehadiran pembelajaran. Peserta yang berhak = daftar peserta pelatihan.</p>
        </div>
        <FreshnessBar lastSuccess={poll.lastSuccess} intervalMs={poll.intervalMs} refreshing={poll.refreshing} error={poll.error} paused={poll.paused} onRefresh={poll.refresh} testId="aux-freshness" />
      </div>
      <StaleBanner error={poll.error} lastSuccess={poll.lastSuccess} onRetry={poll.refresh} />
      <div className="flex flex-wrap items-center gap-2">
        {selector}
        {isKit ? (
          <Segmented<"list" | "items">
            label="Tampilan"
            value={view}
            onChange={(v) => {
              setView(v);
              setPage(1);
            }}
            options={[
              { value: "list", label: "Per Peserta" },
              { value: "items", label: "Rekap Barang" },
            ]}
            testId="aux-view"
          />
        ) : null}
      </div>
      {toast ? (
        <div role="status" className="rounded-[12px] border border-success/35 bg-success/10 px-3.5 py-2.5 text-[13px] text-fg" data-testid="void-toast">
          {toast}
        </div>
      ) : null}

      {!data ? (
        poll.error ? null : <div className="h-48 rounded-[14px] bg-surface-muted motion-safe:animate-pulse" aria-busy="true" />
      ) : (
        <>
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[13px] text-fg-muted" data-testid="aux-window">
            <span>Jadwal pengisian: <span className="text-fg">{windowText}</span></span>
            {w ? <AvailabilityBadge value={w.availability} /> : null}
            {data.location ? (
              <span className="inline-flex items-center gap-1">
                <MapPin className="size-3.5" aria-hidden="true" /> <span className="text-fg [overflow-wrap:anywhere]">{data.location}</span>
              </span>
            ) : null}
          </p>
          {data.issues.length ? (
            <p className="flex items-start gap-1.5 rounded-[12px] border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-[13px] text-fg">
              <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" /> Belum siap dibuka: {data.issues.join(" ")}
            </p>
          ) : null}
          <dl className={cn("grid grid-cols-2 gap-3", isKit ? "lg:grid-cols-6" : "lg:grid-cols-4")} data-testid="aux-summary-tiles">
            <div className={tile}>
              <dt className="text-[12px] font-medium text-fg-muted">Terdaftar</dt>
              <dd className="tabular text-[24px] font-semibold leading-none text-fg" data-testid="aux-R">{nf.format(m!.R)}</dd>
            </div>
            <div className={tile}>
              <dt className="text-[12px] font-medium text-fg-muted">Sudah mengisi</dt>
              <dd className="tabular text-[24px] font-semibold leading-none text-fg" data-testid="aux-H">{nf.format(m!.H)}</dd>
            </div>
            <div className={tile}>
              <dt className="text-[12px] font-medium text-fg-muted">Belum mengisi</dt>
              <dd className="tabular text-[24px] font-semibold leading-none text-fg" data-testid="aux-B">{m!.B === null ? "—" : nf.format(m!.B)}</dd>
            </div>
            {isKit && data.kit ? (
              <>
                <div className={tile}>
                  <dt className="text-[12px] font-medium text-fg-muted">Lengkap</dt>
                  <dd className="tabular text-[24px] font-semibold leading-none text-fg" data-testid="aux-complete">{nf.format(data.kit.complete)}</dd>
                </div>
                <div className={tile}>
                  <dt className="text-[12px] font-medium text-fg-muted">Sebagian</dt>
                  <dd className="tabular text-[24px] font-semibold leading-none text-fg" data-testid="aux-partial">{nf.format(data.kit.partial)}</dd>
                </div>
              </>
            ) : null}
            <div className={cn(tile, "border-accent/40")}>
              <dt className="text-[12px] font-medium text-fg-muted">Progres</dt>
              <dd className="flex flex-col gap-2">
                <span className="tabular text-[24px] font-semibold leading-none text-fg">{pct(m!.P)}</span>
                <ProgressBar value={m!.P} label="Progres pengisian" />
              </dd>
            </div>
          </dl>
          {isKit ? <p className="text-[12px] text-fg-muted">Lengkap/sebagian dihitung terhadap versi daftar barang yang ditandatangani masing-masing peserta. Belum mengisi tidak sama dengan tidak menerima.</p> : null}

          {data.view === "items" && data.items ? (
            <ItemRecap items={data.items} />
          ) : data.list ? (
            <>
              <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <div className="relative sm:w-72">
                    <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg-muted" />
                    <Input value={qInput} onChange={(e) => setQInput(e.target.value)} placeholder="Cari nama / unit…" aria-label="Cari nama atau unit" className="h-10 pl-9 text-[13px]" maxLength={100} data-testid="aux-search" />
                  </div>
                  <Segmented<Filter>
                    label="Filter status"
                    value={filter}
                    onChange={(v) => {
                      setFilter(v);
                      setPage(1);
                    }}
                    options={[
                      { value: "ALL", label: `Semua (${nf.format(data.list.counts.ALL)})` },
                      ...(isKit
                        ? [
                            { value: "LENGKAP" as Filter, label: `Lengkap (${nf.format(data.list.counts.LENGKAP)})` },
                            { value: "SEBAGIAN" as Filter, label: `Sebagian (${nf.format(data.list.counts.SEBAGIAN)})` },
                          ]
                        : [{ value: "SUDAH" as Filter, label: `Sudah (${nf.format(data.list.counts.SUDAH)})` }]),
                      { value: "BELUM", label: `Belum (${nf.format(data.list.counts.BELUM)})` },
                    ]}
                    testId="aux-filter"
                  />
                </div>
                <div className="flex flex-col items-start gap-1 lg:items-end">
                  <Button type="button" variant="secondary" size="sm" onClick={() => void copyMissing()} disabled={!!copyDisabledReason || copy.state === "busy"} loading={copy.state === "busy"} data-testid="aux-copy-missing">
                    <ClipboardCopy aria-hidden="true" /> Salin yang belum mengisi{missing ? ` (${nf.format(missing)})` : ""}
                  </Button>
                  <span className="text-[11.5px] text-fg-muted" aria-live="polite">
                    {copy.state === "done" ? `${nf.format(copy.count ?? 0)} nama disalin.` : copy.state === "error" ? copy.message : copyDisabledReason ?? "Seluruh daftar, tanpa NIP."}
                  </span>
                </div>
              </div>
              <AuxList list={data.list} isKit={isKit} onPage={setPage} onDetail={setDetail} filtered={!!q || filter !== "ALL"} />
            </>
          ) : null}
        </>
      )}

      {detail ? (
        <DetailDialog
          activityId={activityId}
          entryId={detail}
          withTitle={false}
          context={{ formType, sessionId: data?.window?.sessionId ?? null }}
          onClose={() => setDetail(null)}
          onVoided={(r) => {
            setToast(`Tanda tangan berhasil dihapus dari daftar hadir aktif. ${r.gateOpen ? "Peserta dapat mengisi ulang melalui tautan yang sama." : "Sesi tetap ditutup."} Unduh ulang PDF untuk mendapatkan daftar terbaru.`);
            poll.refresh();
          }}
        />
      ) : null}
      {copy.state === "manual" ? (
        <Modal open onOpenChange={(o) => !o && setCopy({ state: "idle" })} title="Salin daftar yang belum mengisi" description="Salin otomatis tidak tersedia pada koneksi ini. Pilih teks di bawah lalu salin secara manual.">
          <textarea readOnly value={copy.text} rows={Math.min(14, (copy.text ?? "").split("\n").length + 1)} onFocus={(e) => e.currentTarget.select()} className="w-full rounded-[10px] border border-line-input bg-surface px-3 py-2 text-[13px] text-fg" aria-label="Teks daftar yang belum mengisi" />
        </Modal>
      ) : null}
    </section>
  );
}

function AuxList({ list, isKit, onPage, onDetail, filtered }: { list: NonNullable<AuxMonitoring["list"]>; isKit: boolean; onPage: (p: number) => void; onDetail: (id: string) => void; filtered: boolean }) {
  if (list.items.length === 0) return <EmptyState icon={Users} title={filtered ? "Tidak ada yang cocok" : "Belum ada peserta"} description={filtered ? "Ubah kata kunci atau filter." : "Tambahkan peserta pada tab Partisipan."} />;
  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col divide-y divide-glass-line rounded-[14px] border border-glass-line md:hidden" aria-label="Daftar peserta" data-testid="aux-list-mobile">
        {list.items.map((r, i) => {
          const [label, tone] = STATUS_TEXT[r.status];
          return (
            <li key={r.entryId} className="flex items-start gap-3 px-3.5 py-3 text-[13px]">
              <span className="tabular w-6 shrink-0 pt-0.5 text-fg-muted">{(list.page - 1) * list.pageSize + i + 1}.</span>
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <p className="font-medium text-fg [overflow-wrap:anywhere]">{r.name}</p>
                <p className="text-[12px] text-fg-muted [overflow-wrap:anywhere]">{r.unitName}</p>
                <span className="flex flex-wrap items-center gap-1.5">
                  <Badge tone={tone}>{label}</Badge>
                  {isKit && r.received ? <span className="tabular text-[12px] text-fg">{r.received.checked}/{r.received.total} barang</span> : null}
                  {r.recordedAt ? <span className="text-[12px] text-fg-muted">{wibClock(r.recordedAt)} WIB</span> : null}
                </span>
              </div>
              <Button type="button" size="sm" variant="ghost" onClick={() => onDetail(r.entryId)} aria-label={`Detail ${r.name}`} data-testid="aux-detail-card">
                <Eye aria-hidden="true" />
              </Button>
            </li>
          );
        })}
      </ul>
      <div className="relative hidden overflow-x-auto rounded-[14px] border border-glass-line md:block">
        <table className="w-full min-w-[640px] text-left text-[13px]" data-testid="aux-list">
          <thead className="bg-surface-muted/70 text-[12px] text-fg-muted">
            <tr>
              <th scope="col" className="w-12 px-3 py-2.5 font-medium">No.</th>
              <th scope="col" className="px-3 py-2.5 font-medium">Nama</th>
              <th scope="col" className="px-3 py-2.5 font-medium">Unit Kerja / Instansi</th>
              <th scope="col" className="px-3 py-2.5 font-medium">Status</th>
              {isKit ? <th scope="col" className="px-3 py-2.5 font-medium">Barang</th> : null}
              <th scope="col" className="px-3 py-2.5 font-medium">Waktu</th>
              <th scope="col" className="px-3 py-2.5 text-right font-medium">
                <span className="sr-only">Aksi</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-glass-line">
            {list.items.map((r, i) => {
              const [label, tone] = STATUS_TEXT[r.status];
              return (
                <tr key={r.entryId}>
                  <td className="tabular px-3 py-2.5 text-fg-muted">{(list.page - 1) * list.pageSize + i + 1}</td>
                  <td className="px-3 py-2.5 font-medium text-fg [overflow-wrap:anywhere]">
                    {r.name}
                    <span className="block text-[11.5px] font-normal text-fg-muted">{r.positionTitle}</span>
                  </td>
                  <td className="px-3 py-2.5 text-fg [overflow-wrap:anywhere]">{r.unitName}</td>
                  <td className="px-3 py-2.5">
                    <Badge tone={tone}>{label}</Badge>
                  </td>
                  {isKit ? <td className="tabular px-3 py-2.5 text-fg">{r.received ? `${r.received.checked}/${r.received.total}` : "—"}</td> : null}
                  <td className="px-3 py-2.5 text-fg-muted">{r.recordedAt ? `${longDate(wibDay(r.recordedAt))}, ${wibClock(r.recordedAt)}` : "—"}</td>
                  <td className="px-3 py-2 text-right">
                    <Button type="button" size="sm" variant="ghost" onClick={() => onDetail(r.entryId)} aria-label={`Detail ${r.name}`} data-testid="aux-detail">
                      <Eye aria-hidden="true" /> Detail
                    </Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {list.pageCount > 1 ? (
        <div className="flex items-center justify-between gap-2 text-[12.5px] text-fg-muted">
          <span>
            Halaman {list.page} dari {list.pageCount} · {nf.format(list.total)} peserta
          </span>
          <span className="flex gap-1">
            <Button type="button" size="sm" variant="secondary" onClick={() => onPage(list.page - 1)} disabled={list.page <= 1} aria-label="Halaman sebelumnya">
              <ChevronLeft aria-hidden="true" />
            </Button>
            <Button type="button" size="sm" variant="secondary" onClick={() => onPage(list.page + 1)} disabled={list.page >= list.pageCount} aria-label="Halaman berikutnya">
              <ChevronRight aria-hidden="true" />
            </Button>
          </span>
        </div>
      ) : null}
    </div>
  );
}

function ItemRecap({ items }: { items: NonNullable<AuxMonitoring["items"]> }) {
  return (
    <div className="flex flex-col gap-3" data-testid="aux-items">
      <div className="relative overflow-x-auto rounded-[14px] border border-glass-line">
        <table className="w-full min-w-[560px] text-left text-[13px]">
          <thead className="bg-surface-muted/70 text-[12px] text-fg-muted">
            <tr>
              <th scope="col" className="px-3 py-2.5 font-medium">Barang</th>
              <th scope="col" className="px-3 py-2.5 font-medium">Diterima</th>
              <th scope="col" className="px-3 py-2.5 font-medium">Belum dikonfirmasi</th>
              <th scope="col" className="w-48 px-3 py-2.5 font-medium">Proporsi</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-glass-line">
            {items.rows.map((r) => (
              <tr key={r.itemId}>
                <td className="px-3 py-2.5 text-fg [overflow-wrap:anywhere]">
                  {r.label}
                  {!r.inCurrent ? <Badge tone="neutral" className="ml-1.5">Versi lama</Badge> : null}
                  {r.otherLabels.length ? <span className="block text-[11.5px] text-fg-muted">Nama lain: {r.otherLabels.join(", ")}</span> : null}
                </td>
                <td className="tabular px-3 py-2.5 text-fg">
                  {nf.format(r.checked)}/{nf.format(r.applicable)}
                </td>
                <td className="tabular px-3 py-2.5 text-fg">{nf.format(r.notConfirmed)}</td>
                <td className="px-3 py-2.5">
                  <ProgressBar value={r.applicable ? r.checked / r.applicable : null} label={`Proporsi ${r.label}`} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-[12px] text-fg-muted">
        Penyebut = penerimaan bertanda tangan yang memuat barang tersebut (barang yang ditambahkan setelah seseorang menandatangani tidak berlaku untuknya). {nf.format(items.signed)} penerimaan bertanda tangan · {nf.format(items.unsigned)} peserta belum mengisi.
        {items.versions.length > 1 ? ` Versi: ${items.versions.map((v) => `V${v.versionNo} (${nf.format(v.receipts)})`).join(", ")}.` : ""}
      </p>
    </div>
  );
}
