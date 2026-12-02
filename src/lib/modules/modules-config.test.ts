import { describe, it, expect, vi, beforeEach } from "vitest";

const store = new Map<string, { orgConfig: Record<string, unknown> | null }>();
const logAuditEventMock = vi.fn();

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
    update: () => ({
      set: (values: { orgConfig: Record<string, unknown> }) => ({
        where: async (orgId: string) => {
          store.set(orgId, { orgConfig: values.orgConfig });
        },
      }),
    }),
    select: () => ({
      from: () => ({ where: () => ({ orderBy: () => ({ limit: async () => [] }) }) }),
    }),
    insert: () => ({ values: async () => undefined }),
  },
  schema: {
    organizations: { id: "id", _name: "organizations" },
    orgConfigRevisions: { orgId: "org_id", sectionKey: "section_key", version: "version" },
  },
}));

const seedQuotingForOrgMock = vi.fn(async (_orgId: string) => undefined);
vi.mock("@/lib/quoting/seed", () => ({ seedQuotingForOrg: seedQuotingForOrgMock }));

vi.mock("@/lib/audit", () => ({
  logAuditEvent: logAuditEventMock,
  AUDIT_ACTIONS: { SETTINGS_UPDATE: "settings.update" },
}));

const { CONFIG_REGISTRY, getOrgConfigSection } = await import("@/lib/config/registry");
const { writeValidatedConfigSection } = await import("@/lib/config/write-section");

const ctxFor = (orgId: string) => ({
  orgId,
  userId: `user-${orgId}`,
  hubId: `hub-${orgId}`,
  role: "admin" as const,
  ownerHubspotId: null,
});

const DEFAULT_MODULES = { enabled: { revops: true, gtm: false, quoting: false }, quotingPricing: false, quotingPriceBook: false };

beforeEach(() => {
  store.clear();
  logAuditEventMock.mockReset();
  seedQuotingForOrgMock.mockReset();
});

describe("modules section: backward-compat guard", () => {
  it("registers modules as an admin-only nested section", () => {
    expect(CONFIG_REGISTRY).toHaveProperty("modules");
    expect(CONFIG_REGISTRY.modules.adminOnly).toBe(true);
  });

  it("an org with no modules key resolves to revops on, gtm off, quoting off", async () => {
    store.set("org-a", { orgConfig: { arrConfig: { methodology: "hs_arr" } } });
    expect(await getOrgConfigSection("org-a", "modules")).toEqual(DEFAULT_MODULES);
  });

  it("an org with a null orgConfig resolves to the same defaults", async () => {
    store.set("org-a", { orgConfig: null });
    expect(await getOrgConfigSection("org-a", "modules")).toEqual(DEFAULT_MODULES);
  });

  it("a stored value that is all off resolves to the defaults rather than locking everything", async () => {
    store.set("org-a", { orgConfig: { modules: { enabled: { revops: false, gtm: false, quoting: false } } } });
    expect(await getOrgConfigSection("org-a", "modules")).toEqual(DEFAULT_MODULES);
  });
});

describe("modules section: config round-trip guard", () => {
  it("a written value reads back unchanged and leaves sibling sections alone", async () => {
    store.set("org-a", { orgConfig: { arrConfig: { methodology: "hs_arr" } } });
    const result = await writeValidatedConfigSection({
      ctx: ctxFor("org-a"),
      key: "modules",
      partial: { enabled: { revops: true, gtm: true, quoting: true }, quotingPricing: true },
    });
    expect(result.ok).toBe(true);
    expect(await getOrgConfigSection("org-a", "modules")).toEqual({
      enabled: { revops: true, gtm: true, quoting: true },
      quotingPricing: true,
      quotingPriceBook: false,
    });
    expect(store.get("org-a")!.orgConfig!.arrConfig).toEqual({ methodology: "hs_arr" });
  });
});

describe("modules section: validation guard", () => {
  it("rejects turning every module off and persists nothing", async () => {
    const result = await writeValidatedConfigSection({
      ctx: ctxFor("org-a"),
      key: "modules",
      partial: { enabled: { revops: false, gtm: false, quoting: false } },
    });
    expect(result.ok).toBe(false);
    expect(store.has("org-a")).toBe(false);
    expect(logAuditEventMock).not.toHaveBeenCalled();
  });

  it("rejects an unknown module key", async () => {
    const result = await writeValidatedConfigSection({
      ctx: ctxFor("org-a"),
      key: "modules",
      partial: { enabled: { revops: true, gtm: false, quoting: false, billing: true } },
    });
    expect(result.ok).toBe(false);
  });

  it("allows turning revops off when another module stays on", async () => {
    const result = await writeValidatedConfigSection({
      ctx: ctxFor("org-a"),
      key: "modules",
      partial: { enabled: { revops: false, gtm: true, quoting: false } },
    });
    expect(result.ok).toBe(true);
  });
});

describe("modules section: audit guard", () => {
  it("writes one settings audit event carrying the before and after values", async () => {
    await writeValidatedConfigSection({
      ctx: ctxFor("org-a"),
      key: "modules",
      partial: { enabled: { revops: true, gtm: true, quoting: false } },
    });
    expect(logAuditEventMock).toHaveBeenCalledTimes(1);
    const event = logAuditEventMock.mock.calls[0][0];
    expect(event.orgId).toBe("org-a");
    expect(event.action).toBe("settings.update");
    expect(event.changes.modules.before).toEqual(DEFAULT_MODULES);
    expect(event.changes.modules.after.enabled.gtm).toBe(true);
  });
});

describe("modules section: tenant isolation", () => {
  it("enabling gtm for org A does not change org B", async () => {
    store.set("org-a", { orgConfig: {} });
    store.set("org-b", { orgConfig: {} });
    await writeValidatedConfigSection({
      ctx: ctxFor("org-a"),
      key: "modules",
      partial: { enabled: { revops: true, gtm: true, quoting: false } },
    });
    expect((await getOrgConfigSection("org-a", "modules")).enabled.gtm).toBe(true);
    expect(await getOrgConfigSection("org-b", "modules")).toEqual(DEFAULT_MODULES);
    expect(store.get("org-b")!.orgConfig).toEqual({});
  });
});

describe("modules section: Quoting seed hook", () => {
  const enable = (orgId: string, quoting: boolean, gtm = false) =>
    writeValidatedConfigSection({ ctx: ctxFor(orgId), key: "modules", partial: { enabled: { revops: true, gtm, quoting } } });

  it("seeds the org when Quoting goes from off to on", async () => {
    store.set("org-a", { orgConfig: {} });
    expect((await enable("org-a", true)).ok).toBe(true);
    expect(seedQuotingForOrgMock).toHaveBeenCalledExactlyOnceWith("org-a");
  });

  it("does not seed when Quoting stays off or was already on", async () => {
    store.set("org-a", { orgConfig: {} });
    await enable("org-a", false, true);
    store.set("org-b", { orgConfig: { modules: { enabled: { revops: true, gtm: false, quoting: true } } } });
    await enable("org-b", true, true);
    expect(seedQuotingForOrgMock).not.toHaveBeenCalled();
  });

  it("a seed failure throws and leaves Quoting off", async () => {
    store.set("org-a", { orgConfig: {} });
    seedQuotingForOrgMock.mockRejectedValueOnce(new Error("seed failed"));
    await expect(enable("org-a", true)).rejects.toThrow("seed failed");
    expect((await getOrgConfigSection("org-a", "modules")).enabled.quoting).toBe(false);
    expect(logAuditEventMock).not.toHaveBeenCalled();
  });
});
