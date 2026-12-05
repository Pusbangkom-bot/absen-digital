"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { backoffDelay } from "@/modules/monitoring/client";

export type PollState<T> = {
  data: T | null;
  /** Waktu (ISO, server `asOf`) pembaruan TERAKHIR yang berhasil. */
  lastSuccess: string | null;
  error: string | null;
  refreshing: boolean;
  /** Interval aktif (ms); 0 = tidak diperbarui otomatis. */
  intervalMs: number;
  paused: boolean;
  refresh: () => void;
};

/**
 * Smart Polling (OD-14 → keputusan PO M5):
 * - timer BERURUTAN (jadwal berikutnya dibuat setelah permintaan selesai) — maksimal satu permintaan per kunci;
 * - interval dari server (`pollMs`: 15 s ada sesi terbuka, 30 s tidak, 0 = final/tanpa polling);
 * - berhenti saat tab tersembunyi/unmount; refresh segera saat tab kembali terlihat;
 * - perubahan kunci (filter/sesi) → permintaan lama di-abort & respons basi diabaikan;
 * - gagal → data terakhir dipertahankan, backoff 30 → 60 → 120 s (+ jitter); 401 → berhenti & ke halaman masuk;
 * - permintaan otomatis memakai header background → TIDAK memperpanjang idle admin (DEC-072).
 */
export function useSmartPolling<T extends { asOf: string; pollMs: number }>(url: string | null, initial: T | null = null): PollState<T> {
  const router = useRouter();
  const [data, setData] = React.useState<T | null>(initial);
  const [lastSuccess, setLastSuccess] = React.useState<string | null>(initial?.asOf ?? null);
  const [error, setError] = React.useState<string | null>(null);
  const [refreshing, setRefreshing] = React.useState(false);
  const [intervalMs, setIntervalMs] = React.useState(initial?.pollMs ?? 30_000);
  const [paused, setPaused] = React.useState(false);
  const timer = React.useRef<number | null>(null);
  const ctrl = React.useRef<AbortController | null>(null);
  const seq = React.useRef(0);
  const failures = React.useRef(0);
  const stopped = React.useRef(false);
  const lastOk = React.useRef(0);
  const run = React.useRef<(manual: boolean) => Promise<void>>(async () => undefined);
  const skipFirst = React.useRef(initial !== null);
  const firstPoll = React.useRef(initial?.pollMs ?? 30_000);

  React.useEffect(() => {
    if (!url) return;
    stopped.current = false;
    const seqRef = seq;
    const clear = () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = null;
    };
    const schedule = (ms: number) => {
      clear();
      if (stopped.current || ms <= 0 || document.visibilityState === "hidden") return;
      timer.current = window.setTimeout(() => void run.current(false), ms);
    };
    run.current = async (manual: boolean) => {
      clear();
      ctrl.current?.abort();
      const c = new AbortController();
      ctrl.current = c;
      const my = ++seq.current;
      await Promise.resolve();
      if (my !== seq.current) return;
      setRefreshing(true);
      try {
        const res = await fetch(url, { credentials: "same-origin", cache: "no-store", signal: c.signal, headers: manual ? {} : { "X-Absen-Background": "1" } });
        if (my !== seq.current) return;
        if (res.status === 401) {
          stopped.current = true;
          setPaused(true);
          router.replace("/masuk?alasan=sesi-berakhir");
          return;
        }
        const json = (await res.json().catch(() => null)) as (T & { error?: { message?: string } }) | null;
        if (my !== seq.current) return;
        if (!res.ok || !json) {
          if (res.status === 403 || res.status === 404) {
            stopped.current = true;
            setPaused(true);
          }
          throw new Error(json?.error?.message ?? "Pembaruan gagal.");
        }
        failures.current = 0;
        lastOk.current = Date.now();
        setData(json);
        setLastSuccess(json.asOf);
        setError(null);
        setIntervalMs(json.pollMs);
        schedule(json.pollMs);
      } catch (e) {
        if (c.signal.aborted || my !== seq.current) return;
        failures.current += 1;
        setError(e instanceof Error && e.message !== "Failed to fetch" ? e.message : "Tidak dapat terhubung ke server.");
        if (!stopped.current) schedule(backoffDelay(failures.current));
      } finally {
        if (my === seq.current) setRefreshing(false);
      }
    };
    const onVisible = () => {
      if (document.visibilityState === "hidden") {
        clear();
        ctrl.current?.abort();
        seq.current++;
        setPaused(true);
        return;
      }
      setPaused(false);
      if (!stopped.current && Date.now() - lastOk.current > 2_000) void run.current(false);
    };
    document.addEventListener("visibilitychange", onVisible);
    if (skipFirst.current) {
      skipFirst.current = false;
      lastOk.current = Date.now();
      schedule(firstPoll.current);
    } else void run.current(false);
    return () => {
      stopped.current = true;
      document.removeEventListener("visibilitychange", onVisible);
      clear();
      ctrl.current?.abort();
      seqRef.current++;
    };
  }, [url, router]);

  const refresh = React.useCallback(() => {
    stopped.current = false;
    setPaused(false);
    failures.current = 0;
    void run.current(true);
  }, []);

  return { data, lastSuccess, error, refreshing, intervalMs, paused, refresh };
}
