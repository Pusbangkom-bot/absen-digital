"use client";

import { Check, ChevronsUpDown, Search, X } from "lucide-react";
import { Popover } from "radix-ui";
import * as React from "react";
import { cn } from "@/shared/ui/cn";
import { useAdminApi } from "../admin-context";

export type UnitOption = { id: string; name: string; isActive?: boolean };

/**
 * Dropdown searchable Referensi Unit Kerja (pola ARIA combobox). Admin memilih unit lewat
 * pencarian tanpa mengetik ulang nama lengkap; hasil diambil dari server (maks 30, hanya unit aktif).
 */
export function UnitCombobox({
  id,
  value,
  onChange,
  invalid,
  describedBy,
  placeholder = "Cari dan pilih unit kerja…",
  allowClear,
  compact,
  label,
}: {
  id: string;
  value: UnitOption | null;
  onChange: (v: UnitOption | null) => void;
  invalid?: boolean;
  describedBy?: string;
  placeholder?: string;
  allowClear?: boolean;
  compact?: boolean;
  label?: string;
}) {
  const api = useAdminApi();
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [options, setOptions] = React.useState<UnitOption[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [active, setActive] = React.useState(0);
  const listId = `${id}-list`;
  const inputRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const t = window.setTimeout(async () => {
      setLoading(true);
      const params = new URLSearchParams({ mode: "options" });
      if (query.trim()) params.set("q", query.trim());
      const res = await api<{ options: UnitOption[] }>(`/api/admin/master/work-units?${params.toString()}`);
      if (cancelled) return;
      setLoading(false);
      if (res.ok) {
        setOptions(res.data.options);
        setActive(0);
      }
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [open, query, api]);

  function choose(o: UnitOption) {
    onChange(o);
    setOpen(false);
    setQuery("");
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open) setOpen(true);
      setActive((a) => Math.min(a + 1, Math.max(options.length - 1, 0)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter") {
      if (open && options[active]) {
        e.preventDefault();
        choose(options[active]!);
      }
    } else if (e.key === "Escape") {
      if (open) {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    }
  }

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Anchor asChild>
        <div
          className={cn(
            "relative flex w-full items-center rounded-[var(--radius-control)] border bg-surface shadow-[inset_0_1px_2px_rgb(16_29_48/0.06)]",
            "transition-[border-color,box-shadow] duration-150 focus-within:border-focus focus-within:shadow-[0_0_0_5px_var(--focus-glow)]",
            invalid ? "border-danger" : "border-line-input hover:border-fg-muted",
            compact ? "h-10" : "h-11",
          )}
        >
          <Search aria-hidden="true" className="ml-3 size-4 shrink-0 text-fg-muted" strokeWidth={1.75} />
          <input
            ref={inputRef}
            id={id}
            role="combobox"
            aria-expanded={open}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-invalid={invalid || undefined}
            aria-describedby={describedBy}
            aria-label={label}
            aria-activedescendant={open && options[active] ? `${listId}-${active}` : undefined}
            autoComplete="off"
            value={open ? query : (value?.name ?? "")}
            placeholder={value ? value.name : placeholder}
            onChange={(e) => {
              setQuery(e.target.value);
              if (!open) setOpen(true);
            }}
            onFocus={() => setOpen(true)}
            onClick={() => setOpen(true)}
            onKeyDown={onKeyDown}
            className="h-full min-w-0 flex-1 truncate bg-transparent px-2.5 text-[13.5px] text-fg placeholder:text-fg-muted/80 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-focus"
          />
          {allowClear && value ? (
            <button
              type="button"
              aria-label="Hapus pilihan unit kerja"
              onClick={() => {
                onChange(null);
                inputRef.current?.focus();
              }}
              className="mr-1 inline-flex size-7 items-center justify-center rounded-[8px] text-fg-muted hover:bg-surface-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-focus"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          ) : (
            <ChevronsUpDown aria-hidden="true" className="mr-3 size-4 shrink-0 text-fg-muted" strokeWidth={1.75} />
          )}
        </div>
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={6}
          onOpenAutoFocus={(e) => e.preventDefault()}
          onInteractOutside={(e) => {
            if (inputRef.current?.parentElement?.contains(e.target as Node)) e.preventDefault();
          }}
          className="glass-strong z-[60] w-[var(--radix-popover-trigger-width)] min-w-[260px] overflow-hidden rounded-[12px] p-1 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
        >
          <ul id={listId} role="listbox" aria-label="Pilihan unit kerja" className="max-h-72 overflow-y-auto">
            {loading && options.length === 0 ? (
              <li className="px-3 py-2.5 text-[13px] text-fg-muted">Memuat…</li>
            ) : options.length === 0 ? (
              <li className="px-3 py-2.5 text-[13px] text-fg-muted">Tidak ada unit kerja yang cocok. Unit baru ditambahkan di Pengaturan › Referensi Unit Kerja.</li>
            ) : (
              options.map((o, i) => {
                const selected = value?.id === o.id;
                return (
                  <li
                    key={o.id}
                    id={`${listId}-${i}`}
                    role="option"
                    aria-selected={selected}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => choose(o)}
                    onMouseEnter={() => setActive(i)}
                    className={cn(
                      "flex cursor-pointer items-start gap-2 rounded-[8px] px-3 py-2 text-[13px] text-fg",
                      i === active ? "bg-accent-soft text-accent-soft-fg" : "",
                    )}
                  >
                    <Check aria-hidden="true" className={cn("mt-0.5 size-3.5 shrink-0", selected ? "opacity-100" : "opacity-0")} />
                    <span className="min-w-0">{o.name}</span>
                    {o.isActive === false ? <span className="ml-auto text-[11px] text-fg-muted">nonaktif</span> : null}
                  </li>
                );
              })
            )}
          </ul>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
