import { describe, it, expect, vi, beforeEach } from "vitest";

const store = new Map<string, { orgConfig: Record<string, unknown> | null }>();
const redirectMock = vi.fn((url: string) => {
  throw new Error(`NEXT_REDIRECT:${url}`);
});
const withTenantMock = vi.fn();

vi.mock("drizzle-orm", async (orig) => ({
  ...(await orig<typeof import("drizzle-orm")>()),
  eq: (_col: unknown, value: unknown) => value,
}));
vi.mock("@/lib/db", () => ({
  db: {
    query: {
      organizations: {
        findFirst: vi.fn(async ({ where }: { where: string }) => store.get(where) ?? null),
      },
    },
  },
  schema: { organizations: { id: "id" } },
}));
vi.mock("next/navigation", () => ({ redirect: redirectMock }));
vi.mock("@/lib/auth/with-tenant", () => ({ withTenant: withTenantMock }));

const { getEnabledModules, isModuleEnabled, withModule, requireModule } = await import("./guards");
const { MODULE_REGISTRY, MODULE_KEYS } = await import("./registry");

const ctx = (orgId: string) => ({ orgId, userId: "u", hubId: "h", role: "viewer" as const, ownerHubspotId: null });

beforeEach(() => {
  store.clear();
  redirectMock.mockClear();
  withTenantMock.mockReset();
});

describe("module registry", () => {
  it("defines revops, gtm and quoting with the route and API prefixes the guards enforce", () => {
    expect([...MODULE_KEYS].sort()).toEqual(["gtm", "quoting", "revops"]);
    expect(MODULE_REGISTRY.gtm.routePrefixes).toEqual(["/gtm"]);
    expect(MODULE_REGISTRY.gtm.apiPrefixes).toEqual(["/api/gtm"]);
    expect(MODULE_REGISTRY.quoting.routePrefixes).toEqual(["/quoting"]);
    expect(MODULE_REGISTRY.quoting.apiPrefixes).toEqual(["/api/quoting"]);
    expect(MODULE_REGISTRY.quoting.subCapabilities).toEqual(["pricing"]);
  });
});

describe("getEnabledModules", () => {
  it("returns only revops for an org with no stored modules", async () => {
    store.set("org-a", { orgConfig: {} });
    expect(await getEnabledModules("org-a")).toEqual(["revops"]);
  });

  it("returns the enabled modules from the stored section", async () => {
    store.set("org-a", { orgConfig: { modules: { enabled: { revops: true, gtm: true, quoting: false } } } });
    expect(await getEnabledModules("org-a")).toEqual(["revops", "gtm"]);
  });

  it("does not leak one org's modules into another", async () => {
    store.set("org-a", { orgConfig: { modules: { enabled: { revops: true, gtm: true, quoting: false } } } });
    store.set("org-b", { orgConfig: {} });
    expect(await isModuleEnabled("org-b", "gtm")).toBe(false);
    expect(await isModuleEnabled("org-a", "gtm")).toBe(true);
  });
});

describe("withModule", () => {
  it("returns a 404 response when the module is off", async () => {
    store.set("org-a", { orgConfig: {} });
    const res = await withModule(ctx("org-a"), "gtm");
    expect(res).not.toBeNull();
    expect(res!.status).toBe(404);
    expect(await res!.json()).toEqual({ error: "The gtm module is not enabled for this organization" });
  });

  it("returns null when the module is on", async () => {
    store.set("org-a", { orgConfig: { modules: { enabled: { revops: true, gtm: true, quoting: false } } } });
    expect(await withModule(ctx("org-a"), "gtm")).toBeNull();
  });

  it("is scoped to the caller's org", async () => {
    store.set("org-a", { orgConfig: { modules: { enabled: { revops: true, gtm: true, quoting: false } } } });
    store.set("org-b", { orgConfig: {} });
    expect(await withModule(ctx("org-b"), "gtm")).not.toBeNull();
  });
});

describe("requireModule", () => {
  it("redirects to the home page with a notice when the module is off", async () => {
    store.set("org-a", { orgConfig: {} });
    withTenantMock.mockResolvedValue(ctx("org-a"));
    await expect(requireModule("gtm")).rejects.toThrow("NEXT_REDIRECT:/?notice=module-disabled");
  });

  it("returns normally when the module is on", async () => {
    store.set("org-a", { orgConfig: { modules: { enabled: { revops: true, gtm: true, quoting: false } } } });
    withTenantMock.mockResolvedValue(ctx("org-a"));
    await expect(requireModule("gtm")).resolves.toBeUndefined();
    expect(redirectMock).not.toHaveBeenCalled();
  });
});
