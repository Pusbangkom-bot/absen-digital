"use client";

import { Clock } from "lucide-react";
import { useRouter } from "next/navigation";
import * as React from "react";
import { Button } from "@/shared/ui/button";
import { useAdminApi } from "./admin-context";

const POLL_MS = 60_000;
const WARN_BEFORE_MS = 2 * 60_000;

type SessionStatus = { idleExpiresAt: string; absoluteExpiresAt: string };

/**
 * Pemantau idle: memeriksa status sesi di latar belakang (header background → tidak
 * memperpanjang idle, DEC-072). Menampilkan peringatan 2 menit sebelum idle habis;
 * hanya tombol "Tetap masuk" (tindakan pengguna) yang memperpanjang sesi.
 */
export function IdleWatcher({ initialIdleExpiresAt }: { initialIdleExpiresAt: string }) {
  const api = useAdminApi();
  const router = useRouter();
  const [idleExpiresAt, setIdleExpiresAt] = React.useState(() => new Date(initialIdleExpiresAt).getTime());
  const [now, setNow] = React.useState(() => Date.now());
  const [extending, setExtending] = React.useState(false);

  const refresh = React.useCallback(async () => {
    const res = await api<SessionStatus>("/api/admin/session", { background: true });
    if (res.ok) setIdleExpiresAt(new Date(res.data.idleExpiresAt).getTime());
  }, [api]);

  React.useEffect(() => {
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    const poll = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(tick);
      window.clearInterval(poll);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  const remaining = idleExpiresAt - now;

  React.useEffect(() => {
    if (remaining <= 0) router.replace("/masuk?alasan=sesi-berakhir");
  }, [remaining, router]);

  if (remaining > WARN_BEFORE_MS || remaining <= 0) return null;

  const minutes = Math.max(1, Math.ceil(remaining / 60_000));
  async function stay() {
    setExtending(true);
    const res = await api<SessionStatus>("/api/admin/session", { method: "POST" });
    if (res.ok) setIdleExpiresAt(new Date(res.data.idleExpiresAt).getTime());
    setExtending(false);
  }

  return (
    <div className="mx-auto max-w-[1320px] px-4 pt-4 sm:px-6 lg:px-8">
      <div
        role="alert"
        className="glass-strong flex flex-col gap-3 rounded-[var(--radius-card)] border-l-[3px] border-l-warning px-4 py-3 text-sm text-fg sm:flex-row sm:items-center animate-in fade-in-0 slide-in-from-top-2"
      >
        <Clock className="size-4 shrink-0 text-warning" strokeWidth={1.75} aria-hidden="true" />
        <p className="flex-1">
          Sesi akan berakhir dalam <strong>{minutes} menit</strong> karena tidak ada aktivitas.
        </p>
        <Button size="sm" variant="secondary" onClick={stay} loading={extending}>
          Tetap masuk
        </Button>
      </div>
    </div>
  );
}
