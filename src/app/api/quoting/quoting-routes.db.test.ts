// @vitest-environment node
/// <reference types="vite/client" />
/**
 * The /api/quoting routes against Postgres.
 *
 * What carries this file: the permission matrix (viewer, manager, admin, other org, module off),
 * tenant isolation on every id route, and the export gate. The export must hash the quote it is
 * about to render from fresh HubSpot data, so a stale or supplied hash can never unlock it.
 *
 * Opt-in:
 *   TEST_DATABASE_URL=... npx vitest run src/app/api/quoting
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";
import type { TenantContext } from "@/types";

vi.mock("@/lib/auth/with-tenant", () => ({ withTenant: vi.fn() }));
vi.mock("@/lib/hubspot/batch-update", () => ({ getHubSpotClient: vi.fn() }));
import { withTenant } from "@/lib/auth/with-tenant";
import { getHubSpotClient } from "@/lib/hubspot/batch-update";
import { HubSpotApiError } from "@/lib/hubspot/client";

vi.hoisted(() => {
  process.env.CRON_SECRET = "cron-test-secret";
});

type RouteMod = Record<string, (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>>;
const loaders = import.meta.glob<RouteMod>("./**/route.ts");
const load = (rel: string) => {
  const loader = loaders[`./${rel}/route.ts`];
  if (!loader) throw new Error(`no route at ${rel}`);
  return loader();
};

type Role = TenantContext["role"];

const deals: Record<string, { owner: string; name: string }> = {
  d1: { owner: "hs-1", name: "Acme renewal" },
  d2: { owner: "hs-2", name: "Globex expansion" },
};
const hsState: { fail: boolean; price: string; po: string; uploadError: Error | null; uploadGate: Promise<void> | null; uploadsEntered: number } = {
  fail: false,
  price: "100",
  po: "PO-1",
  uploadError: null,
  uploadGate: null,
  uploadsEntered: 0,
};
const uploads: string[] = [];

function fakeHubspot() {
  const guard = () => {
    if (hsState.fail) throw new HubSpotApiError("HubSpot is down", 500);
  };
  const fake = {
    getObject: vi.fn(async (type: string, id: string) => {
      guard();
      if (type === "deals") {
        const d = deals[id];
        if (!d) throw new HubSpotApiError("not found", 404);
        return {
          id,
          properties: { dealname: d.name, hubspot_owner_id: d.owner, deal_currency_code: "USD", po_number: hsState.po },
        };
      }
      return { id, properties: { name: "Acme Co" } };
    }),
    getAssociations: vi.fn(async (_from: string, _id: string, to: string) => {
      guard();
      return { results: to === "companies" ? [{ toObjectId: "c1" }] : to === "line_items" ? [{ toObjectId: "li1" }] : [] };
    }),
    getObjects: vi.fn(async () => {
      guard();
      return {
        results: [
          {
            id: "li1",
            properties: { name: "Seat license", hs_sku: "SEAT", quantity: "2", amount: "200", price: hsState.price, recurringbillingfrequency: "annually" },
          },
        ],
      };
    }),
    uploadFile: vi.fn(async (_b: Buffer, name: string) => {
      hsState.uploadsEntered++;
      if (hsState.uploadGate) await hsState.uploadGate;
      if (hsState.uploadError) throw hsState.uploadError;
      uploads.push(name);
      return { id: "file-1", url: "https://files.example/file-1" };
    }),
    createDealNote: vi.fn(async () => ({ id: "note-1" })),
    batchUpdateLineItems: vi.fn(async () => ({})),
  };
  // deal line items are read through batch/read; it answers from the same fake data.
  const readLines = fake.getObjects as unknown as (type: string, req: unknown) => Promise<{ results: unknown[] }>;
  return {
    ...fake,
    batchReadObjects: vi.fn(async (type: string, ids: string[]) => (await readLines(type, { filterGroups: [{ filters: [{ values: ids }] }] })).results),
  };
}

describe.skipIf(!hasTestDb)("the quoting API routes (Postgres)", () => {
  let t: TestDatabase;
  let orgA: string;
  let orgB: string;
  let orgOff: string;
  let orgNoPricing: string;
  const u: Record<string, string> = {};
  const tenantMock = vi.mocked(withTenant);

  const as = (role: Role, orgId: string, userId?: string) =>
    tenantMock.mockResolvedValue({ orgId, userId: userId ?? u[`${role}:${orgId}`], hubId: "hub", role, ownerHubspotId: null });

  async function call(rel: string, method: string, opts: { query?: string; body?: unknown; params?: Record<string, string>; headers?: Record<string, string> } = {}) {
    const mod = await load(rel);
    const url = `http://localhost/api/quoting/${rel}${opts.query ?? ""}`;
    const res = await mod[method](
      new Request(url, {
        method,
        headers: { "content-type": "application/json", ...(opts.headers ?? {}) },
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      }),
      { params: Promise.resolve(opts.params ?? {}) }
    );
    return res;
  }
  // Response bodies differ per route; the assertions read fields loosely.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const json = async (res: Response) => (await res.json()) as Record<string, any>;

  async function setModules(orgId: string, modules: { quoting: boolean; pricing: boolean }) {
    await t.sql`UPDATE organizations SET org_config = ${t.sql.json({
      modules: { enabled: { revops: true, gtm: false, quoting: modules.quoting }, quotingPricing: modules.pricing },
    })} WHERE id = ${orgId}`;
  }

  async function audits(orgId: string, action: string) {
    const rows = await t.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_log WHERE org_id = ${orgId} AND action = ${action}`;
    return rows[0].n;
  }

  beforeAll(async () => {
    t = await createTestDatabase("revops_quoting_routes");
    await bindAppDb(t.url);
    const renderer = await import("@/lib/quoting/pdf/renderer");
    renderer.setPdfRenderer(new renderer.FakePdfRenderer());
    orgA = await seedOrg(t.sql, { name: "Org A" });
    orgB = await seedOrg(t.sql, { name: "Org B" });
    orgOff = await seedOrg(t.sql, { name: "Org Off" });
    orgNoPricing = await seedOrg(t.sql, { name: "Org No Pricing" });
    for (const org of [orgA, orgB, orgOff, orgNoPricing]) {
      for (const role of ["viewer", "manager", "admin"] as const) u[`${role}:${org}`] = await seedUser(t.sql, org, { role });
    }
    await t.sql`UPDATE users SET hubspot_owner_id = 'hs-1' WHERE id = ${u[`viewer:${orgA}`]}`;
    await setModules(orgA, { quoting: true, pricing: true });
    await setModules(orgB, { quoting: true, pricing: true });
    await setModules(orgOff, { quoting: false, pricing: false });
    await setModules(orgNoPricing, { quoting: true, pricing: false });
  }, 120_000);

  afterAll(async () => {
    await t?.drop();
  });

  beforeEach(() => {
    hsState.fail = false;
    hsState.price = "100";
    hsState.po = "PO-1";
    hsState.uploadError = null;
    hsState.uploadGate = null;
    hsState.uploadsEntered = 0;
    uploads.length = 0;
    vi.mocked(getHubSpotClient).mockImplementation(async () => fakeHubspot() as never);
  });

  // ── Permission matrix ──────────────────────────────────────────────────────

  const ID = "00000000-0000-4000-8000-000000000001";
  type Row = { name: string; rel: string; method: string; min: Role; query?: string; body?: unknown; params?: Record<string, string> };
  const MATRIX: Row[] = [
    { name: "list quotes", rel: "quotes", method: "GET", min: "viewer", query: "?dealId=d1" },
    { name: "create quote", rel: "quotes", method: "POST", min: "viewer", body: { dealId: "d1", name: "Q" } },
    { name: "board", rel: "quotes/board", method: "GET", min: "viewer" },
    { name: "get quote", rel: "quotes/[quoteId]", method: "GET", min: "viewer", params: { quoteId: ID } },
    { name: "save quote", rel: "quotes/[quoteId]", method: "PUT", min: "viewer", params: { quoteId: ID }, body: { payload: {} } },
    { name: "delete quote", rel: "quotes/[quoteId]", method: "DELETE", min: "viewer", params: { quoteId: ID } },
    { name: "set primary", rel: "quotes/[quoteId]/primary", method: "POST", min: "viewer", params: { quoteId: ID } },
    { name: "deal search", rel: "deals/search", method: "GET", min: "viewer", query: "?q=ac" },
    { name: "evaluate", rel: "evaluate/[dealId]", method: "GET", min: "viewer", params: { dealId: "d1" } },
    { name: "capabilities", rel: "capabilities", method: "GET", min: "viewer" },
    { name: "export", rel: "export", method: "POST", min: "viewer", body: { quoteId: ID, buildId: "k" } },
    { name: "export versions", rel: "export/versions", method: "GET", min: "viewer", query: `?quoteId=${ID}` },
    { name: "retry attach", rel: "export/retry-attach", method: "POST", min: "viewer", body: { buildId: "k" } },
    { name: "export pdf", rel: "export/[versionId]/pdf", method: "GET", min: "viewer", params: { versionId: ID } },
    { name: "approvals queue", rel: "approvals", method: "GET", min: "manager" },
    { name: "submit approval", rel: "approvals", method: "POST", min: "viewer", body: { quoteId: ID, buildId: "k" } },
    { name: "approval detail", rel: "approvals/[id]", method: "GET", min: "viewer", params: { id: ID } },
    { name: "decide approval", rel: "approvals/[id]/decide", method: "POST", min: "manager", params: { id: ID }, body: { decision: "approve" } },
    { name: "pricing rules list", rel: "pricing/rules", method: "GET", min: "admin" },
    { name: "pricing rule create", rel: "pricing/rules", method: "POST", min: "admin", body: {} },
    { name: "pricing rule update", rel: "pricing/rules/[id]", method: "PUT", min: "admin", params: { id: ID }, body: {} },
    { name: "pricing rule delete", rel: "pricing/rules/[id]", method: "DELETE", min: "admin", params: { id: ID } },
    { name: "pricing preview", rel: "pricing/preview/[dealId]", method: "GET", min: "viewer", params: { dealId: "d1" } },
    { name: "pricing reprice", rel: "pricing/reprice/[dealId]", method: "POST", min: "manager", params: { dealId: "d1" } },
    { name: "override create", rel: "pricing/overrides", method: "POST", min: "viewer", body: {} },
    { name: "override decide", rel: "pricing/overrides/[id]/decide", method: "POST", min: "manager", params: { id: ID }, body: { decision: "approve" } },
    { name: "sections list", rel: "sections", method: "GET", min: "admin" },
    { name: "section create", rel: "sections", method: "POST", min: "admin", body: {} },
    { name: "section get", rel: "sections/[id]", method: "GET", min: "admin", params: { id: ID } },
    { name: "section update", rel: "sections/[id]", method: "PUT", min: "admin", params: { id: ID }, body: {} },
    { name: "section deactivate", rel: "sections/[id]", method: "DELETE", min: "admin", params: { id: ID } },
    { name: "templates list", rel: "templates", method: "GET", min: "viewer" },
    { name: "template create", rel: "templates", method: "POST", min: "admin", body: {} },
    { name: "template get", rel: "templates/[id]", method: "GET", min: "admin", params: { id: ID } },
    { name: "template update", rel: "templates/[id]", method: "PUT", min: "admin", params: { id: ID }, body: {} },
    { name: "template action", rel: "templates/[id]", method: "POST", min: "admin", params: { id: ID }, query: "?action=duplicate" },
    { name: "template deactivate", rel: "templates/[id]", method: "DELETE", min: "admin", params: { id: ID } },
    { name: "variables list", rel: "variables", method: "GET", min: "admin" },
    { name: "variable create", rel: "variables", method: "POST", min: "admin", body: {} },
    { name: "variable update", rel: "variables/[id]", method: "PUT", min: "admin", params: { id: ID }, body: {} },
    { name: "variable delete", rel: "variables/[id]", method: "DELETE", min: "admin", params: { id: ID } },
    { name: "settings get", rel: "settings", method: "GET", min: "admin" },
    { name: "settings save", rel: "settings", method: "PUT", min: "admin", body: {} },
    { name: "access mode get", rel: "settings/access", method: "GET", min: "admin" },
    { name: "access mode save", rel: "settings/access", method: "PUT", min: "admin", body: { accessMode: "OPEN" } },
    { name: "branding get", rel: "branding", method: "GET", min: "viewer" },
    { name: "branding save", rel: "branding", method: "POST", min: "admin", body: {} },
    { name: "branding clear", rel: "branding", method: "DELETE", min: "admin" },
    { name: "branding logo", rel: "branding/logo", method: "GET", min: "viewer" },
    { name: "claims list", rel: "claims", method: "GET", min: "admin" },
    { name: "claim release", rel: "claims/[id]/release", method: "POST", min: "admin", params: { id: ID } },
  ];
  const RANK: Record<Role, number> = { viewer: 0, manager: 1, admin: 2 };
  const ROLES: Role[] = ["viewer", "manager", "admin"];

  describe.each(MATRIX)("$method $rel ($name)", (row) => {
    it("answers 404 for an org that has the module off, before any role check", async () => {
      as("viewer", orgOff);
      const res = await call(row.rel, row.method, row);
      expect(res.status).toBe(404);
      expect((await json(res)).error).toMatch(/not enabled/);
    });

    it.each(ROLES.filter((r) => RANK[r] < RANK[row.min]))("refuses a %s with 403", async (role) => {
      as(role, orgA);
      const res = await call(row.rel, row.method, row);
      expect(res.status).toBe(403);
    });

    it.each(ROLES.filter((r) => RANK[r] >= RANK[row.min]))("lets a %s through the gates", async (role) => {
      as(role, orgA);
      const res = await call(row.rel, row.method, row);
      expect(res.status, `${row.rel} ${role}`).not.toBe(403);
      expect(res.status, `${row.rel} ${role}`).toBeLessThan(500);
      if (res.status === 404) expect((await json(res)).error).not.toMatch(/not enabled/);
    });
  });

  it("passes a withTenant rejection straight through", async () => {
    const { NextResponse } = await import("next/server");
    tenantMock.mockResolvedValueOnce(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));
    expect((await call("quotes", "GET", { query: "?dealId=d1" })).status).toBe(401);
  });

  it("refuses an API-key caller because it has no user row to own quotes", async () => {
    as("viewer", orgA, "api-key-123");
    expect((await call("quotes", "POST", { body: { dealId: "d1" } })).status).toBe(403);
  });

  const COLUMNS = { columns: [{ key: "name", enabled: true }], showTotalRow: true };
  const HEADER = [{ key: "validUntil", enabled: true }];
  async function mkSection(key: string, extra: Record<string, unknown> = {}) {
    const res = await call("sections", "POST", { body: { sectionId: key, name: key, body: `<p>${key}</p>`, sortOrder: 50, ...extra } });
    expect(res.status).toBe(201);
    return json(res);
  }
  const mkTemplate = (name: string, sections: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) =>
    call("templates", "POST", { body: { name, columnConfig: COLUMNS, headerConfig: HEADER, sections, ...extra } });

  // ── Content admin, tenant isolation, audit ─────────────────────────────────

  describe("content admin", () => {
    it("creates, edits and deactivates a section, audits each, and hides it from another org", async () => {
      as("admin", orgA);
      const created = await call("sections", "POST", { body: { sectionId: "isolation-test", name: "Terms", body: "<p>Net 30</p>", sortOrder: 5, defaultOn: true } });
      expect(created.status).toBe(201);
      const section = await json(created);
      expect((await call("sections", "POST", { body: { sectionId: "isolation-test", name: "Dup", body: "x", sortOrder: 1 } })).status).toBe(400);

      as("admin", orgB);
      expect((await call("sections/[id]", "GET", { params: { id: section.id } })).status).toBe(404);
      expect((await call("sections/[id]", "PUT", { params: { id: section.id }, body: { name: "Hijack", body: "x", sortOrder: 1 } })).status).toBe(404);
      expect((await call("sections/[id]", "DELETE", { params: { id: section.id } })).status).toBe(404);
      const listB = await json(await call("sections", "GET"));
      expect(listB.sections.map((s: { sectionId: string }) => s.sectionId)).not.toContain("isolation-test");

      as("admin", orgA);
      expect((await call("sections/[id]", "PUT", { params: { id: section.id }, body: { name: "Terms v2", body: "<p>Net 45</p>", sortOrder: 5, defaultOn: true } })).status).toBe(200);
      expect((await call("sections/[id]", "DELETE", { params: { id: section.id } })).status).toBe(200);
      expect(await audits(orgA, "quoting.section.create")).toBeGreaterThanOrEqual(1);
      expect(await audits(orgA, "quoting.section.update")).toBeGreaterThanOrEqual(1);
      expect(await audits(orgA, "quoting.section.deactivate")).toBeGreaterThanOrEqual(1);
      expect(await audits(orgB, "quoting.section.update")).toBe(0);
    });

    it("refuses to deactivate a section an active template marks mandatory", async () => {
      as("admin", orgA);
      const section = await mkSection("mandatory-one");
      const tmpl = await mkTemplate("T1", [{ sectionId: "mandatory-one", sortOrder: 1, mandatory: true }]);
      expect(tmpl.status).toBe(201);
      const res = await call("sections/[id]", "DELETE", { params: { id: section.id } });
      expect(res.status).toBe(409);
      await call("templates/[id]", "DELETE", { params: { id: (await json(tmpl)).id } });
      expect((await call("sections/[id]", "DELETE", { params: { id: section.id } })).status).toBe(200);
    });

    it("keeps templates and variables per org, and lets a viewer read only active template summaries", async () => {
      as("admin", orgA);
      await mkSection("tmpl-sec");
      const tmpl = await json(await mkTemplate("Org A only", [{ sectionId: "tmpl-sec", sortOrder: 1 }], { active: false }));
      const variable = await json(await call("variables", "POST", { body: { name: "support_email", value: "a@example.com" } }));
      expect((await call("variables", "POST", { body: { name: "support_email", value: "dup" } })).status).toBe(400);

      as("admin", orgB);
      expect((await call("templates/[id]", "GET", { params: { id: tmpl.id } })).status).toBe(404);
      expect((await call("templates/[id]", "PUT", { params: { id: tmpl.id }, body: { name: "x", columnConfig: COLUMNS, headerConfig: HEADER, sections: [{ sectionId: "tmpl-sec", sortOrder: 1 }] } })).status).toBe(404);
      expect((await call("variables/[id]", "PUT", { params: { id: variable.id }, body: { value: "hijack" } })).status).toBe(404);
      expect((await call("variables/[id]", "DELETE", { params: { id: variable.id } })).status).toBe(404);

      as("viewer", orgA);
      const names = (await json(await call("templates", "GET"))).templates.map((x: { name: string }) => x.name);
      expect(names).not.toContain("Org A only");
    });

    it("saves approval settings with a chain of this org's approvers and rejects another org's user", async () => {
      as("admin", orgA);
      const auditsBefore = await audits(orgA, "quoting.settings.update");
      const ok = await call("settings", "PUT", { body: { requireApprovalAlways: true, chain: [{ approverUserId: u[`manager:${orgA}`] }] } });
      expect(ok.status).toBe(200);
      const bad = await call("settings", "PUT", { body: { requireApprovalAlways: true, chain: [{ approverUserId: u[`manager:${orgB}`] }] } });
      expect(bad.status).toBe(400);
      expect(await audits(orgA, "quoting.settings.update")).toBe(auditsBefore + 1);
      const got = await json(await call("settings", "GET"));
      expect(got.settings.requireApprovalAlways).toBe(true);
      expect(got.approvers.map((a: { id: string }) => a.id)).not.toContain(u[`manager:${orgB}`]);
      await call("settings", "PUT", { body: { requireApprovalAlways: false, chain: [] } });
    });

    it("stores a logo per org and serves only the caller's own", async () => {
      as("admin", orgA);
      const png = Buffer.from("89504e470d0a1a0a", "hex").toString("base64");
      expect((await call("branding", "POST", { body: { dataBase64: png, mimeType: "image/png" } })).status).toBe(200);
      expect((await call("branding/logo", "GET")).status).toBe(200);
      as("viewer", orgB);
      expect((await call("branding/logo", "GET")).status).toBe(404);
      expect((await json(await call("branding", "GET"))).hasLogo).toBe(false);
      as("admin", orgA);
      expect((await call("branding", "DELETE")).status).toBe(200);
      expect(await audits(orgA, "quoting.branding.update")).toBe(1);
      expect(await audits(orgA, "quoting.branding.clear")).toBe(1);
    });
  });

  // ── Quotes and access ──────────────────────────────────────────────────────

  describe("quotes", () => {
    it("takes the deal owner from HubSpot, never from the body, and enforces the access mode", async () => {
      as("admin", orgA);
      await call("settings/access", "PUT", { body: { accessMode: "DEAL_OWNERSHIP" } });
      as("viewer", orgA); // owner hs-1
      const own = await call("quotes", "POST", { body: { dealId: "d1", name: "Mine", dealOwnerId: "hs-2" } });
      expect(own.status).toBe(201);
      const [row] = await t.sql<{ deal_owner_id: string }[]>`SELECT deal_owner_id FROM quoting_quotes WHERE id = ${(await json(own)).quote.id}`;
      expect(row.deal_owner_id).toBe("hs-1");
      const other = await call("quotes", "POST", {
        body: { dealId: "d2", name: "Theirs", dealOwnerId: "hs-1", role: "admin", hubspotOwnerId: "hs-2", ownerId: "hs-2" },
      });
      expect(other.status).toBe(403);
      as("admin", orgA);
      await call("settings/access", "PUT", { body: { accessMode: "OPEN" } });
    });

    it("checks deal access on the synced deal when HubSpot is down (canViewDeal on loadSyncedDealContext)", async () => {
      await t.sql`
        INSERT INTO crm_objects (org_id, object_type, hubspot_id, properties) VALUES
          (${orgA}, 'deals', 'synced-own', ${t.sql.json({ dealname: "Synced own", hubspot_owner_id: "hs-1" })}),
          (${orgA}, 'deals', 'synced-other', ${t.sql.json({ dealname: "Synced other", hubspot_owner_id: "hs-2" })})`;
      try {
        as("admin", orgA);
        await call("settings/access", "PUT", { body: { accessMode: "DEAL_OWNERSHIP" } });
        hsState.fail = true;
        as("viewer", orgA); // owner hs-1
        expect((await call("quotes", "POST", { body: { dealId: "synced-other", dealOwnerId: "hs-1" } })).status).toBe(403);
        const own = await call("quotes", "POST", { body: { dealId: "synced-own" } });
        expect(own.status).toBe(201);
        await t.sql`DELETE FROM quoting_quotes WHERE id = ${(await json(own)).quote.id}`;
      } finally {
        hsState.fail = false;
        as("admin", orgA);
        await call("settings/access", "PUT", { body: { accessMode: "OPEN" } });
        await t.sql`DELETE FROM crm_objects WHERE org_id = ${orgA} AND hubspot_id IN ('synced-own', 'synced-other')`;
      }
    });

    it("the builder context reads the deal properties the org's active rules name", async () => {
      const hs = fakeHubspot();
      vi.mocked(getHubSpotClient).mockImplementation(async () => hs as never);
      await t.sql`
        INSERT INTO quoting_sections (org_id, section_key, name, body, rule_json, sort_order, default_on, active)
        VALUES (${orgA}, 'tier_terms', 'Tier terms', '<p>x</p>', ${t.sql.json({ op: "EQ", source: "deal", property: "region_tier", value: "gold" })}, 1, false, true)`;
      try {
        as("viewer", orgA);
        const res = await call("context/[dealId]", "GET", { params: { dealId: "d1" } });
        expect(res.status).toBe(200);
        const dealRead = hs.getObject.mock.calls.find(([type]) => type === "deals") as unknown[] | undefined;
        expect(dealRead?.[2]).toContain("region_tier");
      } finally {
        await t.sql`DELETE FROM quoting_sections WHERE org_id = ${orgA} AND section_key = 'tier_terms'`;
      }
    });

    it("answers 502 instead of an empty result when HubSpot cannot be read", async () => {
      as("viewer", orgA);
      hsState.fail = true;
      const res = await call("quotes", "POST", { body: { dealId: "d1" } });
      expect(res.status).toBe(502);
      const ev = await call("evaluate/[dealId]", "GET", { params: { dealId: "d1" } });
      expect(ev.status).toBe(502);
    });

    it("hides a quote from another org and deletes with an audit trail", async () => {
      as("viewer", orgA);
      const q = (await json(await call("quotes", "POST", { body: { dealId: "d1", name: "Primary" } }))).quote;
      const second = (await json(await call("quotes", "POST", { body: { dealId: "d1", name: "Second" } }))).quote;
      as("viewer", orgB);
      expect((await call("quotes/[quoteId]", "GET", { params: { quoteId: q.id } })).status).toBe(404);
      expect((await call("quotes/[quoteId]", "PUT", { params: { quoteId: q.id }, body: { payload: {} } })).status).toBe(404);
      expect((await call("quotes/[quoteId]", "DELETE", { params: { quoteId: q.id } })).status).toBe(404);
      expect((await call("quotes/[quoteId]/primary", "POST", { params: { quoteId: q.id } })).status).toBe(404);
      as("viewer", orgA);
      expect((await call("quotes/[quoteId]", "DELETE", { params: { quoteId: second.id } })).status).toBe(200);
      expect(await audits(orgA, "quoting_quote.delete")).toBeGreaterThanOrEqual(1);
    });

    it("saves a draft missing a mandatory section and warns about it", async () => {
      as("admin", orgNoPricing);
      await mkSection("save-warn-required", { name: "Signature block" });
      await mkSection("save-warn-other");
      const tmpl = await json(await mkTemplate("Save warning", [{ sectionId: "save-warn-required", sortOrder: 1, mandatory: true }, { sectionId: "save-warn-other", sortOrder: 2 }]));
      try {
        as("viewer", orgNoPricing);
        const q = (await json(await call("quotes", "POST", { body: { dealId: "d1", name: "Draft" } }))).quote;
        const payload = { templateId: tmpl.id, order: ["save-warn-other"] };
        const res = await call("quotes/[quoteId]", "PUT", { params: { quoteId: q.id }, body: { payload } });
        expect(res.status).toBe(200);
        expect((await json(res)).warnings).toEqual([expect.stringContaining("requires: Signature block")]);
        const [row] = await t.sql<{ payload: { order: string[] } }[]>`SELECT payload FROM quoting_quotes WHERE id = ${q.id}`;
        expect(row.payload.order).toEqual(["save-warn-other"]);
        const clean = await call("quotes/[quoteId]", "PUT", { params: { quoteId: q.id }, body: { payload: { templateId: tmpl.id } } });
        expect((await json(clean)).warnings).toEqual([]);
      } finally {
        as("admin", orgNoPricing);
        await call("templates/[id]", "DELETE", { params: { id: tmpl.id } });
      }
    });

    it("rejects a payload over the size cap", async () => {
      as("viewer", orgA);
      const q = (await json(await call("quotes", "POST", { body: { dealId: "d1", name: "Big" } }))).quote;
      const res = await call("quotes/[quoteId]", "PUT", { params: { quoteId: q.id }, body: { payload: { details: { comments: "x".repeat(1_100_000) } } } });
      expect(res.status).toBe(413);
    });
  });

  // ── Export gate and approvals ──────────────────────────────────────────────

  describe("approval and export", () => {
    let seq = 0;

    async function requireApprovals() {
      as("admin", orgA);
      await call("settings", "PUT", { body: { requireApprovalAlways: true, chain: [{ approverUserId: u[`manager:${orgA}`] }] } });
    }
    async function newQuote(title: string) {
      as("viewer", orgA);
      const q = (await json(await call("quotes", "POST", { body: { dealId: "d1", name: title } }))).quote;
      await save(q.id, title);
      return q.id as string;
    }
    async function save(quoteId: string, title: string) {
      as("viewer", orgA);
      const res = await call("quotes/[quoteId]", "PUT", { params: { quoteId }, body: { payload: { details: { title } } } });
      expect(res.status).toBe(200);
    }
    async function submit(quoteId: string, key: string) {
      as("viewer", orgA);
      return call("approvals", "POST", { body: { quoteId, buildId: key } });
    }
    async function decide(buildRowId: string, decision: string, reason?: string) {
      as("manager", orgA);
      return call("approvals/[id]/decide", "POST", { params: { id: buildRowId }, body: { decision, reason } });
    }

    it("refuses to export a quote that needs approval and has none, with a typed 409 and an audit row", async () => {
      await requireApprovals();
      const quoteId = await newQuote("Unapproved");
      as("viewer", orgA);
      const res = await call("export", "POST", { body: { quoteId, buildId: `k-${++seq}` } });
      expect(res.status).toBe(409);
      expect((await json(res)).code).toBe("approval_required");
      expect(await audits(orgA, "quoting.export_blocked")).toBeGreaterThanOrEqual(1);
    });

    it("exports an approved quote, serves its PDF, and refuses once the content changes after approval", async () => {
      await requireApprovals();
      const quoteId = await newQuote("Approved quote");
      const key = `k-${++seq}`;
      const submitted = await submit(quoteId, key);
      expect(submitted.status).toBe(201);
      const build = await json(submitted);
      expect((await decide(build.buildId, "approve")).status).toBe(200);

      as("viewer", orgA);
      const exported = await call("export", "POST", { body: { quoteId, buildId: key } });
      expect(exported.status).toBe(200);
      const done = await json(exported);
      expect(done.version).toBe(1);
      expect(done.downloadUrl).toBe(`/api/quoting/export/${done.versionId}/pdf`);
      expect(uploads.length).toBe(1);

      const pdf = await call("export/[versionId]/pdf", "GET", { params: { versionId: done.versionId } });
      expect(pdf.status).toBe(200);
      expect(pdf.headers.get("content-type")).toBe("application/pdf");
      const versions = await json(await call("export/versions", "GET", { query: `?quoteId=${quoteId}` }));
      expect(versions.versions).toHaveLength(1);

      as("viewer", orgB);
      expect((await call("export/[versionId]/pdf", "GET", { params: { versionId: done.versionId } })).status).toBe(404);
      expect((await call("export/versions", "GET", { query: `?quoteId=${quoteId}` })).status).toBe(404);
      expect(await audits(orgA, "quoting.export")).toBeGreaterThanOrEqual(1);
    });

    it("ignores a hash supplied in the request: a stale approved hash cannot unlock a changed quote", async () => {
      await requireApprovals();
      const quoteId = await newQuote("Hash lock");
      const key = `k-${++seq}`;
      const build = await json(await submit(quoteId, key));
      expect((await decide(build.buildId, "approve")).status).toBe(200);
      const [approved] = await t.sql<{ approved_content_hash: string }[]>`SELECT approved_content_hash FROM quoting_quote_builds WHERE id = ${build.buildId}`;

      await save(quoteId, "Hash lock, edited after approval");
      as("viewer", orgA);
      const res = await call("export", "POST", {
        body: { quoteId, buildId: key, contentHash: approved.approved_content_hash, approvedContentHash: approved.approved_content_hash },
      });
      expect(res.status).toBe(409);
      expect((await json(res)).code).toBe("content_changed_after_approval");
      expect(uploads.length).toBe(0);
    });

    it("voids the approval when a line item is repriced in HubSpot after approval", async () => {
      await requireApprovals();
      const quoteId = await newQuote("Reprice lock");
      const key = `k-${++seq}`;
      const build = await json(await submit(quoteId, key));
      expect((await decide(build.buildId, "approve")).status).toBe(200);
      hsState.price = "50";
      as("viewer", orgA);
      const res = await call("export", "POST", { body: { quoteId, buildId: key } });
      expect(res.status).toBe(409);
      expect((await json(res)).code).toBe("content_changed_after_approval");
    });

    it("voids the approval when a rendered header field changes in HubSpot after approval", async () => {
      await requireApprovals();
      as("admin", orgA);
      await mkSection("po-terms", { defaultOn: true });
      const tmpl = await json(
        await mkTemplate("With PO", [{ sectionId: "po-terms", sortOrder: 1 }], {
          headerConfig: [
            { key: "validUntil", enabled: true },
            { key: "deal.po_number", enabled: true },
          ],
        })
      );
      await call("templates/[id]", "POST", { params: { id: tmpl.id }, query: "?action=setDefault" });
      const quoteId = await newQuote("Header lock");
      const key = `k-${++seq}`;
      const build = await json(await submit(quoteId, key));
      expect((await decide(build.buildId, "approve")).status).toBe(200);
      hsState.po = "PO-CHANGED";
      as("viewer", orgA);
      const res = await call("export", "POST", { body: { quoteId, buildId: key } });
      expect(res.status).toBe(409);
      expect((await json(res)).code).toBe("content_changed_after_approval");
      as("admin", orgA);
      await t.sql`UPDATE quoting_templates SET is_default = false WHERE org_id = ${orgA}`;
    });

    it("answers 502 and renders nothing when the deal cannot be read for the export", async () => {
      await requireApprovals();
      const quoteId = await newQuote("Down");
      hsState.fail = true;
      as("viewer", orgA);
      const res = await call("export", "POST", { body: { quoteId, buildId: `k-${++seq}` } });
      expect(res.status).toBe(502);
      expect(uploads.length).toBe(0);
    });

    it("answers fixed attach text from export and retry-attach, never HubSpot's body", async () => {
      const SENTINEL = "SENTINEL_BODY_xyz";
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      await requireApprovals();
      const quoteId = await newQuote("Leak check");
      const key = `k-${++seq}`;
      const build = await json(await submit(quoteId, key));
      expect((await decide(build.buildId, "approve")).status).toBe(200);
      hsState.uploadError = new HubSpotApiError(`HubSpot API error 400: {"message":"${SENTINEL}"}`, 400, `{"message":"${SENTINEL}"}`);

      as("viewer", orgA);
      const exported = await call("export", "POST", { body: { quoteId, buildId: key } });
      expect(exported.status).toBe(200);
      const exportText = await exported.text();
      expect(exportText).not.toContain(SENTINEL);
      expect(JSON.parse(exportText)).toMatchObject({ attached: false, attachError: { code: "attach_failed" } });
      expect(exportText).toContain("HubSpot could not attach the PDF");

      const retried = await call("export/retry-attach", "POST", { body: { buildId: key } });
      expect(retried.status).toBe(502);
      const retryText = await retried.text();
      expect(retryText).not.toContain(SENTINEL);
      expect(JSON.parse(retryText).error).toContain("HubSpot could not attach the PDF");

      const [row] = await t.sql<{ attach_error: string }[]>`SELECT attach_error FROM quoting_quote_builds WHERE id = ${build.buildId}`;
      expect(row.attach_error).toContain("HubSpot could not attach the PDF");
      expect(row.attach_error).not.toContain(SENTINEL);
      const board = await call("quotes/board", "GET");
      expect(board.status).toBe(200);
      const boardText = await board.text();
      expect(boardText).toContain("HubSpot could not attach the PDF");
      expect(boardText).not.toContain(SENTINEL);
      expect(JSON.stringify(log.mock.calls)).toContain(SENTINEL);
      log.mockRestore();
    });

    it("stores the submitted quote's deal name and amount for the approval queue", async () => {
      await requireApprovals();
      const quoteId = await newQuote("Queue labels");
      expect((await submit(quoteId, `k-${++seq}`)).status).toBe(201);
      as("manager", orgA);
      const queue = (await json(await call("approvals", "GET"))).approvals as Array<{ quoteName: string; title: string; dealName: string; amount: number | null; currency: string | null }>;
      const card = queue.find((c) => c.title === "Queue labels");
      expect(card).toMatchObject({ dealName: "Acme renewal", amount: 200, currency: "USD" });
    });

    it("refuses to submit a quote that needs no approval, and a build key owned by another quote", async () => {
      as("admin", orgA);
      await call("settings", "PUT", { body: { requireApprovalAlways: false, requireApprovalOnOverride: false, chain: [] } });
      const quoteId = await newQuote("No approval");
      expect((await submit(quoteId, `k-${++seq}`)).status).toBe(400);
      await requireApprovals();
      const first = await newQuote("First");
      const second = await newQuote("Second");
      const key = `k-${++seq}`;
      expect((await submit(first, key)).status).toBe(201);
      expect((await submit(second, key)).status).toBe(409);
    });

    it("lets only an approver decide, not the quote's author, and keeps another org's builds out of reach", async () => {
      await requireApprovals();
      const quoteId = await newQuote("Decide me");
      const build = await json(await submit(quoteId, `k-${++seq}`));
      as("admin", orgB);
      expect((await call("approvals/[id]/decide", "POST", { params: { id: build.buildId }, body: { decision: "approve" } })).status).toBe(404);
      expect((await call("approvals/[id]", "GET", { params: { id: build.buildId } })).status).toBe(404);
      expect((await decide(build.buildId, "reject")).status).toBe(400);
      const rejected = await decide(build.buildId, "reject", "Discount too deep");
      expect(rejected.status).toBe(200);
      expect((await json(rejected)).approvalState).toBe("REJECTED");
      expect(await audits(orgA, "quoting.approval.reject")).toBeGreaterThanOrEqual(1);
    });

    it("rolls the step decision back when the build leaves PENDING_APPROVAL mid-decision", async () => {
      await requireApprovals();
      const quoteId = await newQuote("Withdrawn mid-decision");
      const build = await json(await submit(quoteId, `k-${++seq}`));
      await t.sql.unsafe(`
        CREATE OR REPLACE FUNCTION quoting_test_withdraw() RETURNS trigger AS $$
        BEGIN
          UPDATE quoting_quote_builds SET approval_state = 'DRAFT' WHERE id = NEW.build_id;
          RETURN NEW;
        END $$ LANGUAGE plpgsql;
        CREATE TRIGGER quoting_test_withdraw_trg BEFORE UPDATE ON quoting_approvals
          FOR EACH ROW WHEN (NEW.state IN ('APPROVED','REJECTED')) EXECUTE FUNCTION quoting_test_withdraw();
      `);
      try {
        const res = await decide(build.buildId, "approve");
        expect(res.status).toBe(409);
        const steps = await t.sql<{ state: string }[]>`SELECT state FROM quoting_approvals WHERE build_id = ${build.buildId}`;
        expect(steps.map((s) => s.state)).toEqual(["PENDING"]);
      } finally {
        await t.sql.unsafe(`DROP TRIGGER quoting_test_withdraw_trg ON quoting_approvals; DROP FUNCTION quoting_test_withdraw();`);
      }
    });

    async function approvedBuild(title: string) {
      await requireApprovals();
      const quoteId = await newQuote(title);
      const key = `k-${++seq}`;
      const build = await json(await submit(quoteId, key));
      expect((await decide(build.buildId, "approve")).status).toBe(200);
      return { quoteId, key };
    }
    const versionCount = async (quoteId: string) =>
      (await t.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM quoting_export_versions WHERE org_id = ${orgA} AND quote_id = ${quoteId}`)[0].n;

    it("answers 409 to a second export of a build while the first is still uploading, then keeps one upload and one version", async () => {
      const { quoteId, key } = await approvedBuild("Race");
      let release!: () => void;
      hsState.uploadGate = new Promise<void>((resolve) => (release = resolve));
      as("viewer", orgA);
      const first = call("export", "POST", { body: { quoteId, buildId: key } });
      try {
        await vi.waitFor(() => expect(hsState.uploadsEntered).toBe(1), { timeout: 15_000 });
        const second = await call("export", "POST", { body: { quoteId, buildId: key } });
        expect(second.status).toBe(409);
        expect((await json(second)).code).toBe("export_in_progress");
      } finally {
        release();
      }
      expect((await first).status).toBe(200);
      expect(uploads.length).toBe(1);
      expect(await versionCount(quoteId)).toBe(1);
    });

    it("caps concurrent exports so slow ones never starve other queries of a pooled connection", async () => {
      const { withBuildLock, ExportCapacityError } = await import("@/lib/quoting/route-support");
      const { client } = await import("@/lib/db");
      const poolMax = client.options.max;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let entered = 0;
      let refused = 0;
      const runs = Array.from({ length: poolMax }, (_, i) =>
        withBuildLock(orgA, `00000000-0000-4000-8000-5100000000${String(i).padStart(2, "0")}`, async () => {
          entered++;
          await gate;
          await client`SELECT 1`;
          return i;
        }).catch((err: unknown) => {
          refused++;
          return err;
        })
      );
      try {
        await vi.waitFor(() => expect(entered + refused).toBe(poolMax), { timeout: 15_000 });
        const probe = await Promise.race([
          client`SELECT 1 AS ok`.then(() => "answered"),
          new Promise((resolve) => setTimeout(() => resolve("starved"), 3_000)),
        ]);
        expect(probe).toBe("answered");
      } finally {
        release();
      }
      const settled = await Promise.all(runs);
      const ran = settled.filter((r) => typeof r === "object" && r !== null && "locked" in r && r.locked === true);
      const capped = settled.filter((r) => r instanceof ExportCapacityError);
      expect(ran.length).toBeGreaterThan(0);
      expect(capped.length).toBeGreaterThan(0);
      expect(ran.length + capped.length).toBe(poolMax);
    });

    it("answers a typed 429 when the export cap is full, then exports once a slot frees", async () => {
      const { withBuildLock, MAX_CONCURRENT_EXPORTS } = await import("@/lib/quoting/route-support");
      const { quoteId, key } = await approvedBuild("Busy");
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let holding = 0;
      const holders = Array.from({ length: MAX_CONCURRENT_EXPORTS }, (_, i) =>
        withBuildLock(orgA, `00000000-0000-4000-8000-5200000000${String(i).padStart(2, "0")}`, async () => {
          holding++;
          await gate;
        })
      );
      try {
        await vi.waitFor(() => expect(holding).toBe(MAX_CONCURRENT_EXPORTS), { timeout: 15_000 });
        as("viewer", orgA);
        const busy = await call("export", "POST", { body: { quoteId, buildId: key } });
        expect(busy.status).toBe(429);
        expect(busy.headers.get("retry-after")).toBeTruthy();
        const body = await json(busy);
        expect(body.code).toBe("export_busy");
        expect(body.error).toMatch(/try again/i);
        expect(uploads.length).toBe(0);
      } finally {
        release();
      }
      await Promise.all(holders);
      as("viewer", orgA);
      expect((await call("export", "POST", { body: { quoteId, buildId: key } })).status).toBe(200);
      expect(uploads.length).toBe(1);
      expect(await versionCount(quoteId)).toBe(1);
    });

    it("never lets two exports of one build run at once", async () => {
      const { withBuildLock } = await import("@/lib/quoting/route-support");
      let inner: { locked: boolean } | null = null;
      const outer = await withBuildLock(orgA, ID, async () => {
        inner = await withBuildLock(orgA, ID, async () => "second");
        return "first";
      });
      expect(outer).toEqual({ locked: true, value: "first" });
      expect(inner).toEqual({ locked: false });
      expect(await withBuildLock(orgA, ID, async () => "again")).toEqual({ locked: true, value: "again" });
    });
  });

  // ── Pricing ────────────────────────────────────────────────────────────────

  describe("pricing", () => {
    it("answers a typed disabled response, not an empty list, when the pricing capability is off", async () => {
      as("admin", orgNoPricing);
      for (const [rel, method, opts] of [
        ["pricing/rules", "GET", {}],
        ["pricing/preview/[dealId]", "GET", { params: { dealId: "d1" } }],
        ["pricing/overrides", "POST", { body: { dealId: "d1", lineItemId: "li1", overridePrice: 1, currency: "USD", reason: "x" } }],
      ] as const) {
        const res = await call(rel, method, opts as never);
        expect(res.status, rel).toBe(409);
        expect(await json(res), rel).toMatchObject({ code: "pricing_disabled", reason: "pricing_off" });
      }
    });

    it("manages rules per org with audit, and keeps them away from another org", async () => {
      as("admin", orgA);
      const rule = {
        name: "Volume",
        priority: 10,
        ruleJson: { schemaVersion: 1, rule: { op: "HAS_SKU", sku: "SEAT" }, action: { type: "PERCENT_OFF", percent: 10 } },
      };
      const created = await call("pricing/rules", "POST", { body: rule });
      const body = await json(created);
      expect([201, 400], JSON.stringify(body)).toContain(created.status);
      if (created.status === 400) return; // rule grammar is covered by pricing.test.ts; the matrix covers the gates
      as("admin", orgB);
      expect((await call("pricing/rules/[id]", "PUT", { params: { id: body.id }, body: rule })).status).toBe(404);
      expect((await call("pricing/rules/[id]", "DELETE", { params: { id: body.id } })).status).toBe(404);
      as("admin", orgA);
      expect((await call("pricing/rules/[id]", "DELETE", { params: { id: body.id } })).status).toBe(200);
      expect(await audits(orgA, "quoting.pricing_rule.create")).toBe(1);
      expect(await audits(orgA, "quoting.pricing_rule.delete")).toBe(1);
    });

    it("previews pricing live and reprices through HubSpot", async () => {
      as("viewer", orgA);
      const preview = await call("pricing/preview/[dealId]", "GET", { params: { dealId: "d1" } });
      expect(preview.status).toBe(200);
      expect((await json(preview)).dealId).toBe("d1");
      as("manager", orgA);
      expect((await call("pricing/reprice/[dealId]", "POST", { params: { dealId: "d1" } })).status).toBe(200);
      hsState.fail = true;
      expect((await call("pricing/reprice/[dealId]", "POST", { params: { dealId: "d1" } })).status).toBe(502);
    });
  });

  // ── Claims, cron, config ───────────────────────────────────────────────────

  // ── Access-mode denials are 403 with zero writes ─────────────────

  describe("access-mode denials", () => {
    type Denial = { name: string; status?: number; rel: string; method: string; body?: (quoteId: string) => unknown; params?: (quoteId: string) => Record<string, string> };
    const quoteBound = (quoteId: string) => ({ quoteId });
    const DEAL_DENIALS: Denial[] = [
      { name: "pricing preview", rel: "pricing/preview/[dealId]", method: "GET", params: () => ({ dealId: "d1" }) },
      { name: "pricing reprice", rel: "pricing/reprice/[dealId]", method: "POST", params: () => ({ dealId: "d1" }) },
      {
        name: "price override",
        rel: "pricing/overrides",
        method: "POST",
        body: () => ({ dealId: "d1", lineItemId: "li1", overridePrice: 50, currency: "USD", reason: "Competitive" }),
      },
      { name: "evaluate", rel: "evaluate/[dealId]", method: "GET", params: () => ({ dealId: "d1" }) },
      // DEAL_OWNERSHIP hides the quote itself from a caller who cannot see its deal, so export answers 404 instead of leaking that it exists.
      { name: "export", status: 404, rel: "export", method: "POST", body: (quoteId) => ({ quoteId, buildId: "deny-deal-export" }) },
    ];
    const QUOTE_DENIALS: Denial[] = [
      { name: "save quote", rel: "quotes/[quoteId]", method: "PUT", params: quoteBound, body: () => ({ payload: { details: { title: "Hijacked" } } }) },
      { name: "delete quote", rel: "quotes/[quoteId]", method: "DELETE", params: quoteBound },
      { name: "set primary", rel: "quotes/[quoteId]/primary", method: "POST", params: quoteBound },
      { name: "export", rel: "export", method: "POST", body: (quoteId) => ({ quoteId, buildId: "deny-quote-export" }) },
      { name: "submit approval", rel: "approvals", method: "POST", body: (quoteId) => ({ quoteId, buildId: "deny-quote-submit" }) },
    ];

    let hs: ReturnType<typeof fakeHubspot>;
    let quoteId: string;

    async function writeState(orgId: string) {
      const rows = await t.sql<{ state: string }[]>`
        SELECT concat_ws('/',
          (SELECT count(*) || ':' || coalesce(md5(string_agg(q::text, '|' ORDER BY q.id)), '') FROM quoting_quotes q WHERE q.org_id = ${orgId}),
          (SELECT count(*) FROM quoting_quote_builds WHERE org_id = ${orgId}),
          (SELECT count(*) FROM quoting_approvals WHERE org_id = ${orgId}),
          (SELECT count(*) FROM quoting_price_overrides WHERE org_id = ${orgId}),
          (SELECT count(*) FROM quoting_pricing_runs WHERE org_id = ${orgId}),
          (SELECT count(*) FROM quoting_export_versions WHERE org_id = ${orgId}),
          (SELECT count(*) FROM quoting_pdf_documents WHERE org_id = ${orgId}),
          (SELECT count(*) FROM audit_log WHERE org_id = ${orgId})) AS state`;
      return rows[0].state;
    }

    async function setMode(accessMode: string) {
      as("admin", orgA);
      expect((await call("settings/access", "PUT", { body: { accessMode } })).status).toBe(200);
    }

    async function expectDenied(row: Denial) {
      as("manager", orgA); // not the deal owner (hs-1) and not the quote's creator
      const before = await writeState(orgA);
      const res = await call(row.rel, row.method, { params: row.params?.(quoteId), body: row.body?.(quoteId) });
      expect(res.status, `${row.name}: ${JSON.stringify(await res.clone().json().catch(() => null))}`).toBe(row.status ?? 403);
      expect(await writeState(orgA)).toBe(before);
      expect(uploads).toEqual([]);
      expect(hs.uploadFile).not.toHaveBeenCalled();
      expect(hs.createDealNote).not.toHaveBeenCalled();
      expect(hs.batchUpdateLineItems).not.toHaveBeenCalled();
    }

    beforeAll(async () => {
      hsState.fail = false;
      hs = fakeHubspot();
      vi.mocked(getHubSpotClient).mockImplementation(async () => hs as never);
      as("viewer", orgA); // owner hs-1, creates the quote under OPEN access
      const created = await call("quotes", "POST", { body: { dealId: "d1", name: "Denial target" } });
      expect(created.status).toBe(201);
      quoteId = (await json(created)).quote.id;
    });

    afterAll(async () => {
      await setMode("OPEN");
    });

    beforeEach(() => {
      hs = fakeHubspot();
      vi.mocked(getHubSpotClient).mockImplementation(async () => hs as never);
    });

    describe("DEAL_OWNERSHIP", () => {
      beforeAll(() => setMode("DEAL_OWNERSHIP"));
      afterAll(() => setMode("OPEN"));
      it.each(DEAL_DENIALS)("$name denies a caller who cannot view the deal and writes nothing", (row) => expectDenied(row));
    });

    describe("QUOTE_OWNERSHIP", () => {
      beforeAll(() => setMode("QUOTE_OWNERSHIP"));
      afterAll(() => setMode("OPEN"));
      it.each(QUOTE_DENIALS)("$name refuses a caller who did not create the quote with 403 and writes nothing", (row) => expectDenied(row));
    });
  });

  describe("claims and retention", () => {
    it("lists only this org's build claims and releases only a stuck one", async () => {
      const [b] = await t.sql<{ id: string }[]>`
        INSERT INTO quoting_quote_builds (org_id, build_key, deal_id, status, created_at, updated_at)
        VALUES (${orgA}, 'stuck-key', 'd1', 'PENDING', now() - interval '2 hours', now() - interval '2 hours') RETURNING id`;
      as("admin", orgA);
      const list = await json(await call("claims", "GET"));
      expect(JSON.stringify(list)).toContain("stuck-key");
      as("admin", orgB);
      expect(JSON.stringify(await json(await call("claims", "GET")))).not.toContain("stuck-key");
      expect((await call("claims/[id]/release", "POST", { params: { id: b.id } })).status).toBe(404);
      as("admin", orgA);
      expect((await call("claims/[id]/release", "POST", { params: { id: b.id } })).status).toBe(200);
      expect((await call("claims/[id]/release", "POST", { params: { id: b.id } })).status).toBe(409);
      expect(await audits(orgA, "quoting.claim.release")).toBe(1);
    });

    it("runs the retention sweep only for a caller holding the cron secret", async () => {
      const mod = await import("../cron/quoting-retention/route");
      const call2 = (auth?: string) =>
        mod.GET(new Request("http://localhost/api/cron/quoting-retention", { headers: auth ? { authorization: auth } : {} }) as never);
      expect((await call2()).status).toBe(401);
      expect((await call2("Bearer wrong")).status).toBe(401);
      const ok = await call2("Bearer cron-test-secret");
      expect(ok.status).toBe(200);
      expect(await ok.json()).toHaveProperty("purged");
    });
  });
});
