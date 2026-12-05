import type { LucideIcon } from "lucide-react";
import * as React from "react";
import { cn } from "./cn";

/** Empty state: judul, kalimat penjelas, satu aksi opsional (docs/03 §7). Tanpa angka contoh. */
export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  className,
}: {
  icon: LucideIcon;
  title: string;
  description: string;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("relative flex flex-col items-center overflow-hidden px-6 py-14 text-center", className)}>
      {/* Dekorasi statis: grid digital memudar + cincin konsentris. */}
      <div
        aria-hidden="true"
        className="grid-pattern pointer-events-none absolute inset-0 [mask-image:radial-gradient(ellipse_55%_70%_at_50%_34%,#000,transparent_75%)]"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute left-1/2 top-[22px] size-[124px] -translate-x-1/2 rounded-full border border-glass-line"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute left-1/2 top-[2px] size-[164px] -translate-x-1/2 rounded-full border border-dashed border-glass-line"
      />
      <div className="relative mb-5 flex size-14 items-center justify-center rounded-[18px] border border-accent/45 bg-surface text-accent-fg shadow-[0_0_0_6px_var(--focus-glow),0_14px_30px_-14px_var(--glow-gold)]">
        <Icon className="size-6" strokeWidth={1.6} aria-hidden="true" />
      </div>
      <h3 className="relative text-base font-semibold tracking-[-0.01em] text-fg">{title}</h3>
      <p className="relative mt-2 max-w-md text-[13px] leading-relaxed text-fg-muted">{description}</p>
      {action ? <div className="relative mt-5">{action}</div> : null}
    </div>
  );
}
