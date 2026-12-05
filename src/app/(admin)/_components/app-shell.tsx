"use client";

import { Menu, X } from "lucide-react";
import { usePathname } from "next/navigation";
import { Dialog } from "radix-ui";
import * as React from "react";
import { AppBackdrop } from "@/shared/ui/brand";
import { cn } from "@/shared/ui/cn";
import { ThemeToggleButton } from "@/shared/ui/theme";
import { SIDEBAR_STORAGE_KEY as SIDEBAR_KEY } from "@/shared/ui/theme-script";
import { AdminProvider } from "./admin-context";
import { IdleWatcher } from "./idle-watcher";
import { titleFor } from "./nav-items";
import { SidebarPanel } from "./sidebar";

function subscribeSidebar(cb: () => void) {
  const obs = new MutationObserver(cb);
  obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-sidebar"] });
  return () => obs.disconnect();
}

function useCollapsed(): [boolean, () => void] {
  const collapsed = React.useSyncExternalStore(
    subscribeSidebar,
    () => document.documentElement.getAttribute("data-sidebar") === "collapsed",
    () => false,
  );
  const toggle = React.useCallback(() => {
    const next = document.documentElement.getAttribute("data-sidebar") !== "collapsed";
    if (next) document.documentElement.setAttribute("data-sidebar", "collapsed");
    else document.documentElement.removeAttribute("data-sidebar");
    try {
      if (next) localStorage.setItem(SIDEBAR_KEY, "collapsed");
      else localStorage.removeItem(SIDEBAR_KEY);
    } catch {
      /* abaikan */
    }
  }, []);
  return [collapsed, toggle];
}

export function AppShell({
  csrfToken,
  idleExpiresAt,
  children,
}: {
  csrfToken: string;
  idleExpiresAt: string;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const [collapsed, toggleCollapsed] = useCollapsed();
  const [drawerOpen, setDrawerOpen] = React.useState(false);
  const title = titleFor(pathname);

  return (
    <AdminProvider csrfToken={csrfToken}>
      <AppBackdrop />
      <a
        href="#konten"
        className="sr-only z-50 rounded-[var(--radius-control)] bg-primary px-3 py-2 text-primary-fg shadow-[var(--shadow-float)] focus:not-sr-only focus:fixed focus:left-4 focus:top-4"
      >
        Lewati ke konten utama
      </a>

      {/* Floating Sidebar — desktop (≥1024 px) */}
      <aside
        aria-label="Sidebar"
        data-testid="sidebar-desktop"
        className={cn(
          "glass-sidebar fixed inset-y-3 left-3 z-30 hidden overflow-hidden rounded-[var(--radius-sidebar)] lg:block",
          "w-[260px] transition-[width] duration-300 ease-[var(--ease-emphasized)] [html[data-sidebar=collapsed]_&]:w-[72px]",
        )}
      >
        <SidebarPanel collapsed={collapsed} onToggleCollapse={toggleCollapsed} variant="desktop" />
      </aside>

      {/* Drawer — tablet/ponsel (<1024 px) */}
      <Dialog.Root open={drawerOpen} onOpenChange={setDrawerOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-40 bg-[#080F1C]/45 backdrop-blur-[3px] data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 lg:hidden" />
          <Dialog.Content
            data-testid="sidebar-drawer"
            className="glass-sidebar fixed inset-y-3 left-3 z-50 w-[min(280px,calc(100vw-24px))] overflow-hidden rounded-[var(--radius-sidebar)] focus-visible:outline-2 focus-visible:outline-sidebar-focus data-[state=open]:animate-in data-[state=open]:slide-in-from-left-4 data-[state=closed]:animate-out data-[state=closed]:slide-out-to-left-4 lg:hidden"
          >
            <Dialog.Title className="sr-only">Menu navigasi</Dialog.Title>
            <Dialog.Description className="sr-only">Navigasi utama Absen Digital</Dialog.Description>
            <Dialog.Close
              aria-label="Tutup menu"
              className="absolute right-3 top-4 z-10 inline-flex size-9 items-center justify-center rounded-[10px] text-sidebar-muted hover:bg-white/[0.06] hover:text-sidebar-fg focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-sidebar-focus"
            >
              <X className="size-[18px]" strokeWidth={1.75} />
            </Dialog.Close>
            <SidebarPanel collapsed={false} onNavigate={() => setDrawerOpen(false)} variant="drawer" />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <div
        className={cn(
          "min-h-dvh transition-[padding] duration-300 ease-[var(--ease-emphasized)]",
          "lg:pl-[calc(260px+24px)] [html[data-sidebar=collapsed]_&]:lg:pl-[calc(72px+24px)]",
        )}
      >
        <header className="glass-bar sticky top-0 z-20">
          <div className="mx-auto flex h-16 max-w-[1320px] items-center gap-3 px-4 sm:px-6 lg:px-8">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              aria-label="Buka menu navigasi"
              aria-expanded={drawerOpen}
              className="inline-flex size-9 items-center justify-center rounded-[var(--radius-control)] border border-glass-line bg-surface/70 text-fg transition-colors hover:bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus lg:hidden"
            >
              <Menu className="size-5" strokeWidth={1.75} />
            </button>
            <p className="flex min-w-0 items-center gap-2.5 text-[15px] font-semibold tracking-[-0.01em] text-fg" aria-hidden="true">
              <span className="hidden size-1.5 rotate-45 bg-accent sm:block" />
              <span className="truncate">{title}</span>
            </p>
            <div className="ml-auto flex items-center gap-1">
              <ThemeToggleButton />
            </div>
          </div>
          <div aria-hidden="true" className="hairline-gold mx-4 h-px opacity-40 sm:mx-6 lg:mx-8" />
        </header>
        <IdleWatcher initialIdleExpiresAt={idleExpiresAt} />
        <main id="konten" tabIndex={-1} className="mx-auto max-w-[1320px] px-4 py-6 focus:outline-none sm:px-6 lg:px-8 lg:py-8">
          {children}
        </main>
      </div>
    </AdminProvider>
  );
}
