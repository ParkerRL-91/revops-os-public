/**
 * The navigation registry: every menu item with a stable id, module, section and minimum
 * role. Built from's MENU so today's order is the default order; the resolver layers
 * module, role, user-type and per-user choices on top.
 */
import type { UserRole } from "@/types";
import type { ModuleKey } from "@/lib/modules/registry";
import { MENU } from "./menu";
import { navIconName, type NavIconName } from "./icons";

export interface RegistrySection {
  id: string;
  label: string;
  title: string;
  icon: NavIconName;
  alsoActiveOn?: string[];
}

export interface RegistryItem {
  id: string;
  label: string;
  href: string;
  icon: NavIconName;
  module: ModuleKey;
  section: string;
  /** Lowest permission role that may open the page. */
  minRole: UserRole;
}

export interface NavRegistry {
  sections: RegistrySection[];
  items: RegistryItem[];
}

const itemId = (href: string) => href.replace(/^\//, "").replace(/\//g, "-");
const moduleOf = (href: string): ModuleKey => (href === "/gtm" || href.startsWith("/gtm/") ? "gtm" : "revops");

/** Quoting pages. Not in MENU: the revops menu stays as defined it and the section only appears while the module is on. */
const QUOTING_SECTION: RegistrySection = { id: "quoting", label: "Quoting", title: "Quoting", icon: "FileText", alsoActiveOn: ["/quoting"] };
const QUOTING_ITEMS: RegistryItem[] = [
  { id: "quoting", label: "Quote board", href: "/quoting", icon: "FileText", module: "quoting", section: "quoting", minRole: "viewer" },
  // opens the deal search, then the builder (Line items tab to price and push lines).
  { id: "quoting-build", label: "Build a quote", href: "/quoting/build", icon: "Package", module: "quoting", section: "quoting", minRole: "viewer" },
  // price books and pricing rules; admins only, as the pricing API requires.
  { id: "quoting-pricing", label: "Products & pricing", href: "/quoting/pricing", icon: "Receipt", module: "quoting", section: "quoting", minRole: "admin" },
  // Approvers are managers and admins; the page and its API enforce the same floor.
  { id: "quoting-approvals", label: "Approvals", href: "/quoting/approvals", icon: "ShieldCheck", module: "quoting", section: "quoting", minRole: "manager" },
];

const MENU_SECTIONS = MENU.map((s) => ({
  id: s.id,
  label: s.label,
  title: s.title,
  icon: navIconName(s.icon),
  ...(s.alsoActiveOn ? { alsoActiveOn: s.alsoActiveOn } : {}),
}));

export const NAV_REGISTRY: NavRegistry = {
  // Admin stays the last section; Quoting sits just above it.
  sections: [...MENU_SECTIONS.filter((s) => s.id !== "admin"), QUOTING_SECTION, ...MENU_SECTIONS.filter((s) => s.id === "admin")],
  items: [
    ...MENU.flatMap((s) =>
      s.items.map((i) => ({
        id: itemId(i.href),
        label: i.name,
        href: i.href,
        icon: navIconName(i.icon),
        module: moduleOf(i.href),
        section: s.id,
        // Today's per-role hiding lives in roleViews, so every page stays open to viewers here.
        minRole: "viewer" as UserRole,
      }))
    ),
    ...QUOTING_ITEMS,
  ],
};
