"use client";

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

/**
 * Navigasi filter berbasis URL (router.replace dalam transisi).
 *
 * Parameter dasar navigasi berikutnya = TARGET navigasi terakhir yang belum selesai, bukan
 * `searchParams` render terakhir. Tanpa ini, dua perubahan filter beruntun sebelum transisi
 * pertama selesai (server lambat) membawa parameter basi — mis. `gol=PPPK` ikut terbawa saat
 * memilih `tingkat=ESELON_IV` sehingga daftar menampilkan 0 pegawai (M6.1 Final Recovery).
 * Nilai kosong/null menghapus parameter; `resetPage` menghapus `hal`.
 */
export function useQueryNavigate() {
  const router = useRouter();
  const pathname = usePathname();
  const current = useSearchParams().toString();
  const [pending, startTransition] = React.useTransition();
  const target = React.useRef<string | null>(null);

  React.useEffect(() => {
    if (target.current === current) target.current = null;
  }, [current]);
  React.useEffect(() => {
    // Semua transisi selesai (termasuk navigasi lain, mis. tombol Kembali) → URL aktual otoritatif.
    if (!pending) target.current = null;
  }, [pending]);

  const navigate = React.useCallback(
    (patch: Record<string, string | null | undefined>, resetPage = true) => {
      const p = new URLSearchParams(target.current ?? current);
      for (const [k, v] of Object.entries(patch)) {
        if (v === null || v === undefined || v === "") p.delete(k);
        else p.set(k, v);
      }
      if (resetPage) p.delete("hal");
      const s = p.toString();
      target.current = s === current ? null : s;
      startTransition(() => router.replace(s ? `${pathname}?${s}` : pathname, { scroll: false }));
    },
    [current, pathname, router],
  );

  return { navigate, pending };
}
