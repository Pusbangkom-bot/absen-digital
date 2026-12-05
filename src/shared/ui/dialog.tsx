"use client";

import { TriangleAlert, X } from "lucide-react";
import { AlertDialog, Dialog } from "radix-ui";
import * as React from "react";
import { Button, buttonVariants } from "./button";
import { cn } from "./cn";

const OVERLAY =
  "fixed inset-0 z-40 bg-[#080F1C]/50 backdrop-blur-[3px] data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0";
const CONTENT =
  "glass-strong fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100dvh-32px)] w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[var(--radius-panel)] focus-visible:outline-2 focus-visible:outline-focus data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95";

/**
 * Kembalikan fokus ke elemen pemicu (M6). Dialog aplikasi umumnya dibuka lewat state tanpa `Dialog.Trigger`,
 * sehingga handler bawaan Radix memfokuskan `triggerRef` kosong dan fokus jatuh ke <body>. Elemen yang aktif
 * dicatat saat `onOpenAutoFocus` (sebelum fokus dipindah ke dialog) lalu difokuskan kembali saat ditutup.
 */
function useReturnFocus(initialFocus?: string) {
  const origin = React.useRef<HTMLElement | null>(null);
  const onOpenAutoFocus = React.useCallback(
    (e: Event) => {
      const el = document.activeElement;
      origin.current = el instanceof HTMLElement && el !== document.body ? el : null;
      // M8: dialog destruktif memfokuskan tombol aman (mis. Batal) lebih dulu.
      if (initialFocus) {
        const target = document.querySelector<HTMLElement>(initialFocus);
        if (target) {
          e.preventDefault();
          target.focus({ preventScroll: true });
        }
      }
    },
    [initialFocus],
  );
  const onCloseAutoFocus = React.useCallback((e: Event) => {
    const el = origin.current;
    origin.current = null;
    if (el && el.isConnected) {
      e.preventDefault();
      el.focus({ preventScroll: true });
    }
  }, []);
  return { onOpenAutoFocus, onCloseAutoFocus };
}

/** Dialog formulir premium (kaca kuat, garis emas, fokus terkunci oleh Radix). */
export function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  size = "md",
  testId,
  initialFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  size?: "md" | "lg";
  testId?: string;
  /** Selektor elemen yang difokuskan saat dialog terbuka (bawaan: elemen fokus pertama). */
  initialFocus?: string;
}) {
  const focus = useReturnFocus(initialFocus);
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className={OVERLAY} />
        <Dialog.Content className={cn(CONTENT, size === "lg" ? "max-w-2xl" : "max-w-lg")} data-testid={testId} {...focus}>
          <div aria-hidden="true" className="hairline-gold absolute inset-x-0 top-0 h-px opacity-70" />
          <div className="flex items-start justify-between gap-4 px-6 pb-2 pt-6 sm:px-7">
            <div className="flex min-w-0 flex-col gap-1">
              <Dialog.Title className="text-[17px] font-semibold tracking-[-0.01em] text-fg">{title}</Dialog.Title>
              {description ? (
                <Dialog.Description className="text-[13px] leading-relaxed text-fg-muted">{description}</Dialog.Description>
              ) : (
                <Dialog.Description className="sr-only">{title}</Dialog.Description>
              )}
            </div>
            <Dialog.Close aria-label="Tutup" className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "-mr-2 -mt-1 shrink-0")}>
              <X aria-hidden="true" />
            </Dialog.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4 sm:px-7">{children}</div>
          {footer ? <div className="flex flex-col-reverse gap-2 border-t border-glass-line px-6 py-4 sm:flex-row sm:justify-end sm:px-7">{footer}</div> : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Konfirmasi tindakan berisiko; fokus awal pada "Batal" (aksi aman). */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  onConfirm,
  busy,
  tone = "danger",
  error,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: React.ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  busy?: boolean;
  tone?: "danger" | "primary";
  error?: string | null;
  children?: React.ReactNode;
}) {
  const focus = useReturnFocus();
  return (
    <AlertDialog.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className={OVERLAY} />
        <AlertDialog.Content className={cn(CONTENT, "max-w-md p-6 sm:p-7")} onCloseAutoFocus={focus.onCloseAutoFocus} onOpenAutoFocus={focus.onOpenAutoFocus}>
          <div aria-hidden="true" className={cn("absolute inset-x-0 top-0 h-px opacity-60", tone === "danger" ? "bg-[linear-gradient(90deg,transparent,var(--danger),transparent)]" : "hairline-gold")} />
          {tone === "danger" ? (
            <span aria-hidden="true" className="mb-4 flex size-10 items-center justify-center rounded-[12px] border border-danger/35 bg-danger-soft text-danger">
              <TriangleAlert className="size-5" strokeWidth={1.75} />
            </span>
          ) : null}
          <AlertDialog.Title className="text-[17px] font-semibold tracking-[-0.01em] text-fg">{title}</AlertDialog.Title>
          <AlertDialog.Description asChild>
            <div className="mt-2 text-[13px] leading-relaxed text-fg-muted">{description}</div>
          </AlertDialog.Description>
          {children}
          {error ? (
            <p role="alert" className="mt-4 rounded-[10px] border border-danger/30 bg-danger-soft px-3 py-2 text-[13px] text-danger">
              {error}
            </p>
          ) : null}
          <div className="mt-7 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <AlertDialog.Cancel className={buttonVariants({ variant: "secondary", size: "sm" })}>Batal</AlertDialog.Cancel>
            <Button variant={tone === "danger" ? "destructive" : "primary"} size="sm" onClick={onConfirm} loading={busy} loadingLabel="Memproses…">
              {confirmLabel}
            </Button>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
