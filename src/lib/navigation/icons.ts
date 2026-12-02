import type { LucideIcon } from "lucide-react";
import {
  Activity,
  BarChart3,
  Bell,
  Compass,
  Database,
  FileText,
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
} from "lucide-react";

/** Icons by name: the server sends names to the client sidebar because components cannot cross that boundary. */
export const NAV_ICONS = {
  Activity,
  BarChart3,
  Bell,
  Compass,
  Database,
  FileText,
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
} satisfies Record<string, LucideIcon>;

export type NavIconName = keyof typeof NAV_ICONS;

export function navIconName(icon: LucideIcon): NavIconName {
  const hit = (Object.keys(NAV_ICONS) as NavIconName[]).find((k) => NAV_ICONS[k] === icon);
  if (!hit) throw new Error("Menu icon is missing from NAV_ICONS");
  return hit;
}
