"use client";

import { Ban, Check, Circle, Clock3, Minus, RefreshCw, RotateCcw, Radio, TriangleAlert, Lock } from "lucide-react";
import * as React from "react";
import { AVAILABILITY_LABEL, CELL_LABEL, formatPercent, type Availability, type CellStatus } from "@/modules/monitoring/client";
import { Button } from "@/shared/ui/button";
import { cn } from "@/shared/ui/cn";

export const nf = new Intl.NumberFormat("id-ID");

/** Jam WIB "10.42" dari ISO instant. */
export function wibClock(iso: string): string {
  return new Intl.DateTimeFormat("id-ID", { timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso)).replace(":", ".");
}
/** Tanggal WIB "YYYY-MM-DD" dari ISO instant. */
export function wibDay(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}
const HARI = ["Min", "Sen", "Sel", "Rab", "Kam", "Jum", "Sab"];
const HARI_PANJANG = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];
const BLN = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
const BULAN = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];
function ymd(iso: string) {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return { y, m, d, dow: new Date(Date.UTC(y, m - 1, d)).getUTCDay() };
}
/** "Sen, 7 Des" */
export function shortDate(iso: string): string {
  const p = ymd(iso);
  return `${HARI[p.dow]}, ${p.d} ${BLN[p.m - 1]}`;
}
/** "Senin, 7 Desember 2026" */
export function longDate(iso: string): string {
  const p = ymd(iso);
  return `${HARI_PANJANG[p.dow]}, ${p.d} ${BULAN[p.m - 1]} ${p.y}`;
}
/** "7–8 Des 2026" */
export function dateRange(a: string | null, b: string | null): string {
  if (!a) return "—";
  const x = ymd(a);
  if (!b || a === b) return `${x.d} ${BLN[x.m - 1]} ${x.y}`;
  const y = ymd(b);
  if (x.y === y.y && x.m === y.m) return `${x.d}–${y.d} ${BLN[x.m - 1]} ${x.y}`;
  if (x.y === y.y) return `${x.d} ${BLN[x.m - 1]} – ${y.d} ${BLN[y.m - 1]} ${x.y}`;
  return `${x.d} ${BLN[x.m - 1]} ${x.y} – ${y.d} ${BLN[y.m - 1]} ${y.y}`;
}
export const hhmm = (t: string) => t.replace(":", ".");
export const pct = formatPercent;

// ── Kesegaran data & status pembaruan ───────────────────────────────────────

export function FreshnessBar({ lastSuccess, intervalMs, refreshing, error, paused, onRefresh, testId = "freshness" }: { lastSuccess: string | null; intervalMs: number; refreshing: boolean; error: string | null; paused: boolean; onRefresh: () => void; testId?: string }) {
  const auto = intervalMs > 0 ? `Pembaruan otomatis setiap ${Math.round(intervalMs / 1000)} detik` : "Tidak diperbarui otomatis";
  return (
    <div className="flex flex-col items-stretch gap-2 sm:items-end" data-testid={testId}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 sm:justify-end">
        <span className="inline-flex items-center gap-1.5 text-[12.5px] text-fg-muted">
          <span aria-hidden="true" className={cn("size-1.5 rounded-full", error ? "bg-warning" : intervalMs > 0 && !paused ? "bg-success" : "bg-fg-muted/60")} />
          {paused && intervalMs > 0 && !error ? "Pembaruan dijeda (tab tidak aktif)" : auto}
        </span>
        <Button type="button" variant="secondary" size="sm" onClick={onRefresh} disabled={refreshing} data-testid={`${testId}-refresh`}>
          <RefreshCw aria-hidden="true" className={cn(refreshing && "motion-safe:animate-spin")} /> Perbarui
        </Button>
      </div>
      <p className="text-[12px] text-fg-muted sm:text-right" aria-live="polite">
        {lastSuccess ? (
          <>
            Terakhir diperbarui <span className="tabular font-medium text-fg">{wibClock(lastSuccess)} WIB</span>
          </>
        ) : (
          "Memuat data…"
        )}
      </p>
    </div>
  );
}

export function StaleBanner({ error, lastSuccess, onRetry }: { error: string | null; lastSuccess: string | null; onRetry: () => void }) {
  if (!error) return null;
  return (
    <div role="status" className="flex flex-col gap-2 rounded-[12px] border border-warning/45 bg-warning/10 px-4 py-3 text-[13px] text-fg sm:flex-row sm:items-center sm:justify-between" data-testid="stale-banner">
      <span className="flex items-start gap-2">
        <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
        <span>
          Pembaruan gagal. {lastSuccess ? `Menampilkan data terakhir pukul ${wibClock(lastSuccess)} WIB.` : "Data belum dapat dimuat."} <span className="text-fg-muted">({error})</span>
        </span>
      </span>
      <Button type="button" variant="secondary" size="sm" onClick={onRetry}>
        <RotateCcw aria-hidden="true" /> Coba lagi
      </Button>
    </div>
  );
}

// ── KPI & progres ───────────────────────────────────────────────────────────

export function KpiTile({ label, value, unit, hint, tone, testId }: { label: string; value: React.ReactNode; unit: string; hint?: string; tone?: "gold" | "warning"; testId?: string }) {
  return (
    <div className={cn("relative flex min-w-0 flex-col gap-1 overflow-hidden rounded-[16px] border border-glass-line bg-surface/65 px-4 py-4 sm:px-5", tone === "gold" && "border-accent/40")} data-testid={testId}>
      {tone === "gold" ? <div aria-hidden="true" className="hairline-gold absolute inset-x-4 top-0 h-px" /> : null}
      <dt className="text-[12.5px] font-medium text-fg-muted">{label}</dt>
      <dd className="flex items-baseline gap-1.5">
        <span className={cn("tabular text-[30px] font-semibold leading-none tracking-[-0.025em]", tone === "warning" ? "text-fg" : "text-fg")}>{value}</span>
        <span className="text-[12.5px] text-fg-muted">{unit}</span>
      </dd>
      {hint ? <dd className="text-[11.5px] leading-snug text-fg-muted">{hint}</dd> : null}
    </div>
  );
}

/** Bar progres H/R; null → tidak dirender (tampilkan "—" + alasan di pemanggil). */
export function ProgressBar({ value, label, className }: { value: number | null; label: string; className?: string }) {
  if (value === null) return null;
  const v = Math.max(0, Math.min(1, value));
  return (
    <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v * 1000) / 10} aria-valuetext={pct(v)} className={cn("h-1.5 w-full overflow-hidden rounded-full bg-fg-muted/15", className)}>
      <div className="h-full rounded-full bg-[linear-gradient(90deg,#80632F,#C5A66D)] transition-[width] duration-500 ease-[var(--ease-standard)] motion-reduce:transition-none dark:bg-[linear-gradient(90deg,#C5A66D,#E2C58C)]" style={{ width: `${v * 100}%` }} />
    </div>
  );
}

// ── Status ──────────────────────────────────────────────────────────────────

const AV_STYLE: Record<Availability, { cls: string; icon: typeof Check }> = {
  DIBUKA: { cls: "border-success/40 bg-success/10 text-[#166534] dark:text-success", icon: Radio },
  DIBUKA_KEMBALI: { cls: "border-accent/50 bg-accent-soft text-accent-soft-fg", icon: RotateCcw },
  BELUM_DIBUKA: { cls: "border-line-input/60 bg-surface/70 text-fg-muted", icon: Clock3 },
  DITUTUP: { cls: "border-line-input/60 bg-surface-muted text-fg", icon: Lock },
  DITUTUP_BELUM_DIBUKA: { cls: "border-line-input/60 bg-surface-muted text-fg", icon: Lock },
  DIBATALKAN: { cls: "border-danger/30 bg-danger-soft text-danger", icon: Ban },
  TIDAK_AKTIF: { cls: "border-line-input/60 bg-surface/70 text-fg-muted", icon: Minus },
};

export function AvailabilityBadge({ value, className }: { value: Availability; className?: string }) {
  const s = AV_STYLE[value];
  const Icon = s.icon;
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11.5px] font-medium leading-5", s.cls, className)} data-testid="availability">
      <Icon className="size-3" aria-hidden="true" strokeWidth={2.25} /> {AVAILABILITY_LABEL[value]}
    </span>
  );
}

const CELL_STYLE: Record<CellStatus, { cls: string; icon: typeof Check }> = {
  SUDAH: { cls: "text-[#166534] dark:text-success", icon: Check },
  BELUM: { cls: "text-[#9A6200] dark:text-warning", icon: Circle },
  BELUM_DIBUKA: { cls: "text-fg-muted", icon: Clock3 },
  DIBATALKAN: { cls: "text-danger", icon: Ban },
  TIDAK_DITUGASKAN: { cls: "text-fg-muted/70", icon: Minus },
};

export function CellIcon({ status, className }: { status: CellStatus; className?: string }) {
  const s = CELL_STYLE[status];
  const Icon = s.icon;
  return <Icon className={cn("size-4", s.cls, className)} aria-hidden="true" strokeWidth={status === "SUDAH" ? 2.5 : 2} />;
}

export function StatusLabel({ status, time }: { status: CellStatus; time?: string | null }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[13px] text-fg">
      <CellIcon status={status} />
      {CELL_LABEL[status]}
      {time ? <span className="tabular text-fg-muted">· {wibClock(time)}</span> : null}
    </span>
  );
}

export function Legend() {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-[12px] text-fg-muted" aria-label="Legenda status">
      {(Object.keys(CELL_LABEL) as CellStatus[]).map((k) => (
        <li key={k} className="inline-flex items-center gap-1.5">
          <CellIcon status={k} className="size-3.5" /> {CELL_LABEL[k]}
        </li>
      ))}
    </ul>
  );
}

export function FormLabel(t: string): string {
  return t === "PESERTA" ? "Peserta" : t === "PENGAJAR" ? "Pengajar" : t === "NARASUMBER" ? "Narasumber" : t === "SEMINAR_KIT" ? "Seminar Kit" : t === "CHECKIN" ? "Check-in" : "Daftar Hadir";
}

export function Segmented<T extends string>({ label, value, options, onChange, testId }: { label: string; value: T; options: Array<{ value: T; label: string; disabled?: boolean }>; onChange: (v: T) => void; testId?: string }) {
  return (
    <div role="group" aria-label={label} className="inline-flex w-fit flex-wrap rounded-[11px] border border-glass-line bg-surface/60 p-0.5" data-testid={testId}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          disabled={o.disabled}
          onClick={() => onChange(o.value)}
          className={cn(
            "inline-flex h-8 items-center gap-1.5 rounded-[9px] px-3 text-[12.5px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus disabled:cursor-not-allowed disabled:opacity-50",
            value === o.value ? "bg-primary text-primary-fg shadow-sm" : "text-fg-muted hover:text-fg",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function sessionTitle(s: { title: string | null; date: string; endDate: string; start: string; end: string }, withTitle: boolean): string {
  const when = s.endDate !== s.date ? `${shortDate(s.date)} ${hhmm(s.start)} – ${shortDate(s.endDate)} ${hhmm(s.end)} WIB` : `${shortDate(s.date)} · ${hhmm(s.start)}–${hhmm(s.end)} WIB`;
  return withTitle && s.title ? `${s.title} — ${when}` : when;
}
