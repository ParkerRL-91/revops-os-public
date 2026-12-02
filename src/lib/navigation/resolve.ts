import { hasRole } from "@/lib/auth/roles";
import { MODULE_REGISTRY, MODULE_KEYS, type ModuleKey } from "@/lib/modules/registry";
import type { NavIconName } from "./icons";
import type { NavRegistry, RegistryItem } from "./registry";

export interface TypeLayoutSection {
  id: string;
  /** Renames the section on the rail and in its flyout. */
  label?: string;
  /** Item ids in display order; items listed here move into this section. */
  items?: string[];
}

/** What a user type changes about the default menu . */
export interface TypeLayout {
  sections?: TypeLayoutSection[];
  hidden?: string[];
  landing?: string;
}

/** A user's own choices: they can only hide or reorder what already survived. */
export interface UserOverrides {
  hidden?: string[];
  sectionOrder?: string[];
  itemOrder?: Record<string, string[]>;
}

export interface Access {
  enabledModules: readonly ModuleKey[];
  role: string | null | undefined;
  /** Pages hidden for this role in Settings (role views). */
  roleRestrictions: readonly string[];
}

export interface ResolveInput extends Access {
  registry: NavRegistry;
  typeLayout: TypeLayout;
  userOverrides: UserOverrides;
}

export interface ResolvedItem {
  id: string;
  name: string;
  href: string;
  icon: NavIconName;
}

export interface ResolvedSection {
  id: string;
  label: string;
  title: string;
  icon: NavIconName;
  items: ResolvedItem[];
  alsoActiveOn?: string[];
}

const matches = (pathname: string, href: string) => pathname === href || pathname.startsWith(`${href}/`);

// "/audit-log" is the pre-rename alias for "/audit" in saved configs.
const normalizeRestrictions = (r: readonly string[]) => r.map((p) => (p === "/audit-log" ? "/audit" : p));

function isRestricted(pathOrHref: string, restrictions: readonly string[]) {
  return restrictions.some((r) => matches(pathOrHref, r));
}

function permitted(item: RegistryItem, a: Access): boolean {
  return a.enabledModules.includes(item.module) && hasRole(a.role, item.minRole) && !isRestricted(item.href, normalizeRestrictions(a.roleRestrictions));
}

/** Moves the ids named in `order` to the front in that order; everything else keeps its relative order after them. */
function orderBy<T extends { id: string }>(list: T[], order: readonly string[] | undefined): T[] {
  if (!order?.length) return list;
  const rank = new Map<string, number>();
  order.forEach((id) => rank.has(id) || rank.set(id, rank.size));
  const named = list.filter((x) => rank.has(x.id)).sort((x, y) => rank.get(x.id)! - rank.get(y.id)!);
  return [...named, ...list.filter((x) => !rank.has(x.id))];
}

/**
 * Module off, then role, then the user type's layout, then the user's own overrides; items nothing
 * mentions stay in their default section so a newly shipped page always shows up.
 */
export function resolveNavigation(input: ResolveInput): ResolvedSection[] {
  const { registry, typeLayout, userOverrides } = input;
  const allowed = registry.items.filter((i) => permitted(i, input));
  const typeHidden = new Set(typeLayout.hidden ?? []);
  const userHidden = new Set(userOverrides.hidden ?? []);
  const itemById = new Map(allowed.map((i) => [i.id, i]));

  const sectionIds = registry.sections.map((s) => s.id);
  const layoutSections = (typeLayout.sections ?? []).filter((s) => sectionIds.includes(s.id));
  const label = new Map(layoutSections.filter((s) => s.label).map((s) => [s.id, s.label!]));

  const placement = new Map<string, string>();
  const members = new Map<string, string[]>(sectionIds.map((id) => [id, []]));
  for (const s of layoutSections) {
    for (const id of s.items ?? []) {
      if (itemById.has(id) && !placement.has(id)) {
        placement.set(id, s.id);
        members.get(s.id)!.push(id);
      }
    }
  }
  for (const i of allowed) {
    if (!placement.has(i.id)) {
      placement.set(i.id, i.section);
      members.get(i.section)!.push(i.id);
    }
  }

  const ordered = [
    ...layoutSections.map((s) => s.id).filter((id, idx, a) => a.indexOf(id) === idx),
    ...sectionIds.filter((id) => !layoutSections.some((s) => s.id === id)),
  ];

  const sections: ResolvedSection[] = ordered.map((id) => {
    const def = registry.sections.find((s) => s.id === id)!;
    const items = (members.get(id) ?? [])
      .filter((itemId) => !typeHidden.has(itemId) && !userHidden.has(itemId))
      .map((itemId) => itemById.get(itemId)!);
    return {
      id,
      label: label.get(id) ?? def.label,
      title: label.get(id) ?? def.title,
      icon: def.icon,
      items: orderBy(items, userOverrides.itemOrder?.[id]).map((i) => ({ id: i.id, name: i.label, href: i.href, icon: i.icon })),
      ...(def.alsoActiveOn ? { alsoActiveOn: def.alsoActiveOn } : {}),
    };
  });

  return orderBy(sections, userOverrides.sectionOrder).filter((s) => s.items.length > 0);
}

export type PathAccess =
  | { allowed: true }
  | { allowed: false; reason: "module" | "role"; redirectTo: string };

export const MODULE_DISABLED_REDIRECT = "/?notice=module-disabled";
export const RESTRICTED_REDIRECT = "/?notice=restricted";

/** Whether the signed-in user may open `pathname`; pages the registry does not list stay open. */
export function checkPathAccess(input: Access & { registry: NavRegistry; pathname: string | null | undefined }): PathAccess {
  const { pathname, registry } = input;
  if (!pathname) return { allowed: true };

  for (const key of MODULE_KEYS) {
    if (input.enabledModules.includes(key)) continue;
    if (MODULE_REGISTRY[key].routePrefixes.some((p) => matches(pathname, p))) {
      return { allowed: false, reason: "module", redirectTo: MODULE_DISABLED_REDIRECT };
    }
  }

  const item = registry.items.filter((i) => matches(pathname, i.href)).sort((a, b) => b.href.length - a.href.length)[0];
  if (isRestricted(pathname, normalizeRestrictions(input.roleRestrictions)) || (item && !hasRole(input.role, item.minRole))) {
    return { allowed: false, reason: "role", redirectTo: RESTRICTED_REDIRECT };
  }
  return { allowed: true };
}

const DEFAULT_LANDING = "/pipeline";

/** The page "/" sends the user to: their type's landing page, else the pipeline, else the first page they may open. */
export function pickLanding(input: Access & { registry: NavRegistry; landing: string | undefined }): string {
  const open = (href: string) => checkPathAccess({ ...input, pathname: href }).allowed;
  if (input.landing && open(input.landing)) return input.landing;
  if (open(DEFAULT_LANDING)) return DEFAULT_LANDING;
  return input.registry.items.find((i) => open(i.href))?.href ?? "/onboarding";
}
