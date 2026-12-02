"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { signOut } from "next-auth/react";
import { useTheme } from "next-themes";
import { LogOut, Monitor, Moon, Rocket, Sun, X, Zap } from "lucide-react";
import { cn } from "@/lib/utils";
import { activeSectionId, isItemActive, type DashboardGroups, type MenuDashboard } from "@/lib/navigation/menu";
import { NAV_ICONS } from "@/lib/navigation/icons";
import type { ResolvedSection } from "@/lib/navigation/resolve";

export interface SidebarUser {
  name: string | null;
  email: string | null;
  /** Permission role and user type, shown as the avatar tooltip. */
  roleLabel: string;
}

function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);

  useEffect(() => setMounted(true), []);

  const cycleTheme = () => {
    if (theme === "dark") setTheme("light");
    else if (theme === "light") setTheme("system");
    else setTheme("dark");
  };

  const label = !mounted ? "System" : theme === "dark" ? "Dark" : theme === "light" ? "Light" : "System";
  const Icon = !mounted ? Monitor : theme === "dark" ? Moon : theme === "light" ? Sun : Monitor;

  return (
    <button
      type="button"
      onClick={mounted ? cycleTheme : undefined}
      className="flex w-full flex-col items-center gap-0.5 rounded-lg py-1.5 text-[11px] font-medium text-foreground-muted transition-colors hover:bg-surface-hover hover:text-foreground-secondary"
      title={`Theme: ${label}. Click to cycle.`}
      aria-label={`Theme: ${label}. Click to cycle.`}
    >
      <Icon className="h-4 w-4" />
      <span>{label}</span>
    </button>
  );
}

const railItem = (active: boolean, open: boolean) =>
  cn(
    "flex w-full flex-col items-center gap-0.5 rounded-lg px-1 py-2 text-[11px] font-medium leading-tight transition-colors duration-150",
    active || open ? "bg-accent-light text-accent" : "text-foreground-secondary hover:bg-surface-hover hover:text-foreground"
  );

const flyoutLink = (active: boolean) =>
  cn(
    "flex items-center gap-3 rounded-lg px-3 py-1.5 text-sm transition-colors duration-150",
    active ? "bg-accent-light font-medium text-accent" : "text-foreground-secondary hover:bg-surface-hover hover:text-foreground"
  );

export function SidebarView({ sections, user, loadError }: { sections: ResolvedSection[]; user: SidebarUser | null; loadError?: string }) {
  const pathname = usePathname();
  const [openId, setOpenId] = useState<string | null>(null);
  const asideRef = useRef<HTMLElement>(null);

  const activeId = activeSectionId(pathname, sections);
  const open = sections.find((s) => s.id === openId) ?? null;
  const close = useCallback(() => setOpenId(null), []);

  // Escape and a click outside the rail and flyout close it.
  useEffect(() => {
    if (!openId) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    const onDown = (e: MouseEvent) => {
      if (asideRef.current && !asideRef.current.contains(e.target as Node)) close();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [openId, close]);

  return (
    <aside ref={asideRef} className="relative z-40 flex h-full" aria-label="Main menu">
      <div className="flex h-full w-[72px] flex-col border-r border-border bg-surface transition-colors duration-200">
        <div className="flex h-14 items-center justify-center border-b border-border">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent" title="RevOps OS">
            <Zap className="h-4 w-4 text-white" />
          </div>
        </div>

        <nav className="flex-1 space-y-1 overflow-y-auto px-1.5 py-2">
          {loadError && (
            <div role="alert" className="rounded-lg border border-border px-1 py-2 text-center text-[11px] leading-tight text-foreground-secondary" title={loadError}>
              <p>Menu could not load</p>
              <button type="button" className="mt-1 font-medium text-accent hover:underline" onClick={() => window.location.reload()}>
                Reload
              </button>
            </div>
          )}
          {sections.map((s) => {
            const active = s.id === activeId;
            const SectionIcon = NAV_ICONS[s.icon];
            if (s.items.length === 1) {
              const only = s.items[0];
              return (
                <Link key={s.id} href={only.href} onClick={close} className={railItem(active, false)} aria-current={active ? "page" : undefined}>
                  <SectionIcon className="h-5 w-5" />
                  <span>{s.label}</span>
                </Link>
              );
            }
            const isOpen = openId === s.id;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => setOpenId(isOpen ? null : s.id)}
                className={railItem(active, isOpen)}
                aria-expanded={isOpen}
                aria-controls={isOpen ? `flyout-${s.id}` : undefined}
                aria-label={`${s.title}${active ? " (current section)" : ""}`}
              >
                <SectionIcon className="h-5 w-5" />
                <span>{s.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="space-y-1 border-t border-border px-1.5 py-2">
          <Link href="/onboarding" onClick={close} className={railItem(pathname === "/onboarding", false)}>
            <Rocket className="h-4 w-4" />
            <span>Setup</span>
          </Link>
          <ThemeToggle />
          {user && (
            <div className="flex flex-col items-center gap-1 pt-1">
              <div className="flex h-7 w-7 items-center justify-center rounded-full bg-accent-light" title={`${user.name ?? user.email ?? "Signed in"} · ${user.roleLabel}`}>
                <span className="text-xs font-semibold text-accent">{(user.name ?? user.email ?? "?").charAt(0).toUpperCase()}</span>
              </div>
              <p className="w-full truncate text-center text-[11px] text-foreground-muted">{(user.name ?? user.email ?? "").split(/[\s@]/)[0]}</p>
              <button
                type="button"
                onClick={() => signOut({ callbackUrl: "/login" })}
                className="p-1 text-foreground-muted transition-colors hover:text-foreground-secondary"
                aria-label="Log out"
                title="Log out"
              >
                <LogOut className="h-4 w-4" />
              </button>
            </div>
          )}
        </div>
      </div>

      {open && <Flyout section={open} pathname={pathname} onClose={close} />}
    </aside>
  );
}

function Flyout({ section, pathname, onClose }: { section: ResolvedSection; pathname: string | null; onClose: () => void }) {
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    panelRef.current?.querySelector<HTMLElement>("a,button")?.focus();
  }, [section.id]);

  return (
    <div
      ref={panelRef}
      id={`flyout-${section.id}`}
      role="dialog"
      aria-label={section.title}
      className="absolute left-[72px] top-0 flex h-full w-64 flex-col border-r border-border bg-surface shadow-lg"
    >
      <div className="flex h-14 items-center justify-between border-b border-border px-4">
        <p className="text-sm font-semibold text-foreground">{section.title}</p>
        <button type="button" onClick={onClose} className="rounded p-1 text-foreground-muted hover:text-foreground" aria-label="Close the menu">
          <X className="h-4 w-4" />
        </button>
      </div>
      <nav className="flex-1 space-y-0.5 overflow-y-auto px-2 py-2">
        {section.id === "dashboards" && <DashboardLists pathname={pathname} onClose={onClose} />}
        {section.items.map((item) => {
          const active = isItemActive(pathname, item.href, section.items.map((i) => i.href));
          const ItemIcon = NAV_ICONS[item.icon];
          return (
            <Link key={item.href} href={item.href} onClick={onClose} className={flyoutLink(active)} aria-current={active ? "page" : undefined}>
              <ItemIcon className="h-4 w-4" />
              {item.name}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}

function DashboardLists({ pathname, onClose }: { pathname: string | null; onClose: () => void }) {
  const [groups, setGroups] = useState<DashboardGroups | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/dashboards/menu")
      .then(async (r) => {
        if (!r.ok) throw new Error(((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? `HTTP ${r.status}`);
        return (await r.json()) as DashboardGroups;
      })
      .then((g) => !cancelled && setGroups(g))
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : "Failed to load dashboards"));
    return () => {
      cancelled = true;
    };
  }, [reload]);

  const currentId = typeof window !== "undefined" && pathname === "/dashboards" ? new URLSearchParams(window.location.search).get("dashboardId") : null;

  if (error) {
    return (
      <div role="alert" className="mb-2 rounded-lg border border-border px-3 py-2 text-xs text-foreground-secondary">
        <p>Could not load your dashboards: {error}</p>
        <button type="button" className="mt-1 font-medium text-accent hover:underline" onClick={() => { setError(null); setReload((k) => k + 1); }}>
          Try again
        </button>
      </div>
    );
  }
  if (!groups) return <p className="px-3 py-2 text-xs text-foreground-muted">Loading dashboards…</p>;

  const group = (title: string, list: MenuDashboard[], empty: string) => (
    <div className="mb-2">
      <p className="px-3 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wide text-foreground-muted">{title}</p>
      {list.length === 0 ? (
        <p className="px-3 py-1 text-xs text-foreground-muted">{empty}</p>
      ) : (
        list.map((d) => (
          <Link key={d.id} href={`/dashboards?dashboardId=${d.id}`} onClick={onClose} className={flyoutLink(currentId === d.id)}>
            <span className="truncate">{d.name}</span>
          </Link>
        ))
      )}
    </div>
  );

  return (
    <div className="border-b border-border pb-1 mb-1">
      {group("Premade dashboards", groups.premade, "No premade dashboards have been added to this workspace.")}
      {group("Your dashboards", groups.yours, "You have not built a dashboard yet.")}
      {groups.shared.length > 0 && group("Shared with the team", groups.shared, "")}
    </div>
  );
}
