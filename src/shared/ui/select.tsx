import { ChevronDown } from "lucide-react";
import * as React from "react";
import { cn } from "./cn";

/**
 * Select native bergaya Executive (aksesibel, ramah ponsel, tanpa dependensi tambahan).
 */
export const Select = React.forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement> & { wrapperClassName?: string }>(
  function Select({ className, wrapperClassName, children, ...props }, ref) {
    return (
      <span className={cn("relative inline-flex w-full", wrapperClassName)}>
        <select
          ref={ref}
          className={cn(
            "h-10 w-full appearance-none rounded-[var(--radius-control)] border border-line-input bg-surface pl-3 pr-9 text-[13.5px] text-fg",
            "shadow-[inset_0_1px_2px_rgb(16_29_48/0.06)] transition-[border-color,box-shadow] duration-150 ease-[var(--ease-standard)]",
            "hover:border-fg-muted focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus focus-visible:border-focus focus-visible:shadow-[0_0_0_5px_var(--focus-glow)]",
            "aria-[invalid=true]:border-danger disabled:cursor-not-allowed disabled:bg-disabled disabled:text-disabled-fg",
            className,
          )}
          {...props}
        >
          {children}
        </select>
        <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-fg-muted" strokeWidth={1.75} />
      </span>
    );
  },
);
