import * as React from "react";
import { cn } from "./cn";

export function Label({ className, ...props }: React.LabelHTMLAttributes<HTMLLabelElement>) {
  return <label className={cn("text-[13px] font-medium text-fg", className)} {...props} />;
}

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  function Input({ className, ...props }, ref) {
    return (
      <input
        ref={ref}
        className={cn(
          "h-11 w-full rounded-[var(--radius-control)] border border-line-input bg-surface px-3.5 text-sm text-fg",
          "shadow-[inset_0_1px_2px_rgb(16_29_48/0.06)]",
          "placeholder:text-fg-muted/80",
          "transition-[border-color,box-shadow] duration-150 ease-[var(--ease-standard)]",
          "hover:border-fg-muted",
          "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus focus-visible:border-focus focus-visible:shadow-[0_0_0_5px_var(--focus-glow)]",
          "aria-[invalid=true]:border-danger",
          "disabled:cursor-not-allowed disabled:bg-disabled disabled:text-disabled-fg",
          className,
        )}
        {...props}
      />
    );
  },
);

export function FieldError({ id, children }: { id: string; children?: React.ReactNode }) {
  if (!children) return null;
  return (
    <p id={id} className="text-[13px] text-danger">
      {children}
    </p>
  );
}
