"use client";

import { CheckCircle2, Clock } from "lucide-react";
import * as React from "react";

/**
 * Pemberitahuan setelah keluar / sesi berakhir. Ditampilkan SEKALI: parameter `alasan`
 * segera dihapus dari URL (history.replaceState, tanpa navigasi ulang), sehingga muat ulang
 * atau membuka /masuk biasa tidak menampilkan pesan logout lagi (arahan PO M1.1 §10).
 */
export function LoginNotice({ message, tone }: { message: string; tone: "info" | "warning" }) {
  React.useEffect(() => {
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has("alasan")) {
        url.searchParams.delete("alasan");
        window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
      }
    } catch {
      /* abaikan: pemberitahuan tetap tampil */
    }
  }, []);

  const Icon = tone === "warning" ? Clock : CheckCircle2;
  return (
    <p
      role="status"
      className="mt-6 flex items-start gap-2.5 rounded-[var(--radius-control)] border border-accent/35 bg-accent-soft/70 px-3.5 py-3 text-[13px] text-accent-soft-fg animate-in fade-in-0 slide-in-from-top-1"
    >
      <Icon className="mt-px size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
      <span>{message}</span>
    </p>
  );
}
