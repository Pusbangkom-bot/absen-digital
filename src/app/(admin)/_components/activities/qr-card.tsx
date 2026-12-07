"use client";

import { ArrowRight, BedDouble, Check, ChevronDown, Copy, Download, Expand, PackageCheck, QrCode } from "lucide-react";
import * as React from "react";
import type { FormType } from "@/modules/activities/client";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { cn } from "@/shared/ui/cn";
import { Modal } from "@/shared/ui/dialog";
import { useAdminApi } from "../admin-context";
import { hariTanggal, jam, nf } from "./shared";

type SessionRef = { date: string; start: string; end: string; title: string | null };
type FillStatus = "DRAFT" | "FINAL" | "OPEN" | "UPCOMING" | "CLOSED" | "NO_SESSION" | "NOT_READY";
type Reach = "DEVICE_ONLY" | "LOCAL_NETWORK" | "INSECURE" | "PUBLIC";
export type QrData = {
  formType: FormType;
  url: string;
  matrix: { size: number; dark: string };
  status: FillStatus;
  openSessions: number;
  totalSessions: number;
  current: SessionRef | null;
  next: SessionRef | null;
  reach: Reach;
};

/** Status pengisian (bahasa bisnis) — dihitung server dari gate efektif; QR stabil ≠ semua sesi terbuka. */
const STATUS: Record<FillStatus, { label: string; tone: "success" | "info" | "neutral" | "warning" | "gold" }> = {
  OPEN: { label: "Pengisian dibuka", tone: "success" },
  UPCOMING: { label: "Pengisian belum dibuka", tone: "info" },
  CLOSED: { label: "Pengisian ditutup", tone: "neutral" },
  NO_SESSION: { label: "Belum ada sesi", tone: "warning" },
  NOT_READY: { label: "Belum siap", tone: "warning" },
  DRAFT: { label: "Belum dipublikasikan", tone: "neutral" },
  FINAL: { label: "Final", tone: "gold" },
};

/** Pesan keterjangkauan kontekstual — hanya saat menyalin/membagikan/memperbesar; tidak ada pada domain HTTPS. */
const REACH_NOTE: Record<Reach, string | null> = {
  DEVICE_ONLY: "Tautan ini hanya dapat dibuka pada perangkat ini.",
  LOCAL_NETWORK: "Tautan ini hanya dapat dibuka dari jaringan yang sama.",
  INSECURE: "Tautan ini belum memakai koneksi aman (HTTPS).",
  PUBLIC: null,
};

function sessionText(s: SessionRef): string {
  return `${s.title ? `${s.title} · ` : ""}${hariTanggal(s.date)} · ${jam(s.start)}–${jam(s.end)} WIB`;
}

/** Kalimat keterangan singkat status (satu baris). */
export function statusDetail(q: QrData): string {
  switch (q.status) {
    case "OPEN":
      return q.current ? `Berlangsung: ${sessionText(q.current)}` : "Sesi sedang terbuka.";
    case "UPCOMING":
      return q.next ? `Sesi berikutnya: ${sessionText(q.next)}` : "Menunggu jadwal sesi.";
    case "CLOSED":
      return "Semua sesi telah ditutup.";
    case "NO_SESSION":
      return "Tambahkan sesi agar QR dapat dipakai.";
    case "NOT_READY":
      return "Lengkapi pengaturan pada tab Pengaturan.";
    case "DRAFT":
      return "QR dapat dipakai setelah kegiatan dipublikasikan.";
    case "FINAL":
      return "Kegiatan telah final. QR tidak lagi menerima pengisian.";
  }
}

export function FormIcon({ formType, className }: { formType: FormType; className?: string }) {
  const I = formType === "SEMINAR_KIT" ? PackageCheck : formType === "CHECKIN" ? BedDouble : QrCode;
  return <I className={cn("size-4 text-accent-fg", className)} aria-hidden="true" />;
}

function pathOf(m: QrData["matrix"]): string {
  let d = "";
  for (let r = 0; r < m.size; r++) for (let c = 0; c < m.size; c++) if (m.dark[r * m.size + c] === "1") d += `M${c + 4} ${r + 4}h1v1h-1z`;
  return d;
}

function svgText(m: QrData["matrix"]): string {
  const n = m.size + 8;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges"><rect width="${n}" height="${n}" fill="#fff"/><path d="${pathOf(m)}" fill="#000"/></svg>`;
}

function saveBlob(name: string, blob: Blob) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const FILE_LABEL: Record<FormType, string> = { PESERTA: "Daftar-Hadir-Peserta", PENGAJAR: "Daftar-Hadir-Pengajar", UMUM: "Daftar-Hadir", NARASUMBER: "Daftar-Hadir-Narasumber", SEMINAR_KIT: "Seminar-Kit", CHECKIN: "Check-in" };

/** Data QR satu jenis daftar hadir (admin, no-store). */
export function useQr(activityId: string, formType: FormType | null, refreshKey?: number) {
  const api = useAdminApi();
  const [qr, setQr] = React.useState<QrData | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!formType) return;
    let alive = true;
    void api<QrData>(`/api/admin/activities/${activityId}/qr?form=${formType}`).then((r) => {
      if (!alive) return;
      if (r.ok) {
        setQr(r.data);
        setError(null);
      } else setError(r.message);
    });
    return () => {
      alive = false;
    };
  }, [api, activityId, formType, refreshKey]);
  return { qr, error };
}

/** Gambar QR (SVG) — latar putih dengan quiet zone 4 modul; tanpa logo, tanpa crop. */
export function QrImage({ qr, title, className, testId = "qr-matrix" }: { qr: QrData | null; title: string; className?: string; testId?: string }) {
  return (
    <div className={cn("flex shrink-0 items-center justify-center rounded-[12px] bg-white p-1.5 shadow-[0_1px_0_var(--glass-highlight),0_8px_24px_-16px_rgb(8_15_28/0.45)] ring-1 ring-black/5", className)}>
      {qr ? (
        <svg role="img" data-testid={testId} aria-label={`QR ${title}`} viewBox={`0 0 ${qr.matrix.size + 8} ${qr.matrix.size + 8}`} className="size-full" shapeRendering="crispEdges">
          <rect width={qr.matrix.size + 8} height={qr.matrix.size + 8} fill="#fff" />
          <path d={pathOf(qr.matrix)} fill="#000" />
        </svg>
      ) : (
        <span className="text-[12px] text-[#4F5B6B]">Memuat…</span>
      )}
    </div>
  );
}

/** Salin tautan (Clipboard API hanya di konteks aman) + umpan balik kontekstual keterjangkauan. */
function useCopy(qr: QrData | null) {
  const [state, setState] = React.useState<"idle" | "done" | "manual">("idle");
  const timer = React.useRef<number | undefined>(undefined);
  React.useEffect(() => () => window.clearTimeout(timer.current), []);
  async function copy() {
    if (!qr) return;
    try {
      if (!navigator.clipboard) throw new Error();
      await navigator.clipboard.writeText(qr.url);
      setState("done");
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setState("idle"), 4000);
    } catch {
      setState("manual");
    }
  }
  return { state, copy, reset: () => setState("idle") };
}

/** Unduh QR: satu tindakan dengan pilihan PNG (cetak) atau SVG (vektor). */
function DownloadMenu({ qr, activityId, formType, onDone, size = "sm" }: { qr: QrData | null; activityId: string; formType: FormType; onDone: (msg: string | null, error?: boolean) => void; size?: "sm" | "md" }) {
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const ids = React.useId();
  const wrap = React.useRef<HTMLDivElement | null>(null);
  const trigger = { focus() { wrap.current?.querySelector<HTMLButtonElement>("button[aria-haspopup]")?.focus(); } };
  React.useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    window.setTimeout(() => wrap.current?.querySelector<HTMLButtonElement>("[role=menuitem]")?.focus(), 0);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  async function png() {
    setOpen(false);
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/activities/${activityId}/qr?form=${formType}&format=png`, { cache: "no-store" });
      if (!res.ok || res.headers.get("content-type") !== "image/png") throw new Error();
      saveBlob(`QR-${FILE_LABEL[formType]}.png`, await res.blob());
      onDone("QR (PNG) diunduh.");
    } catch {
      onDone("QR gagal diunduh. Coba lagi.", true);
    } finally {
      setBusy(false);
      trigger.focus();
    }
  }
  function svg() {
    setOpen(false);
    if (!qr) return;
    saveBlob(`QR-${FILE_LABEL[formType]}.svg`, new Blob([svgText(qr.matrix)], { type: "image/svg+xml" }));
    onDone("QR (SVG) diunduh.");
    trigger.focus();
  }
  function onKey(e: React.KeyboardEvent) {
    if (e.key === "Escape" && open) {
      e.stopPropagation();
      setOpen(false);
      trigger.focus();
    }
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && open) {
      e.preventDefault();
      const items = [...(wrap.current?.querySelectorAll<HTMLButtonElement>("[role=menuitem]") ?? [])];
      const i = items.indexOf(document.activeElement as HTMLButtonElement);
      items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
    }
  }
  return (
    <div ref={wrap} className="relative" onKeyDown={onKey}>
      <Button type="button" variant="secondary" size={size} disabled={!qr} loading={busy} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? `${ids}-m` : undefined} onClick={() => setOpen((o) => !o)} data-testid={`qr-download-${formType}`}>
        <Download aria-hidden="true" /> Unduh QR <ChevronDown aria-hidden="true" className="-mr-1 opacity-70" />
      </Button>
      {open ? (
        <div id={`${ids}-m`} role="menu" aria-label="Format unduhan QR" className="glass-strong absolute left-0 top-full z-20 mt-1.5 flex w-56 flex-col gap-0.5 rounded-[12px] border border-glass-line p-1.5 shadow-[var(--shadow-float)]">
          <button type="button" role="menuitem" className="flex flex-col items-start rounded-[8px] px-3 py-2 text-left hover:bg-surface-muted focus-visible:bg-surface-muted focus-visible:outline-2 focus-visible:outline-focus" onClick={() => void png()} data-testid={`qr-png-${formType}`}>
            <span className="text-[13px] font-medium text-fg">PNG</span>
            <span className="text-[11.5px] text-fg-muted">Untuk dicetak atau dibagikan</span>
          </button>
          <button type="button" role="menuitem" className="flex flex-col items-start rounded-[8px] px-3 py-2 text-left hover:bg-surface-muted focus-visible:bg-surface-muted focus-visible:outline-2 focus-visible:outline-focus" onClick={svg} data-testid={`qr-svg-${formType}`}>
            <span className="text-[13px] font-medium text-fg">SVG</span>
            <span className="text-[11.5px] text-fg-muted">Vektor untuk desain/spanduk</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** Baris umpan balik di bawah tombol (status tindakan + pesan keterjangkauan kontekstual). */
function Feedback({ qr, copy, note, formType }: { qr: QrData | null; copy: ReturnType<typeof useCopy>; note: { text: string; error?: boolean } | null; formType: FormType }) {
  const reach = qr ? REACH_NOTE[qr.reach] : null;
  const text = copy.state === "done" ? "Tautan disalin." : note?.text ?? null;
  return (
    <>
      {copy.state === "manual" && qr ? (
        <div className="flex w-full flex-col gap-1">
          <label htmlFor={`link-${formType}`} className="text-[12px] text-fg-muted">
            Salin otomatis tidak tersedia. Salin tautan berikut secara manual:
          </label>
          <input id={`link-${formType}`} autoFocus readOnly value={qr.url} className="h-9 w-full rounded-[8px] border border-line-input bg-surface px-2 text-[12px] text-fg" onFocus={(e) => e.currentTarget.select()} />
        </div>
      ) : null}
      <p aria-live="polite" className={cn("min-h-[18px] text-[12px]", note?.error ? "text-danger" : "text-fg-muted")} data-testid={`qr-feedback-${formType}`}>
        {text ? (
          <>
            {text}
            {!note?.error && reach && (copy.state === "done" || note) ? <span data-testid="qr-reach-note"> {reach}</span> : null}
          </>
        ) : null}
      </p>
    </>
  );
}

/** Dialog QR besar untuk presentasi/pemindaian (komponen dialog existing; fokus kembali ke pemicu). */
function QrExpandDialog({ qr, title, subtitle, activityId, formType, onOpenChange }: { qr: QrData; title: string; subtitle?: string; activityId: string; formType: FormType; onOpenChange: (o: boolean) => void }) {
  const [note, setNote] = React.useState<{ text: string; error?: boolean } | null>(null);
  const reach = REACH_NOTE[qr.reach];
  return (
    <Modal open onOpenChange={onOpenChange} title={title} {...(subtitle ? { description: subtitle } : {})} size="lg" testId={`qr-expand-${formType}`}>
      <div className="flex flex-col items-center gap-4">
        <QrImage qr={qr} title={title} className="size-[min(420px,72vw)] p-3" testId="qr-matrix-large" />
        <Badge tone={STATUS[qr.status].tone} dot>
          {STATUS[qr.status].label}
        </Badge>
        {reach ? <p className="text-center text-[12.5px] text-fg-muted" data-testid="qr-reach-note">{reach}</p> : null}
        <DownloadMenu qr={qr} activityId={activityId} formType={formType} onDone={(t, e) => setNote(t ? { text: t, ...(e ? { error: true } : {}) } : null)} />
        {note ? <p aria-live="polite" className={cn("text-[12px]", note.error ? "text-danger" : "text-fg-muted")}>{note.text}</p> : null}
      </div>
    </Modal>
  );
}

/**
 * Panel QR & Absensi: QR besar (± 224 px desktop) dengan status pengisian, detail, dan tindakan di sebelahnya.
 * Tata letak mengikuti lebar panel sendiri (container query): dua kolom bila cukup ruang, bertumpuk bila sempit.
 */
export function QrPanel({ activityId, formType, title, scheme, refreshKey, wide = false }: { activityId: string; formType: FormType; title: string; scheme?: string; refreshKey?: number; wide?: boolean }) {
  const { qr, error } = useQr(activityId, formType, refreshKey);
  const copy = useCopy(qr);
  const [note, setNote] = React.useState<{ text: string; error?: boolean } | null>(null);
  const [expand, setExpand] = React.useState(false);
  const st = qr ? STATUS[qr.status] : null;
  return (
    <article className="glass @container relative overflow-hidden rounded-[var(--radius-card)]" aria-labelledby={`qr-t-${formType}`} data-testid={`qr-${formType}`}>
      <div aria-hidden="true" className="hairline-gold absolute inset-x-6 top-0 h-px opacity-60" />
      <div className={cn("flex flex-col items-center gap-5 p-5 sm:p-6 @lg:flex-row @lg:items-stretch", wide && "@3xl:gap-8")}>
        <div className="flex flex-col items-center gap-2">
          <QrImage qr={qr} title={title} className={cn("size-[min(232px,68vw)]", !wide && "@lg:size-[196px]")} />
          <Button type="button" variant="ghost" size="sm" className="text-[12.5px]" disabled={!qr} onClick={() => setExpand(true)} data-testid={`qr-expand-open-${formType}`}>
            <Expand aria-hidden="true" /> Perbesar QR
          </Button>
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-4 self-stretch">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="grid size-9 shrink-0 place-items-center rounded-[10px] border border-accent/35 bg-accent-soft" aria-hidden="true">
                <FormIcon formType={formType} className="text-accent-soft-fg" />
              </span>
              <div className="min-w-0">
                <h2 id={`qr-t-${formType}`} className="text-[15px] font-semibold text-fg">
                  {title}
                </h2>
                {scheme ? <p className="text-[12.5px] text-fg-muted">{scheme}</p> : null}
              </div>
            </div>
            {st ? (
              <Badge tone={st.tone} dot data-testid="qr-status-badge">
                {st.label}
              </Badge>
            ) : null}
          </div>
          {qr ? (
            <p className="text-[13px] leading-relaxed text-fg" data-testid="qr-status">
              {statusDetail(qr)}
            </p>
          ) : (
            <p className="text-[13px] text-fg-muted">{error ?? "Memuat status…"}</p>
          )}
          {qr && qr.status !== "DRAFT" && qr.status !== "NOT_READY" && qr.totalSessions > 0 ? (
            <dl className={cn("grid grid-cols-2 gap-3", wide && "@3xl:grid-cols-3")}>
              <div className="rounded-[12px] border border-glass-line bg-surface/55 px-3.5 py-2.5">
                <dt className="text-[11.5px] text-fg-muted">Sesi terbuka</dt>
                <dd className="tabular text-[17px] font-semibold text-fg" data-testid="qr-open-count">
                  {nf.format(qr.openSessions)}
                </dd>
              </div>
              <div className="rounded-[12px] border border-glass-line bg-surface/55 px-3.5 py-2.5">
                <dt className="text-[11.5px] text-fg-muted">Total sesi</dt>
                <dd className="tabular text-[17px] font-semibold text-fg">{nf.format(qr.totalSessions)}</dd>
              </div>
              {wide && qr.next && qr.status === "OPEN" ? (
                <div className="col-span-2 rounded-[12px] border border-glass-line bg-surface/55 px-3.5 py-2.5 @3xl:col-span-1">
                  <dt className="text-[11.5px] text-fg-muted">Sesi berikutnya</dt>
                  <dd className="text-[13px] font-medium text-fg">{`${hariTanggal(qr.next.date)} · ${jam(qr.next.start)}`}</dd>
                </div>
              ) : null}
            </dl>
          ) : null}
          <div className="mt-auto flex flex-col gap-2">
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="md"
                onClick={() => {
                  setNote(null);
                  void copy.copy();
                }}
                disabled={!qr}
                data-testid={`qr-copy-${formType}`}
              >
                {copy.state === "done" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />} {copy.state === "done" ? "Tautan disalin" : "Salin Tautan"}
              </Button>
              <DownloadMenu
                qr={qr}
                activityId={activityId}
                formType={formType}
                size="md"
                onDone={(t, e) => {
                  copy.reset();
                  setNote(t ? { text: t, ...(e ? { error: true } : {}) } : null);
                }}
              />
            </div>
            <Feedback qr={qr} copy={copy} note={note} formType={formType} />
          </div>
        </div>
      </div>
      {expand && qr ? <QrExpandDialog qr={qr} title={title} {...(scheme ? { subtitle: scheme } : {})} activityId={activityId} formType={formType} onOpenChange={setExpand} /> : null}
    </article>
  );
}

/** Satu baris ringkas di panel Akses Absensi (2–4 jenis daftar hadir). */
function AccessRow({ activityId, formType, title, refreshKey }: { activityId: string; formType: FormType; title: string; refreshKey?: number }) {
  const { qr, error } = useQr(activityId, formType, refreshKey);
  const copy = useCopy(qr);
  const st = qr ? STATUS[qr.status] : null;
  const reach = qr ? REACH_NOTE[qr.reach] : null;
  return (
    <li className="flex flex-col gap-1.5 py-3 first:pt-0 last:pb-0" data-testid={`access-${formType}`}>
      <div className="flex items-center gap-2.5">
        <FormIcon formType={formType} />
        <span className="min-w-0 flex-1 text-[13.5px] font-medium text-fg">{title}</span>
        {st ? (
          <Badge tone={st.tone} dot>
            {st.label}
          </Badge>
        ) : (
          <span className="text-[12px] text-fg-muted">{error ?? "Memuat…"}</span>
        )}
        <Button type="button" variant="ghost" size="icon" className="size-9" disabled={!qr} onClick={() => void copy.copy()} aria-label={`Salin tautan ${title}`} data-testid={`access-copy-${formType}`}>
          {copy.state === "done" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        </Button>
      </div>
      {qr ? <p className="pl-[26px] text-[12px] text-fg-muted">{statusDetail(qr)}</p> : null}
      {copy.state === "done" ? (
        <p aria-live="polite" className="pl-[26px] text-[12px] text-fg-muted">
          Tautan disalin.{reach ? ` ${reach}` : ""}
        </p>
      ) : null}
      {copy.state === "manual" && qr ? <input aria-label={`Tautan ${title}`} autoFocus readOnly value={qr.url} className="ml-[26px] h-9 rounded-[8px] border border-line-input bg-surface px-2 text-[12px] text-fg" onFocus={(e) => e.currentTarget.select()} /> : null}
    </li>
  );
}

/**
 * Ringkasan → panel "Akses Absensi": akses cepat, bukan duplikasi layar pengelolaan. Satu QR: thumbnail yang dapat
 * dipindai + status + Salin Tautan + Lihat QR & Absensi. 2–4 QR: daftar jenis + status + akses ke panel lengkap.
 */
export function AccessPanel({ activityId, forms, refreshKey, onOpen }: { activityId: string; forms: Array<{ formType: FormType; title: string }>; refreshKey?: number; onOpen: () => void }) {
  const single = forms.length === 1 ? forms[0]! : null;
  const { qr } = useQr(activityId, single?.formType ?? null, refreshKey);
  const copy = useCopy(single ? qr : null);
  const reach = qr ? REACH_NOTE[qr.reach] : null;
  return (
    <section className="glass @container relative flex flex-col gap-4 overflow-hidden rounded-[var(--radius-card)] p-5 sm:p-6" aria-labelledby="akses-absensi-t" data-testid="access-panel">
      <div aria-hidden="true" className="hairline-gold absolute inset-x-6 top-0 h-px opacity-60" />
      <div className="flex items-center justify-between gap-2">
        <h2 id="akses-absensi-t" className="text-[15px] font-semibold text-fg">
          Akses Absensi
        </h2>
        {single && qr ? (
          <Badge tone={STATUS[qr.status].tone} dot data-testid="qr-status-badge">
            {STATUS[qr.status].label}
          </Badge>
        ) : null}
      </div>
      {single ? (
        <div className="flex flex-col items-center gap-4 @sm:flex-row @sm:items-start">
          <QrImage qr={qr} title={single.title} className="size-[168px]" />
          <div className="flex min-w-0 flex-1 flex-col gap-2 self-stretch">
            <p className="text-[13.5px] font-medium text-fg">QR Daftar Hadir</p>
            <p className="text-[12.5px] leading-relaxed text-fg-muted" data-testid="qr-status">
              {qr ? statusDetail(qr) : "Memuat status…"}
            </p>
            <div className="mt-auto flex flex-wrap gap-2 pt-1">
              <Button type="button" size="sm" disabled={!qr} onClick={() => void copy.copy()} data-testid={`qr-copy-${single.formType}`}>
                {copy.state === "done" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />} {copy.state === "done" ? "Tautan disalin" : "Salin Tautan"}
              </Button>
              <Button type="button" variant="secondary" size="sm" onClick={onOpen} data-testid="access-open-absensi">
                Lihat QR &amp; Absensi <ArrowRight aria-hidden="true" />
              </Button>
            </div>
            {copy.state === "done" && reach ? (
              <p aria-live="polite" className="text-[12px] text-fg-muted" data-testid="qr-reach-note">
                {reach}
              </p>
            ) : null}
            {copy.state === "manual" && qr ? <input aria-label="Tautan daftar hadir" autoFocus readOnly value={qr.url} className="h-9 w-full rounded-[8px] border border-line-input bg-surface px-2 text-[12px] text-fg" onFocus={(e) => e.currentTarget.select()} /> : null}
          </div>
        </div>
      ) : (
        <>
          <ul className="flex flex-col divide-y divide-glass-line">
            {forms.map((f) => (
              <AccessRow key={f.formType} activityId={activityId} formType={f.formType} title={f.title} {...(refreshKey !== undefined ? { refreshKey } : {})} />
            ))}
          </ul>
          <Button type="button" variant="secondary" size="sm" className="self-start" onClick={onOpen} data-testid="access-open-absensi">
            Lihat QR &amp; Absensi <ArrowRight aria-hidden="true" />
          </Button>
        </>
      )}
    </section>
  );
}
