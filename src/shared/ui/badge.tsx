import { cva, type VariantProps } from "class-variance-authority";
import * as React from "react";
import { cn } from "./cn";

/** Indikator status ringkas — warna selalu disertai teks (tidak bergantung warna saja). */
export const badgeVariants = cva("inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11.5px] font-medium leading-5", {
  variants: {
    tone: {
      neutral: "border-line-input/50 bg-surface/70 text-fg-muted",
      gold: "border-accent/45 bg-accent-soft text-accent-soft-fg",
      success: "border-success/35 bg-success/10 text-[#166534] dark:text-success",
      warning: "border-warning/40 bg-warning/10 text-[#7A4A00] dark:text-warning",
      danger: "border-danger/35 bg-danger-soft text-danger",
      info: "border-fg-muted/30 bg-surface-muted text-fg",
    },
  },
  defaultVariants: { tone: "neutral" },
});

export function Badge({ className, tone, dot, children, ...props }: React.HTMLAttributes<HTMLSpanElement> & VariantProps<typeof badgeVariants> & { dot?: boolean }) {
  return (
    <span className={cn(badgeVariants({ tone }), className)} {...props}>
      {dot ? <span aria-hidden="true" className="size-1.5 rounded-full bg-current" /> : null}
      {children}
    </span>
  );
}
