"use client";

import { Eraser } from "lucide-react";
import * as React from "react";
import SignaturePad from "signature_pad";
import { cn } from "@/shared/ui/cn";

/** Batas dimensi ekspor sama dengan batas server (TD-M4-01). */
const MAX_W = 2048;
const MAX_H = 1024;
const CSS_HEIGHT = 180;

export type SignatureHandle = {
  isEmpty: () => boolean;
  clear: () => void;
  /** PNG transparan, goresan hitam. Hanya di memori — tidak pernah disimpan ke penyimpanan peramban. */
  toPng: () => string | null;
  focus: () => void;
};

/**
 * Kanvas tanda tangan (signature_pad 5.1.8, MIT). Latar putih pada kedua tema; ekspor PNG transparan.
 * Scroll dicegah hanya saat menggambar di kanvas (`touch-action: none` pada kanvas). Data titik (termasuk
 * waktu/tekanan bawaan pustaka) hanya dipakai lokal untuk menggambar ulang saat lebar berubah — tidak dikirim.
 */
export const SignatureField = React.forwardRef<SignatureHandle, { invalid?: boolean; describedBy?: string; onChange: (empty: boolean) => void; onResizeNotice?: (msg: string) => void }>(
  function SignatureField({ invalid, describedBy, onChange, onResizeNotice }, ref) {
    const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
    const padRef = React.useRef<SignaturePad | null>(null);
    const widthRef = React.useRef(0);
    const onChangeRef = React.useRef(onChange);
    const onNoticeRef = React.useRef(onResizeNotice);
    React.useEffect(() => {
      onChangeRef.current = onChange;
      onNoticeRef.current = onResizeNotice;
    });

    React.useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const pad = new SignaturePad(canvas, { penColor: "#000000", backgroundColor: "rgba(0,0,0,0)", minWidth: 0.9, maxWidth: 2.6, throttle: 8 });
      padRef.current = pad;
      const fit = () => {
        const cssW = Math.max(1, Math.round(canvas.getBoundingClientRect().width));
        if (cssW === widthRef.current) return;
        const ratio = Math.max(1, Math.min(window.devicePixelRatio || 1, 3, MAX_W / cssW, MAX_H / CSS_HEIGHT));
        const data = pad.toData();
        const had = !pad.isEmpty();
        canvas.width = Math.floor(cssW * ratio);
        canvas.height = Math.floor(CSS_HEIGHT * ratio);
        canvas.getContext("2d")?.scale(ratio, ratio);
        pad.clear();
        if (had) {
          pad.fromData(data);
          if (widthRef.current && cssW < widthRef.current) onNoticeRef.current?.("Ukuran kanvas berubah. Periksa kembali tanda tangan Anda; hapus dan ulangi bila ada goresan yang terpotong.");
        }
        widthRef.current = cssW;
      };
      fit();
      const ro = new ResizeObserver(() => fit());
      ro.observe(canvas);
      const end = () => {
        window.getSelection()?.removeAllRanges();
        onChangeRef.current(pad.isEmpty());
      };
      // Mencegah seleksi teks halaman saat menggambar dengan mouse (fokus keyboard tetap via Tab).
      const noSelect = (e: PointerEvent) => {
        if (e.pointerType === "mouse") e.preventDefault();
      };
      canvas.addEventListener("pointerdown", noSelect);
      pad.addEventListener("endStroke", end);
      return () => {
        ro.disconnect();
        canvas.removeEventListener("pointerdown", noSelect);
        pad.removeEventListener("endStroke", end);
        pad.off();
        padRef.current = null;
      };
    }, []);

    React.useImperativeHandle(ref, () => ({
      isEmpty: () => padRef.current?.isEmpty() ?? true,
      clear: () => {
        padRef.current?.clear();
        onChangeRef.current(true);
      },
      toPng: () => (padRef.current && !padRef.current.isEmpty() ? padRef.current.toDataURL("image/png") : null),
      focus: () => canvasRef.current?.focus(),
    }));

    return (
      <div className="flex select-none flex-col gap-2">
        <div
          className={cn(
            "relative overflow-hidden rounded-[12px] border bg-white shadow-[inset_0_1px_3px_rgb(16_29_48/0.12)]",
            invalid ? "border-danger" : "border-line-input",
          )}
        >
          <canvas
            ref={canvasRef}
            tabIndex={0}
            role="img"
            aria-label="Area tanda tangan. Gambar tanda tangan Anda dengan jari, stylus, atau mouse."
            aria-describedby={describedBy}
            data-testid="signature-canvas"
            className="block w-full cursor-crosshair touch-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-focus"
            style={{ height: CSS_HEIGHT }}
          />
          <span aria-hidden="true" className="pointer-events-none absolute bottom-9 left-5 right-5 border-b border-dashed border-[#9AA4B2]" />
          <span aria-hidden="true" className="pointer-events-none absolute bottom-3 left-5 select-none text-[11.5px] text-[#4F5B6B]">
            Tanda tangani di sini
          </span>
        </div>
      </div>
    );
  },
);

export function ClearSignatureButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="inline-flex h-9 items-center gap-1.5 rounded-[var(--radius-control)] px-3 text-[13px] font-medium text-fg-muted hover:bg-surface-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:opacity-50"
      data-testid="signature-clear"
    >
      <Eraser className="size-4" aria-hidden="true" /> Hapus
    </button>
  );
}
