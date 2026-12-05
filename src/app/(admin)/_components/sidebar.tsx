"use client";

import { ChevronsLeft, ChevronsRight, LogOut, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Tooltip } from "radix-ui";
import * as React from "react";
import { BrandMark } from "@/shared/ui/brand";
import { cn } from "@/shared/ui/cn";
import { useAdminApi } from "./admin-context";
import { NAV_GROUPS, isActive, type NavItem } from "./nav-items";

function Wordmark({ collapsed }: { collapsed: boolean }) {
  return (
    <div className={cn("flex items-center gap-3", collapsed && "justify-center")}>
      <BrandMark />
      {!collapsed && (
        <span className="min-w-0 leading-tight">
          <span className="block text-[15px] font-semibold tracking-[-0.01em] text-sidebar-fg">Absen Digital</span>
          <span className="block truncate text-[11px] uppercase tracking-[0.14em] text-sidebar-muted">Administrasi Kehadiran</span>
        </span>
      )}
    </div>
  );
}

function WithTooltip({ show, label, children }: { show: boolean; label: string; children: React.ReactElement }) {
  if (!show) return children;
  return (
    <Tooltip.Root delayDuration={150}>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          side="right"
          sideOffset={10}
          className="z-50 rounded-[8px] border border-[#C5A66D]/25 bg-[#101D30]/95 px-2.5 py-1.5 text-xs font-medium text-[#E2E8F0] shadow-[0_10px_30px_-10px_rgb(0_0_0/0.6)] backdrop-blur-md data-[state=delayed-open]:animate-in data-[state=delayed-open]:fade-in-0 data-[state=delayed-open]:slide-in-from-left-1 data-[state=closed]:animate-out data-[state=closed]:fade-out-0"
        >
          {label}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

function NavEntry({ item, collapsed, pathname, onNavigate }: { item: NavItem; collapsed: boolean; pathname: string; onNavigate?: () => void }) {
  const Icon = item.icon;
  const active = item.available && isActive(pathname, item.href);
  const base = cn(
    "group relative flex h-10 items-center gap-2.5 rounded-[10px] text-[13px] font-medium",
    "transition-[background-color,color,box-shadow] duration-200 ease-[var(--ease-standard)]",
    collapsed ? "justify-center px-0" : "px-3",
  );

  if (!item.available) {
    const label = `${item.label} — belum tersedia`;
    return (
      <WithTooltip show={collapsed} label={label}>
        <div
          aria-disabled="true"
          className={cn(base, "cursor-not-allowed text-sidebar-section", collapsed && "opacity-60")}
          title={collapsed ? undefined : "Belum tersedia pada versi ini"}
        >
          <Icon className="size-[18px] shrink-0" strokeWidth={1.75} aria-hidden="true" />
          {collapsed ? (
            <span className="sr-only">{label}</span>
          ) : (
            <>
              <span className="truncate">{item.label}</span>
              <span className="ml-auto shrink-0 rounded-full border border-white/10 bg-white/[0.03] px-1.5 py-px text-[10px] font-medium text-sidebar-section">
                Segera
              </span>
              <span className="sr-only">(belum tersedia)</span>
            </>
          )}
        </div>
      </WithTooltip>
    );
  }

  return (
    <WithTooltip show={collapsed} label={item.label}>
      <Link
        href={item.href}
        onClick={onNavigate}
        aria-current={active ? "page" : undefined}
        aria-label={collapsed ? item.label : undefined}
        className={cn(
          base,
          "focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-sidebar-focus",
          active
            ? "bg-[var(--sidebar-active-bg)] text-sidebar-active shadow-[inset_0_0_0_1px_rgb(197_166_109/0.22)]"
            : "text-sidebar-muted hover:bg-white/[0.05] hover:text-sidebar-fg",
        )}
      >
        {active && (
          <span
            aria-hidden="true"
            className="absolute inset-y-2 left-0 w-[3px] rounded-r-full bg-sidebar-bar shadow-[0_0_10px_1px_rgb(197_166_109/0.55)]"
          />
        )}
        <Icon
          className={cn("size-[18px] shrink-0 transition-transform duration-200 ease-[var(--ease-standard)]", !active && "group-hover:translate-x-0.5")}
          strokeWidth={1.75}
          aria-hidden="true"
        />
        {!collapsed && <span className="truncate">{item.label}</span>}
      </Link>
    </WithTooltip>
  );
}

export function SidebarPanel({
  collapsed,
  onToggleCollapse,
  onNavigate,
  variant,
}: {
  collapsed: boolean;
  onToggleCollapse?: () => void;
  onNavigate?: () => void;
  variant: "desktop" | "drawer";
}) {
  const pathname = usePathname();
  const router = useRouter();
  const api = useAdminApi();
  const [loggingOut, setLoggingOut] = React.useState(false);
  const [logoutError, setLogoutError] = React.useState<string | null>(null);

  async function handleLogout() {
    setLoggingOut(true);
    setLogoutError(null);
    const res = await api<{ ok: true }>("/api/auth/logout", { method: "POST" });
    if (res.ok || res.status === 401) {
      router.replace("/masuk?alasan=keluar");
      router.refresh();
      return;
    }
    setLoggingOut(false);
    setLogoutError(res.message);
  }

  return (
    <Tooltip.Provider>
      <div className="flex h-full flex-col">
        <div className={cn("relative flex items-center px-3 pb-3 pt-4", collapsed ? "justify-center" : "justify-between px-4")}>
          <Wordmark collapsed={collapsed} />
        </div>
        <div aria-hidden="true" className="hairline-gold mx-4 h-px opacity-60" />

        <nav aria-label="Navigasi utama" className="mt-4 flex-1 overflow-y-auto px-3 pb-3">
          {NAV_GROUPS.map((group) => (
            <div key={group.label} className="mb-5">
              {collapsed ? (
                <div className="mx-auto mb-2 h-px w-6 bg-[#C5A66D]/25" aria-hidden="true" />
              ) : (
                <p className="mb-2 flex items-center gap-2 px-3 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-sidebar-section">
                  <span aria-hidden="true" className="size-1 rotate-45 bg-[#C5A66D]/70" />
                  {group.label}
                </p>
              )}
              <ul className="flex flex-col gap-0.5">
                {group.items.map((item) => (
                  <li key={item.href}>
                    <NavEntry item={item} collapsed={collapsed} pathname={pathname} {...(onNavigate ? { onNavigate } : {})} />
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>

        <div className="border-t border-sidebar-line p-3">
          <div
            className={cn(
              "flex items-center gap-3 rounded-[12px] px-2 py-2",
              collapsed ? "justify-center px-0" : "bg-white/[0.035] ring-1 ring-inset ring-white/[0.05]",
            )}
          >
            <span
              aria-hidden="true"
              className="flex size-8 shrink-0 items-center justify-center rounded-full bg-sidebar-raised text-sidebar-active ring-1 ring-[#C5A66D]/35"
            >
              <ShieldCheck className="size-4" strokeWidth={1.75} />
            </span>
            {collapsed ? (
              <span className="sr-only">Administrator, Pusbangkom SDM Legislatif</span>
            ) : (
              <span className="min-w-0 leading-tight">
                <span className="block text-[13px] font-semibold text-sidebar-fg">Administrator</span>
                <span className="block truncate text-[11.5px] text-sidebar-muted">Pusbangkom SDM Legislatif</span>
              </span>
            )}
          </div>
          <WithTooltip show={collapsed} label="Keluar">
            <button
              type="button"
              onClick={handleLogout}
              disabled={loggingOut}
              aria-label={collapsed ? "Keluar" : undefined}
              className={cn(
                "mt-1.5 flex h-10 w-full items-center gap-3 rounded-[10px] text-[13.5px] font-medium text-sidebar-muted",
                "transition-[background-color,color] duration-200 ease-[var(--ease-standard)]",
                "hover:bg-white/[0.05] hover:text-sidebar-fg disabled:opacity-60",
                "focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-sidebar-focus",
                collapsed ? "justify-center" : "px-3",
              )}
            >
              <LogOut className="size-[18px] shrink-0" strokeWidth={1.75} aria-hidden="true" />
              {!collapsed && <span>{loggingOut ? "Keluar…" : "Keluar"}</span>}
            </button>
          </WithTooltip>
          {logoutError && !collapsed ? (
            <p role="alert" className="mt-2 px-3 text-xs text-[#FCA5A5]">
              {logoutError}
            </p>
          ) : null}
          {variant === "desktop" && onToggleCollapse ? (
            <button
              type="button"
              onClick={onToggleCollapse}
              aria-label={collapsed ? "Perluas sidebar" : "Ciutkan sidebar"}
              aria-expanded={!collapsed}
              className={cn(
                "mt-1 flex h-9 w-full items-center gap-3 rounded-[10px] text-[12.5px] text-sidebar-section",
                "transition-[background-color,color] duration-200 ease-[var(--ease-standard)]",
                "hover:bg-white/[0.05] hover:text-sidebar-fg",
                "focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-sidebar-focus",
                collapsed ? "justify-center" : "px-3",
              )}
            >
              {collapsed ? (
                <ChevronsRight className="size-4" strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <>
                  <ChevronsLeft className="size-4" strokeWidth={1.75} aria-hidden="true" />
                  <span>Ciutkan</span>
                </>
              )}
            </button>
          ) : null}
        </div>
      </div>
    </Tooltip.Provider>
  );
}
