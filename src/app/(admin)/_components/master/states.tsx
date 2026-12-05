"use client";

import { RotateCcw, ServerCrash } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { EmptyState } from "@/shared/ui/empty-state";

function Bar({ className }: { className: string }) {
  return <span aria-hidden="true" className={`block rounded-full bg-[linear-gradient(90deg,var(--surface-muted),color-mix(in_srgb,var(--surface-muted)_55%,transparent))] ${className}`} />;
}

/** Skeleton proporsional & statis (tanpa animasi kontinu — DEC-087, hormati reduced motion). */
export function DirectorySkeleton() {
  return (
    <div className="flex flex-col gap-6" role="status" aria-live="polite">
      <span className="sr-only">Memuat data…</span>
      <div className="glass rounded-[var(--radius-panel)] px-6 py-7 sm:px-8">
        <Bar className="h-3 w-24" />
        <Bar className="mt-3 h-7 w-64" />
        <Bar className="mt-3 h-3.5 w-full max-w-xl" />
        <div className="mt-6 grid grid-cols-2 gap-3 md:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="rounded-[14px] border border-glass-line bg-surface/50 px-4 py-3.5">
              <Bar className="h-3 w-20" />
              <Bar className="mt-2.5 h-6 w-14" />
            </div>
          ))}
        </div>
      </div>
      <div className="glass rounded-[var(--radius-card)] p-5">
        <Bar className="h-11 w-full" />
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <Bar className="h-10 w-full" />
          <Bar className="h-10 w-full" />
          <Bar className="h-10 w-full" />
        </div>
      </div>
      <div className="glass overflow-hidden rounded-[var(--radius-card)]">
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className="flex items-center gap-4 border-b border-glass-line px-5 py-4 last:border-0">
            <Bar className="h-3 w-6" />
            <Bar className="h-3.5 w-48" />
            <Bar className="hidden h-3.5 w-36 md:block" />
            <Bar className="hidden h-3.5 w-56 lg:block" />
            <Bar className="ml-auto h-5 w-16" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function MasterErrorState({ title, onRetry }: { title: string; onRetry: () => void }) {
  return (
    <div className="glass rounded-[var(--radius-card)]" role="alert">
      <EmptyState
        icon={ServerCrash}
        title={title}
        description="Terjadi kesalahan saat mengambil data dari server. Data tidak berubah. Coba muat ulang; bila berlanjut, periksa koneksi database."
        action={
          <Button size="sm" variant="secondary" onClick={onRetry}>
            <RotateCcw aria-hidden="true" /> Coba lagi
          </Button>
        }
      />
    </div>
  );
}
