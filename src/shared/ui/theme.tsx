"use client";

import { Monitor, Moon, Sun } from "lucide-react";
import * as React from "react";
import { cn } from "./cn";
import { SIDEBAR_STORAGE_KEY, THEME_STORAGE_KEY as STORAGE_KEY } from "./theme-script";

export type ThemePreference = "light" | "dark" | "system";

function readPreference(): ThemePreference {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

function systemDark(): boolean {
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function apply(pref: ThemePreference, animate: boolean) {
  const root = document.documentElement;
  const dark = pref === "dark" || (pref === "system" && systemDark());
  if (animate) {
    root.classList.add("theme-transition");
    window.setTimeout(() => root.classList.remove("theme-transition"), 220);
  }
  root.classList.toggle("dark", dark);
}

const listeners = new Set<() => void>();
function subscribe(cb: () => void) {
  listeners.add(cb);
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  const onSystem = () => {
    if (readPreference() === "system") apply("system", false);
    cb();
  };
  mq.addEventListener("change", onSystem);
  return () => {
    listeners.delete(cb);
    mq.removeEventListener("change", onSystem);
  };
}

export function useTheme() {
  const preference = React.useSyncExternalStore<ThemePreference>(subscribe, readPreference, () => "system");
  const setPreference = React.useCallback((pref: ThemePreference) => {
    try {
      if (pref === "system") localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, pref);
    } catch {
      /* penyimpanan tidak tersedia: tetap terapkan untuk sesi ini */
    }
    apply(pref, true);
    listeners.forEach((l) => l());
  }, []);
  const isDark = React.useSyncExternalStore(
    subscribe,
    () => document.documentElement.classList.contains("dark"),
    () => false,
  );
  return { preference, setPreference, isDark };
}

/**
 * Penjaga tema & status sidebar pada elemen <html> (pertahanan berlapis).
 * Akar galat #418 diperbaiki di M2.0 (lihat ./theme-script.ts). Ditemukan di M1.1: bila React 19 memulihkan galat hidrasi (#418) dengan merender ulang root,
 * semua atribut <html> dikosongkan (kelas `dark` dan `data-sidebar` hilang). Komponen ini
 * menerapkan ulang preferensi tersimpan sebelum paint (layout effect) dan bila atribut diubah pihak lain.
 */
export function ThemeSync() {
  React.useLayoutEffect(() => {
    const root = document.documentElement;
    const restore = () => {
      const pref = readPreference();
      const dark = pref === "dark" || (pref === "system" && systemDark());
      if (root.classList.contains("dark") !== dark) root.classList.toggle("dark", dark);
      let collapsed = false;
      try {
        collapsed = localStorage.getItem(SIDEBAR_STORAGE_KEY) === "collapsed";
      } catch {
        /* penyimpanan tidak tersedia */
      }
      if (collapsed && root.getAttribute("data-sidebar") !== "collapsed") root.setAttribute("data-sidebar", "collapsed");
    };
    restore();
    const observer = new MutationObserver(restore);
    observer.observe(root, { attributes: true, attributeFilter: ["class", "data-sidebar"] });
    return () => observer.disconnect();
  }, []);
  return null;
}

/** Tombol cepat di top bar: beralih terang/gelap. */
export function ThemeToggleButton({ className }: { className?: string }) {
  const { isDark, setPreference } = useTheme();
  const label = isDark ? "Gunakan mode terang" : "Gunakan mode gelap";
  return (
    <button
      type="button"
      onClick={() => setPreference(isDark ? "light" : "dark")}
      aria-label={label}
      title={label}
      className={cn(
        "group inline-flex size-9 items-center justify-center rounded-[var(--radius-control)] border border-transparent text-fg-muted",
        "transition-[background-color,border-color,color] duration-150 ease-[var(--ease-standard)]",
        "hover:border-glass-line hover:bg-surface/70 hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus",
        className,
      )}
    >
      {isDark ? (
        <Sun className="size-[18px] transition-transform duration-300 ease-[var(--ease-emphasized)] group-hover:rotate-45" strokeWidth={1.75} />
      ) : (
        <Moon className="size-[18px] transition-transform duration-300 ease-[var(--ease-emphasized)] group-hover:-rotate-12" strokeWidth={1.75} />
      )}
    </button>
  );
}

const OPTIONS: Array<{ value: ThemePreference; label: string; hint: string; icon: typeof Sun }> = [
  { value: "light", label: "Mode Terang", hint: "Frosted glass, aksen champagne", icon: Sun },
  { value: "dark", label: "Mode Gelap", hint: "Midnight navy, aksen emas", icon: Moon },
  { value: "system", label: "Ikuti Sistem", hint: "Mengikuti pengaturan perangkat", icon: Monitor },
];

/** Pratinjau mini tema (dekoratif). */
function ThemePreview({ value }: { value: ThemePreference }) {
  const half = (dark: boolean) => (
    <span
      className={cn(
        "flex h-full flex-1 gap-1 p-1.5",
        dark ? "bg-[linear-gradient(160deg,#101D30,#080F1C)]" : "bg-[linear-gradient(160deg,#FFFFFF,#E8EDF4)]",
      )}
    >
      <span className={cn("w-3 rounded-[3px]", dark ? "bg-[#1C2D46]" : "bg-[#101D30]")} />
      <span className="flex flex-1 flex-col gap-1">
        <span className={cn("h-1.5 w-2/3 rounded-full", dark ? "bg-[#E2C58C]/70" : "bg-[#80632F]/60")} />
        <span className={cn("flex-1 rounded-[3px] border", dark ? "border-white/10 bg-white/5" : "border-[#101D30]/10 bg-white/80")} />
      </span>
    </span>
  );
  return (
    <span aria-hidden="true" className="flex h-14 w-full overflow-hidden rounded-[8px] border border-glass-line">
      {value === "system" ? (
        <>
          {half(false)}
          {half(true)}
        </>
      ) : (
        half(value === "dark")
      )}
    </span>
  );
}

/**
 * Pilihan tema di halaman Pengaturan: radiogroup dengan roving tabindex
 * (Tab masuk ke pilihan aktif; panah kiri/kanan/atas/bawah berpindah & memilih).
 */
export function ThemeSelector() {
  const { preference, setPreference } = useTheme();
  const refs = React.useRef<Array<HTMLButtonElement | null>>([]);

  function onKeyDown(e: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    const delta = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!delta) return;
    e.preventDefault();
    const next = (index + delta + OPTIONS.length) % OPTIONS.length;
    setPreference(OPTIONS[next]!.value);
    refs.current[next]?.focus();
  }

  return (
    <div role="radiogroup" aria-label="Tema tampilan" className="grid gap-3 sm:grid-cols-3">
      {OPTIONS.map(({ value, label, hint, icon: Icon }, i) => {
        const checked = preference === value;
        return (
          <button
            key={value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            onClick={() => setPreference(value)}
            onKeyDown={(e) => onKeyDown(e, i)}
            className={cn(
              "group relative flex flex-col gap-3 rounded-[12px] border p-3 text-left",
              "transition-[border-color,box-shadow,background-color] duration-200 ease-[var(--ease-standard)]",
              "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus",
              checked
                ? "border-accent bg-accent-soft/60 shadow-[0_0_0_3px_var(--focus-glow),0_10px_26px_-16px_var(--glow-gold)]"
                : "border-line-input/60 bg-surface/60 hover:border-accent/70 hover:bg-surface",
            )}
          >
            <ThemePreview value={value} />
            <span className="flex items-start gap-2.5">
              <Icon className={cn("mt-0.5 size-4 shrink-0", checked ? "text-accent-fg" : "text-fg-muted")} strokeWidth={1.75} aria-hidden="true" />
              <span className="min-w-0">
                <span className="block text-[13.5px] font-medium text-fg">{label}</span>
                <span className="block text-[12px] text-fg-muted">{hint}</span>
              </span>
              <span
                aria-hidden="true"
                className={cn(
                  "ml-auto mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border",
                  checked ? "border-accent bg-accent" : "border-line-input",
                )}
              >
                {checked ? <span className="size-1.5 rounded-full bg-[#101D30]" /> : null}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
