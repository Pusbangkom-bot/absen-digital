"use client";

import { useRouter } from "next/navigation";
import * as React from "react";

type AdminContextValue = { csrfToken: string };
const AdminContext = React.createContext<AdminContextValue | null>(null);

export function AdminProvider({ csrfToken, children }: { csrfToken: string; children: React.ReactNode }) {
  const value = React.useMemo(() => ({ csrfToken }), [csrfToken]);
  return <AdminContext.Provider value={value}>{children}</AdminContext.Provider>;
}

export function useAdmin(): AdminContextValue {
  const ctx = React.useContext(AdminContext);
  if (!ctx) throw new Error("useAdmin harus dipakai di dalam AdminProvider");
  return ctx;
}

export type ApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; message: string; code?: string; fields?: Record<string, string> };

/** Pemanggil API admin: menyertakan token CSRF dan menangani sesi berakhir secara seragam. */
export function useAdminApi() {
  const { csrfToken } = useAdmin();
  const router = useRouter();
  return React.useCallback(
    async <T,>(path: string, init: { method?: "GET" | "POST"; body?: unknown; background?: boolean } = {}): Promise<ApiResult<T>> => {
      let res: Response;
      try {
        res = await fetch(path, {
          method: init.method ?? "GET",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": csrfToken,
            ...(init.background ? { "X-Absen-Background": "1" } : {}),
          },
          ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        });
      } catch {
        return { ok: false, status: 0, message: "Tidak dapat terhubung ke server. Periksa koneksi lalu coba lagi." };
      }
      if (res.status === 401) {
        router.replace("/masuk?alasan=sesi-berakhir");
        return { ok: false, status: 401, message: "Sesi Anda telah berakhir." };
      }
      const json = (await res.json().catch(() => null)) as unknown;
      if (!res.ok) {
        const err = json && typeof json === "object" && "error" in json ? (json as { error: { message?: string; code?: string; fields?: Record<string, string> } }).error : null;
        return {
          ok: false,
          status: res.status,
          message: String(err?.message ?? "Permintaan gagal."),
          ...(err?.code ? { code: err.code } : {}),
          ...(err?.fields ? { fields: err.fields } : {}),
        };
      }
      return { ok: true, data: json as T };
    },
    [csrfToken, router],
  );
}
