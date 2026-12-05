import { cva, type VariantProps } from "class-variance-authority";
import { Loader2 } from "lucide-react";
import * as React from "react";
import { cn } from "./cn";

/** Button — varian & state sesuai docs/03 §7 (diperhalus M1.1: kedalaman, sorotan, mikro-interaksi). */
export const buttonVariants = cva(
  [
    "relative inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-[var(--radius-control)] font-medium",
    "transition-[background-color,box-shadow,color,transform,filter,border-color] duration-150 ease-[var(--ease-standard)] select-none",
    "active:translate-y-px",
    "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus",
    "disabled:pointer-events-none disabled:bg-none disabled:bg-disabled disabled:text-disabled-fg disabled:border-transparent disabled:shadow-none",
    "[&_svg]:size-4 [&_svg]:shrink-0",
  ],
  {
    variants: {
      variant: {
        primary: [
          "bg-primary text-primary-fg shadow-[inset_0_1px_0_rgb(255_255_255/0.14),0_1px_2px_rgb(16_29_48/0.25),0_8px_20px_-12px_rgb(16_29_48/0.6)]",
          "hover:brightness-[1.12]",
          "dark:bg-[linear-gradient(180deg,#E2C58C,#C5A66D)] dark:hover:brightness-105 dark:hover:shadow-[0_0_0_1px_rgb(226_197_140/0.45),0_10px_28px_-10px_var(--glow-gold)]",
        ],
        secondary:
          "border border-line-input bg-surface text-fg shadow-[inset_0_1px_0_var(--glass-highlight)] hover:border-accent hover:bg-surface-muted",
        accent:
          "bg-[linear-gradient(180deg,#E2C58C,#C5A66D)] text-[#101D30] shadow-[inset_0_1px_0_rgb(255_255_255/0.35)] hover:shadow-[0_8px_24px_-10px_var(--glow-gold)]",
        ghost: "text-fg hover:bg-surface-muted",
        destructive: "bg-danger text-white hover:brightness-110 dark:text-[#101D30]",
      },
      size: {
        sm: "h-8 px-3 text-[13px]",
        md: "h-10 px-4 text-sm",
        lg: "h-11 px-5 text-[15px]",
        icon: "size-9",
      },
    },
    defaultVariants: { variant: "primary", size: "md" },
  },
);

export type ButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> &
  VariantProps<typeof buttonVariants> & { loading?: boolean; loadingLabel?: string };

export function Button({ className, variant, size, loading = false, loadingLabel, disabled, children, ...props }: ButtonProps) {
  return (
    <button
      className={cn(buttonVariants({ variant, size }), className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {loading ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}
      {loading && loadingLabel ? loadingLabel : children}
    </button>
  );
}
