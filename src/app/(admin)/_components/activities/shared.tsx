"use client";

import * as React from "react";
import { GATE_LABEL, MODE_LABEL, TIME_LABEL, type GateMode, type GateState, type TimeLabel } from "@/modules/activities/client";
import { Badge } from "@/shared/ui/badge";
import { cn } from "@/shared/ui/cn";

const HARI = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];
const BULAN = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];

function parts(iso: string) {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return { y, m, d, dow: new Date(Date.UTC(y, m - 1, d)).getUTCDay() };
}

/** "7 Desember 2026" */
export function tanggal(iso: string | null | undefined): string {
  if (!iso) return "-";
  const p = parts(iso);
  return `${p.d} ${BULAN[p.m - 1]} ${p.y}`;
}

/** "Senin, 7 Desember 2026" */
export function hariTanggal(iso: string): string {
  const p = parts(iso);
  return `${HARI[p.dow]}, ${p.d} ${BULAN[p.m - 1]} ${p.y}`;
}

/** "7–8 Desember 2026" / "30 November – 2 Desember 2026" */
export function rentang(start: string | null, end: string | null): string {
  if (!start || !end) return start ? tanggal(start) : "Tanggal belum diisi";
  if (start === end) return tanggal(start);
  const a = parts(start);
  const b = parts(end);
  if (a.y === b.y && a.m === b.m) return `${a.d}–${b.d} ${BULAN[a.m - 1]} ${a.y}`;
  if (a.y === b.y) return `${a.d} ${BULAN[a.m - 1]} – ${b.d} ${BULAN[b.m - 1]} ${a.y}`;
  return `${tanggal(start)} – ${tanggal(end)}`;
}

/** "08.00" (gaya Indonesia) dari "08:00". */
export function jam(t: string): string {
  return t.replace(":", ".");
}

/** Jam WIB dari ISO instant. */
export function jamDariIso(iso: string): string {
  return new Intl.DateTimeFormat("id-ID", { timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso)).replace(":", ".");
}

export function LifecycleBadge({ status, timeLabel }: { status: "DRAF" | "DIPUBLIKASIKAN" | "FINAL"; timeLabel?: TimeLabel | null }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {status === "DRAF" ? (
        <Badge tone="neutral" dot>
          Draf
        </Badge>
      ) : status === "FINAL" ? (
        <Badge tone="info" dot>
          Final
        </Badge>
      ) : (
        <Badge tone="gold" dot>
          Dipublikasikan
        </Badge>
      )}
      {status !== "DRAF" && timeLabel ? <Badge tone={timeLabel === "BERLANGSUNG" ? "success" : "neutral"}>{TIME_LABEL[timeLabel]}</Badge> : null}
    </span>
  );
}

export function GateBadge({ state, manual, mode }: { state: GateState; manual: boolean; mode: GateMode }) {
  const tone = state === "TERBUKA" ? "success" : state === "DITUTUP" || state === "DIBATALKAN" ? "neutral" : state === "BELUM_DIBUKA" ? "info" : "neutral";
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <Badge tone={tone} dot>
        {GATE_LABEL[state]}
      </Badge>
      {manual ? <Badge tone="gold">{MODE_LABEL[mode]}</Badge> : null}
    </span>
  );
}

/** Kepala halaman premium (pola Database Pegawai M2). */
export function PageHero({ eyebrow, title, description, actions, children }: { eyebrow: string; title: React.ReactNode; description?: React.ReactNode; actions?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <section className="glass relative overflow-hidden rounded-[var(--radius-panel)] px-6 py-6 sm:px-8 sm:py-7">
      <div aria-hidden="true" className="pointer-events-none absolute inset-0">
        <div className="grid-pattern absolute inset-0 [mask-image:linear-gradient(90deg,transparent_40%,#000_100%)]" />
        <div className="absolute -right-20 -top-24 size-72 rounded-full bg-[radial-gradient(circle,var(--glow-gold),transparent_70%)]" />
        <div className="hairline-gold absolute inset-x-8 bottom-0 h-px" />
      </div>
      <div className="relative flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
        <div className="flex min-w-0 max-w-3xl flex-col gap-1.5">
          <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-accent-fg">{eyebrow}</p>
          <h1 className="break-words text-[26px] font-semibold leading-tight tracking-[-0.025em] text-fg sm:text-[28px]">{title}</h1>
          {description ? <div className="text-sm text-fg-muted">{description}</div> : null}
        </div>
        {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
      </div>
      {children ? <div className="relative mt-6">{children}</div> : null}
    </section>
  );
}

export function StatTile({ label, value, hint, tone }: { label: string; value: React.ReactNode; hint?: string; tone?: "gold" }) {
  return (
    <div className={cn("relative overflow-hidden rounded-[14px] border border-glass-line bg-surface/60 px-4 py-3.5", tone === "gold" && "border-accent/40")}>
      {tone === "gold" ? <div aria-hidden="true" className="hairline-gold absolute inset-x-3 top-0 h-px" /> : null}
      <dt className="text-[12px] text-fg-muted">{label}</dt>
      <dd className="tabular mt-1 text-[22px] font-semibold leading-none tracking-[-0.02em] text-fg">{value}</dd>
      {hint ? <dd className="mt-1 text-[11.5px] text-fg-muted">{hint}</dd> : null}
    </div>
  );
}

export function Notice({ tone = "info", title, children, className, testId }: { tone?: "info" | "warning" | "danger" | "success"; title?: string; children: React.ReactNode; className?: string; testId?: string }) {
  const styles = {
    info: "border-glass-line bg-surface/60 text-fg",
    warning: "border-warning/40 bg-warning/10 text-fg",
    danger: "border-danger/30 bg-danger-soft text-danger",
    success: "border-success/35 bg-success/10 text-fg",
  }[tone];
  return (
    <div role={tone === "danger" ? "alert" : undefined} className={cn("rounded-[12px] border px-3.5 py-3 text-[13px] leading-relaxed", styles, className)} data-testid={testId}>
      {title ? <p className={cn("font-medium", tone === "danger" ? "text-danger" : "text-fg")}>{title}</p> : null}
      <div className={cn(title && "mt-1", tone === "danger" ? "" : "text-fg-muted")}>{children}</div>
    </div>
  );
}

export const nf = new Intl.NumberFormat("id-ID");


/** Textarea alasan (wajib setelah publikasi). */
export function ReasonField({ id, value, onChange, label = "Alasan *", error, hint }: { id: string; value: string; onChange: (v: string) => void; label?: string; error?: string | null; hint?: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] font-medium text-fg">
        {label}
      </label>
      <textarea
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        rows={2}
        maxLength={500}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-err` : undefined}
        className="min-h-[64px] w-full rounded-[var(--radius-control)] border border-line-input bg-surface px-3 py-2 text-[13.5px] text-fg placeholder:text-fg-muted focus-visible:border-accent focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus aria-[invalid=true]:border-danger"
      />
      {hint ? <p className="text-[12px] text-fg-muted">{hint}</p> : null}
      {error ? (
        <p id={`${id}-err`} className="text-[12.5px] text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function uuid(): string {
  return crypto.randomUUID();
}
