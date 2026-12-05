import { cn } from "./cn";

/**
 * Monogram "AD" — wordmark UI sementara (assets/design/README: tanpa lambang baru sampai PO
 * mengonfirmasi logo). Bingkai emas tipis di atas navy; bukan lambang institusi.
 */
export function BrandMark({ size = "md", className }: { size?: "sm" | "md" | "lg"; className?: string }) {
  const dim =
    size === "lg"
      ? "size-11 rounded-[13px] text-[14px]"
      : size === "sm"
        ? "size-8 rounded-[9px] text-[11.5px]"
        : "size-9 rounded-[11px] text-[12.5px]";
  return (
    <span
      aria-hidden="true"
      className={cn(
        "relative flex shrink-0 items-center justify-center bg-[linear-gradient(145deg,#1C2D46,#101D30)] font-semibold tracking-[0.06em] text-[#E2C58C]",
        "shadow-[inset_0_1px_0_rgb(226_197_140/0.25),0_0_0_1px_rgb(197_166_109/0.45),0_6px_18px_-8px_rgb(197_166_109/0.55)]",
        dim,
        className,
      )}
    >
      AD
    </span>
  );
}

/** Latar aplikasi: mesh gradient + grid digital memudar. Statis (tanpa animasi). */
export function AppBackdrop() {
  return <div aria-hidden="true" className="app-backdrop" />;
}
