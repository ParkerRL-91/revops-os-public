import { describe, expect, it } from "vitest";
import { MENU, visibleSections } from "./menu";
import { NAV_REGISTRY } from "./registry";
import { checkPathAccess, pickLanding, resolveNavigation, type ResolveInput } from "./resolve";

const base: ResolveInput = {
  registry: NAV_REGISTRY,
  enabledModules: ["revops", "gtm"],
  role: "admin",
  roleRestrictions: [],
  typeLayout: {},
  userOverrides: {},
};
const run = (over: Partial<ResolveInput> = {}) => resolveNavigation({ ...base, ...over });
const hrefs = (s: ReturnType<typeof run>) => s.flatMap((x) => x.items.map((i) => i.href));
const shape = (s: { id: string; label: string; title: string; items: { href: string; name?: string; label?: string }[] }[]) =>
  s.map((x) => ({ id: x.id, label: x.label, title: x.title, items: x.items.map((i) => i.href) }));

const DEFAULT_HIDDEN = { admin: [], manager: [], viewer: ["/settings", "/audit", "/automation", "/recipes", "/data-quality"] };

describe("registry", () => {
  it("gives every item a unique stable id, a module and a section that exists", () => {
    const ids = NAV_REGISTRY.items.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(NAV_REGISTRY.items.find((i) => i.href === "/gtm/plays")).toMatchObject({ id: "gtm-plays", module: "gtm", section: "gtm" });
    for (const i of NAV_REGISTRY.items) expect(NAV_REGISTRY.sections.map((s) => s.id)).toContain(i.section);
  });
});

describe("backward compatibility with's menu", () => {
  for (const role of ["admin", "manager", "viewer"] as const) {
    it(`revops type, gtm on, role ${role} resolves exactly to visibleSections`, () => {
      const hidden = DEFAULT_HIDDEN[role];
      expect(shape(run({ role, roleRestrictions: hidden }))).toEqual(shape(visibleSections(hidden, MENU)));
    });
  }

  it("with the default modules (revops only) it is today's menu without the GTM section", () => {
    const got = shape(run({ enabledModules: ["revops"] }));
    expect(got).toEqual(shape(visibleSections([], MENU)).filter((s) => s.id !== "gtm"));
  });

  it("treats the pre-rename /audit-log restriction as /audit", () => {
    expect(hrefs(run({ roleRestrictions: ["/audit-log"] }))).not.toContain("/audit");
  });
});

describe("resolution precedence", () => {
  it("drops items of a module that is off, and a section left empty", () => {
    const s = run({ enabledModules: ["revops"] });
    expect(hrefs(s)).not.toContain("/gtm/plays");
    expect(s.map((x) => x.id)).not.toContain("gtm");
  });

  it("drops items above the user's role", () => {
    const registry = { ...NAV_REGISTRY, items: NAV_REGISTRY.items.map((i) => (i.href === "/audit" ? { ...i, minRole: "admin" as const } : i)) };
    expect(hrefs(run({ registry, role: "manager" }))).not.toContain("/audit");
    expect(hrefs(run({ registry, role: "admin" }))).toContain("/audit");
  });

  it("fails closed on an unknown role", () => {
    expect(run({ role: "intern" })).toEqual([]);
  });

  it("applies the type layout: section order, item order, hidden items, renamed sections", () => {
    const s = run({
      typeLayout: {
        sections: [
          { id: "billing", label: "Money", items: ["rev-rec", "subscriptions"] },
          { id: "insights", items: ["forecast", "pipeline"] },
        ],
        hidden: ["products", "settings"],
      },
    });
    expect(s.slice(0, 2).map((x) => x.id)).toEqual(["billing", "insights"]);
    expect(s[0].label).toBe("Money");
    expect(s[0].items.map((i) => i.href)).toEqual(["/rev-rec", "/subscriptions"]);
    expect(s[1].items.slice(0, 2).map((i) => i.href)).toEqual(["/forecast", "/pipeline"]);
    expect(hrefs(s)).not.toContain("/products");
    expect(s.find((x) => x.id === "admin")?.items.map((i) => i.href)).toEqual(["/audit", "/help"]);
  });

  it("lets a type layout move an item into another section", () => {
    const s = run({ typeLayout: { sections: [{ id: "dashboards", items: ["dashboards", "reports", "forecast"] }] } });
    expect(s.find((x) => x.id === "dashboards")?.items.map((i) => i.href)).toEqual(["/dashboards", "/reports", "/forecast"]);
    expect(s.find((x) => x.id === "insights")?.items.map((i) => i.href)).not.toContain("/forecast");
  });

  it("appends registry items the type layout does not mention to their default section", () => {
    const s = run({ typeLayout: { sections: [{ id: "insights", items: ["forecast"] }] } });
    const insights = s.find((x) => x.id === "insights")!;
    expect(insights.items[0].href).toBe("/forecast");
    expect(insights.items.map((i) => i.href)).toContain("/pipeline");
    expect(hrefs(s).sort()).toEqual(hrefs(run()).sort());
  });

  it("applies user overrides last: they hide or reorder, and an unmentioned item stays", () => {
    const s = run({ userOverrides: { hidden: ["funnel"], sectionOrder: ["admin", "insights"], itemOrder: { insights: ["goals", "team"] } } });
    expect(s.slice(0, 2).map((x) => x.id)).toEqual(["admin", "insights"]);
    const insights = s.find((x) => x.id === "insights")!;
    expect(insights.items.slice(0, 2).map((i) => i.href)).toEqual(["/goals", "/team"]);
    expect(insights.items.map((i) => i.href)).not.toContain("/funnel");
    expect(insights.items.map((i) => i.href)).toContain("/pipeline");
  });

  it("never lets user overrides or the type layout reveal a restricted, role-hidden or module-off item", () => {
    const s = run({
      enabledModules: ["revops"],
      role: "viewer",
      roleRestrictions: ["/settings"],
      typeLayout: { sections: [{ id: "admin", items: ["settings", "audit"] }, { id: "gtm", items: ["gtm-plays"] }] },
      userOverrides: { itemOrder: { admin: ["settings", "audit"], gtm: ["gtm-plays"] }, sectionOrder: ["gtm", "admin"] },
    });
    expect(hrefs(s)).not.toContain("/settings");
    expect(hrefs(s)).not.toContain("/gtm/plays");
    expect(hrefs(s)).toContain("/audit");
  });

  it("ignores ids that are not in the registry", () => {
    const s = run({ typeLayout: { sections: [{ id: "ghost", items: ["nope"] }], hidden: ["nope"] }, userOverrides: { hidden: ["nope"], itemOrder: { ghost: ["nope"] } } });
    expect(shape(s)).toEqual(shape(run()));
  });
});

describe("path access (server-side enforcement)", () => {
  const access = (pathname: string, over: Partial<ResolveInput> = {}) => checkPathAccess({ ...base, ...over, pathname });

  it("redirects a role-restricted page, including pages beneath it", () => {
    expect(access("/settings", { role: "viewer", roleRestrictions: ["/settings"] })).toEqual({ allowed: false, reason: "role", redirectTo: "/?notice=restricted" });
    expect(access("/recipes/abc", { role: "viewer", roleRestrictions: ["/recipes"] })).toMatchObject({ allowed: false, reason: "role" });
  });

  it("redirects a page of a module that is off, even one the registry does not list", () => {
    expect(access("/gtm/plays", { enabledModules: ["revops"] })).toEqual({ allowed: false, reason: "module", redirectTo: "/?notice=module-disabled" });
    expect(access("/gtm/signals/x", { enabledModules: ["revops"] })).toMatchObject({ allowed: false, reason: "module" });
    expect(access("/quoting", { enabledModules: ["revops"] })).toMatchObject({ allowed: false, reason: "module" });
  });

  it("allows open pages, unlisted pages and the landing redirect target", () => {
    expect(access("/pipeline")).toEqual({ allowed: true });
    expect(access("/onboarding")).toEqual({ allowed: true });
    expect(access("/gtm/plays", { role: "viewer", roleRestrictions: ["/settings"] })).toEqual({ allowed: true });
    expect(access(null as unknown as string)).toEqual({ allowed: true });
  });

  it("does not treat a lookalike prefix as a match", () => {
    expect(access("/settingsx", { role: "viewer", roleRestrictions: ["/settings"] })).toEqual({ allowed: true });
  });
});

describe("landing page", () => {
  const land = (over: Partial<Parameters<typeof pickLanding>[0]> = {}) => pickLanding({ ...base, landing: undefined, ...over });

  it("defaults to the pipeline, as today", () => {
    expect(land()).toBe("/pipeline");
  });
  it("uses the user type's landing page when the user may open it", () => {
    expect(land({ landing: "/forecast" })).toBe("/forecast");
  });
  it("falls back when the landing page is restricted or its module is off", () => {
    expect(land({ landing: "/gtm/plays", enabledModules: ["revops"] })).toBe("/pipeline");
    expect(land({ landing: "/settings", role: "viewer", roleRestrictions: ["/settings"] })).toBe("/pipeline");
  });
  it("never lands on a restricted pipeline", () => {
    expect(land({ role: "viewer", roleRestrictions: ["/pipeline"] })).toBe("/revenue-intelligence");
  });
});

describe("quoting entries", () => {
  const on = ["revops", "gtm", "quoting"] as const;
  const access = (pathname: string, over: Partial<ResolveInput> = {}) => checkPathAccess({ ...base, ...over, pathname });

  it("registers the board for viewers and the approval queue for managers, both in the quoting module", () => {
    expect(NAV_REGISTRY.items.find((i) => i.href === "/quoting")).toMatchObject({ id: "quoting", module: "quoting", section: "quoting", minRole: "viewer" });
    expect(NAV_REGISTRY.items.find((i) => i.href === "/quoting/approvals")).toMatchObject({ module: "quoting", section: "quoting", minRole: "manager" });
    expect(NAV_REGISTRY.items.find((i) => i.href === "/quoting/build")).toMatchObject({ id: "quoting-build", label: "Build a quote", module: "quoting", section: "quoting", minRole: "viewer" });
  });

  it("shows nothing for Quoting while the module is off", () => {
    const s = run({ enabledModules: ["revops", "gtm"] });
    expect(hrefs(s).filter((h) => h.startsWith("/quoting"))).toEqual([]);
    expect(s.map((x) => x.id)).not.toContain("quoting");
  });

  it("shows the board and Build a quote to a viewer and adds the approval queue for a manager", () => {
    const quoting = (role: "viewer" | "manager") => hrefs(run({ enabledModules: [...on], role })).filter((h) => h.startsWith("/quoting"));
    expect(quoting("viewer")).toEqual(["/quoting", "/quoting/build"]);
    expect(quoting("manager")).toEqual(["/quoting", "/quoting/build", "/quoting/approvals"]);
    expect(hrefs(run({ enabledModules: [...on], role: "admin" })).filter((h) => h.startsWith("/quoting"))).toEqual(["/quoting", "/quoting/build", "/quoting/pricing", "/quoting/approvals"]);
  });

  it("keeps every other section identical when Quoting is switched on", () => {
    const without = shape(run({ enabledModules: ["revops", "gtm"] }));
    const withQuoting = shape(run({ enabledModules: [...on] })).filter((x) => x.id !== "quoting");
    expect(withQuoting).toEqual(without);
  });

  it("sends a viewer away from the approval queue but lets a manager in", () => {
    expect(access("/quoting/approvals", { enabledModules: [...on], role: "viewer" })).toEqual({ allowed: false, reason: "role", redirectTo: "/?notice=restricted" });
    expect(access("/quoting/approvals", { enabledModules: [...on], role: "manager" })).toEqual({ allowed: true });
    expect(access("/quoting/build", { enabledModules: [...on], role: "viewer" })).toEqual({ allowed: true });
    // products and pricing setup is admin-only, even by direct URL.
    expect(access("/quoting/pricing", { enabledModules: [...on], role: "manager" })).toMatchObject({ allowed: false, reason: "role" });
    expect(access("/quoting/pricing", { enabledModules: [...on], role: "admin" })).toEqual({ allowed: true });
  });
});

describe("section order", () => {
  it("puts Quoting just above Admin, with Admin last", () => {
    const ids = NAV_REGISTRY.sections.map((s) => s.id);
    expect(ids[ids.length - 1]).toBe("admin");
    expect(ids[ids.length - 2]).toBe("quoting");
  });
});
