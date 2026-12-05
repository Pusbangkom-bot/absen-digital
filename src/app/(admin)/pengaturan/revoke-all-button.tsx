"use client";

import { AlertDialog } from "radix-ui";
import { LogOut, TriangleAlert } from "lucide-react";
import { useRouter } from "next/navigation";
import * as React from "react";
import { Button, buttonVariants } from "@/shared/ui/button";
import { useAdminApi } from "../_components/admin-context";

export function RevokeAllButton() {
  const api = useAdminApi();
  const router = useRouter();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  async function confirm() {
    setBusy(true);
    setError(null);
    const res = await api<{ ok: true; revoked: number }>("/api/admin/sessions/revoke-all", { method: "POST" });
    if (res.ok) {
      router.replace("/masuk?alasan=semua-perangkat");
      router.refresh();
      return;
    }
    setBusy(false);
    setError(res.message);
  }

  return (
    <div className="flex flex-col items-start gap-2 sm:items-end">
      <AlertDialog.Root>
        <AlertDialog.Trigger asChild>
          <Button variant="destructive" size="sm">
            <LogOut aria-hidden="true" />
            Keluarkan semua
          </Button>
        </AlertDialog.Trigger>
        <AlertDialog.Portal>
          <AlertDialog.Overlay className="fixed inset-0 z-40 bg-[#080F1C]/50 backdrop-blur-[3px] data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0" />
          <AlertDialog.Content className="glass-strong fixed left-1/2 top-1/2 z-50 w-[calc(100vw-32px)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-[var(--radius-panel)] p-6 focus-visible:outline-2 focus-visible:outline-focus data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 sm:p-7">
            <div aria-hidden="true" className="absolute inset-x-0 top-0 h-px bg-[linear-gradient(90deg,transparent,var(--danger),transparent)] opacity-60" />
            <span
              aria-hidden="true"
              className="mb-4 flex size-10 items-center justify-center rounded-[12px] border border-danger/35 bg-danger-soft text-danger"
            >
              <TriangleAlert className="size-5" strokeWidth={1.75} />
            </span>
            <AlertDialog.Title className="text-[17px] font-semibold tracking-[-0.01em] text-fg">Keluarkan semua perangkat?</AlertDialog.Title>
            <AlertDialog.Description className="mt-2 text-[13px] leading-relaxed text-fg-muted">
              Semua sesi login akun administrator akan diakhiri, termasuk perangkat ini. Setiap pengguna perlu masuk
              kembali.
            </AlertDialog.Description>
            <div className="mt-7 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <AlertDialog.Cancel className={buttonVariants({ variant: "secondary", size: "sm" })}>Batal</AlertDialog.Cancel>
              <Button variant="destructive" size="sm" onClick={confirm} loading={busy} loadingLabel="Memproses…">
                Ya, keluarkan semua
              </Button>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
      {error ? (
        <p role="alert" className="text-[13px] text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
