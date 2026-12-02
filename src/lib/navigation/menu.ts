/**
 * The revenue workspace's left menu: seven sections on an icon rail, each opening a
 * flyout of its pages. One definition so can later layer per-user-type layouts on top.
 */
import type { LucideIcon } from "lucide-react";
import {
  Activity,
  BarChart3,
  Bell,
  Compass,
  Database,
  Filter,
  GitBranch,
  HardDrive,
  Heart,
  Layers,
  LayoutDashboard,
  LifeBuoy,
  LineChart,
  Megaphone,
  Package,
  Receipt,
  RefreshCw,
  Settings,
  Shield,
  ShieldCheck,
  Target,
  TrendingUp,
  Users,
  Zap,
  FileText,
} from "lucide-react";

export interface MenuItem {
  name: string;
  href: string;
  icon: LucideIcon;
}

export interface MenuSection {
  id: string;
  /** Short label shown under the rail icon. */
  label: string;
  /** Full title shown at the top of the flyout. */
  title: string;
  icon: LucideIcon;
  items: MenuItem[];
  /** Other path prefixes that belong to this section (pages reached from it). */
  alsoActiveOn?: string[];
}

export const MENU: MenuSection[] = [
  {
    id: "insights",
    label: "Insights",
    title: "Revenue insights",
    icon: LineChart,
    items: [
      { name: "Rev Intelligence", href: "/revenue-intelligence", icon: Layers },
      { name: "Pipeline", href: "/pipeline", icon: GitBranch },
      { name: "Forecast", href: "/forecast", icon: TrendingUp },
      { name: "Funnel", href: "/funnel", icon: Filter },
      { name: "Analytics", href: "/analytics", icon: BarChart3 },
      { name: "Attribution", href: "/attribution", icon: Megaphone },
      { name: "Activity", href: "/activity", icon: Activity },
      { name: "Team", href: "/team", icon: Users },
      { name: "Accounts", href: "/account-health", icon: Heart },
      { name: "Goals", href: "/goals", icon: Target },
    ],
  },
  {
    id: "dashboards",
    label: "Dashboards",
    title: "Dashboards and reports",
    icon: LayoutDashboard,
    items: [
      { name: "All dashboards", href: "/dashboards", icon: LayoutDashboard },
      { name: "Reports", href: "/reports", icon: FileText },
    ],
  },
  {
    id: "billing",
    label: "Billing",
    title: "Billing and revenue",
    icon: Receipt,
    items: [
      { name: "Subscriptions", href: "/subscriptions", icon: RefreshCw },
      { name: "Products", href: "/products", icon: Package },
      { name: "Rev Rec", href: "/rev-rec", icon: Receipt },
    ],
  },
  {
    id: "data",
    label: "Data",
    title: "Data",
    icon: Database,
    items: [
      { name: "Recipes", href: "/recipes", icon: Database },
      { name: "Datasets", href: "/datasets", icon: HardDrive },
      { name: "Data Quality", href: "/data-quality", icon: ShieldCheck },
    ],
  },
  {
    id: "automation",
    label: "Automate",
    title: "Automation and alerts",
    icon: Zap,
    items: [
      { name: "Automation", href: "/automation", icon: Zap },
      { name: "Alerts", href: "/alerts", icon: Bell },
    ],
  },
  {
    id: "gtm",
    label: "GTM",
    title: "Go to market",
    icon: Compass,
    items: [{ name: "Go to market", href: "/gtm/plays", icon: Compass }],
    alsoActiveOn: ["/gtm"],
  },
  {
    id: "admin",
    label: "Admin",
    title: "Admin",
    icon: Settings,
    items: [
      { name: "Settings", href: "/settings", icon: Settings },
      { name: "Audit Log", href: "/audit", icon: Shield },
      { name: "Help", href: "/help", icon: LifeBuoy },
    ],
  },
];

const matches = (pathname: string, href: string) => pathname === href || pathname.startsWith(`${href}/`);

/** Sections with role-hidden pages removed; a section left with no pages is dropped. */
export function visibleSections(hiddenPages: string[], menu: MenuSection[] = MENU): MenuSection[] {
  return menu
    .map((s) => ({ ...s, items: s.items.filter((i) => !hiddenPages.includes(i.href)) }))
    .filter((s) => s.items.length > 0);
}

/**
 * Whether a menu item is the current page. A parent href also prefix-matches its children
 * (/quoting matches /quoting/build), so with siblings given, only the most specific match is active.
 */
export function isItemActive(pathname: string | null, href: string, siblingHrefs: string[] = []): boolean {
  if (!pathname || !matches(pathname, href)) return false;
  return !siblingHrefs.some((other) => other.length > href.length && matches(pathname, other));
}

/** The section the current page belongs to, or null. */
export function activeSectionId(
  pathname: string | null,
  menu: { id: string; items: { href: string }[]; alsoActiveOn?: string[] }[] = MENU
): string | null {
  if (!pathname) return null;
  const hit = menu.find((s) => s.items.some((i) => matches(pathname, i.href)) || (s.alsoActiveOn ?? []).some((p) => matches(pathname, p)));
  return hit?.id ?? null;
}

export interface MenuDashboard {
  id: string;
  name: string;
}

export interface DashboardGroups {
  premade: MenuDashboard[];
  yours: MenuDashboard[];
  shared: MenuDashboard[];
}

/** Premade = the seeded defaults; yours = created by this user; shared = custom ones by anyone else. */
export function groupDashboards(
  rows: { id: string; name: string; isDefault: boolean; createdBy: string | null }[],
  userId: string | null
): DashboardGroups {
  const byName = (a: MenuDashboard, b: MenuDashboard) => a.name.localeCompare(b.name);
  const pick = (r: { id: string; name: string }) => ({ id: r.id, name: r.name });
  return {
    premade: rows.filter((r) => r.isDefault).map(pick).sort(byName),
    yours: rows.filter((r) => !r.isDefault && userId !== null && r.createdBy === userId).map(pick).sort(byName),
    shared: rows.filter((r) => !r.isDefault && (userId === null || r.createdBy !== userId)).map(pick).sort(byName),
  };
}
