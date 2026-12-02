// @vitest-environment node
/// <reference types="vite/client" />
/**
 * The routes the Quoting pages add on top of the core routes: builder context, variable names,
 * approval review and PDF preview. Same matrix: roles, module off, another org, HubSpot down.
 *
 * Opt-in:
 *   TEST_DATABASE_URL=... npx vitest run src/app/api/quoting/ui-routes
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";
import type { TenantContext } from "@/types";

vi.mock("@/lib/auth/with-tenant", () => ({ withTenant: vi.fn() }));
vi.mock("@/lib/hubspot/batch-update", () => ({ getHubSpotClient: vi.fn() }));
import { withTenant } from "@/lib/auth/with-tenant";
import { getHubSpotClient } from "@/lib/hubspot/batch-update";
import { HubSpotApiError } from "@/lib/hubspot/client";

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
const hsState = { fail: false, missing: false };

function fakeHubspot() {
  const guard = () => {
    if (hsState.fail) throw new HubSpotApiError("HubSpot is down", 500);
  };
  const fake = {
    getObject: vi.fn(async (type: string, id: string) => {
      guard();
      if (type === "deals") {
        const d = deals[id];
        if (!d || hsState.missing) throw new HubSpotApiError("not found", 404);
        return { id, properties: { dealname: d.name, hubspot_owner_id: d.owner, deal_currency_code: "USD" } };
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
          { id: "li1", properties: { name: "Seat license", hs_sku: "SEAT", quantity: "2", amount: "200", price: "100", recurringbillingfrequency: "annually" } },
        ],
      };
    }),
    uploadFile: vi.fn(async () => ({ id: "file-1", url: "https://files.example/file-1" })),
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

describe.skipIf(!hasTestDb)("the Quoting page routes (Postgres)", () => {
  let t: TestDatabase;
  let orgA: string;
  let orgB: string;
  let orgOff: string;
  const u: Record<string, string> = {};
  const tenantMock = vi.mocked(withTenant);

  const as = (role: Role, orgId: string) =>
    tenantMock.mockResolvedValue({ orgId, userId: u[`${role}:${orgId}`], hubId: "hub", role, ownerHubspotId: null });

  async function call(rel: string, method: string, opts: { query?: string; body?: unknown; params?: Record<string, string> } = {}) {
    const mod = await load(rel);
    return mod[method](
      new Request(`http://localhost/api/quoting/${rel}${opts.query ?? ""}`, {
        method,
        headers: { "content-type": "application/json" },
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      }),
      { params: Promise.resolve(opts.params ?? {}) }
    );
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const json = async (res: Response) => (await res.json()) as Record<string, any>;

  const modules = (orgId: string, quoting: boolean) =>
    t.sql`UPDATE organizations SET org_config = ${t.sql.json({ modules: { enabled: { revops: true, gtm: false, quoting } } })} WHERE id = ${orgId}`;

  beforeAll(async () => {
    t = await createTestDatabase("revops_quoting_ui_routes");
    await bindAppDb(t.url);
    const renderer = await import("@/lib/quoting/pdf/renderer");
    renderer.setPdfRenderer(new renderer.FakePdfRenderer());
    orgA = await seedOrg(t.sql, { name: "Org A" });
    orgB = await seedOrg(t.sql, { name: "Org B" });
    orgOff = await seedOrg(t.sql, { name: "Org Off" });
    for (const org of [orgA, orgB, orgOff]) {
      for (const role of ["viewer", "manager", "admin"] as const) u[`${role}:${org}`] = await seedUser(t.sql, org, { role });
    }
    await modules(orgA, true);
    await modules(orgB, true);
    await modules(orgOff, false);

    as("admin", orgA);
    expect((await call("sections", "POST", { body: { sectionId: "terms", name: "Terms", body: "<p>Net 30 for {{deal.dealname}}</p>", sortOrder: 5, defaultOn: true } })).status).toBe(201);
    expect(
      (
        await call("templates", "POST", {
          body: {
            name: "Org A template",
            columnConfig: { columns: [{ key: "name", enabled: true }], showTotalRow: true },
            headerConfig: [{ key: "validUntil", enabled: true }],
            sections: [{ sectionId: "terms", sortOrder: 1, mandatory: false }],
            isDefault: true,
          },
        })
      ).status
    ).toBe(201);
    expect((await call("variables", "POST", { body: { name: "support_email", value: "secret-a@example.com", description: "Support inbox" } })).status).toBe(201);
    as("admin", orgB);
    expect((await call("variables", "POST", { body: { name: "b_only_variable", value: "b" } })).status).toBe(201);
  }, 120_000);

  afterAll(async () => {
    await t?.drop();
  });

  beforeEach(() => {
    hsState.fail = false;
    hsState.missing = false;
    vi.mocked(getHubSpotClient).mockImplementation(async () => fakeHubspot() as never);
  });

  describe("GET context/[dealId]", () => {
    it("returns the live deal, line items, sections, template and approval strip for this org", async () => {
      as("viewer", orgA);
      const res = await call("context/[dealId]", "GET", { params: { dealId: "d1" } });
      expect(res.status).toBe(200);
      const body = await json(res);
      expect(body.deal.dealname).toBe("Acme renewal");
      expect(body.lineItems).toHaveLength(1);
      expect(body.lineItems[0]).toMatchObject({ sku: "SEAT", quantity: 2 });
      expect(body.sections.map((s: { sectionId: string }) => s.sectionId)).toEqual(["terms"]);
      expect(body.template.name).toBe("Org A template");
      expect(body.templates.map((x: { name: string }) => x.name)).toEqual(["Org A template"]);
      expect(body.approval).toMatchObject({ configured: expect.any(Boolean), chainLabels: expect.any(Array) });
    });

    it("never shows another org's template or sections", async () => {
      as("viewer", orgB);
      const body = await json(await call("context/[dealId]", "GET", { params: { dealId: "d1" } }));
      expect(body.template).toBeNull();
      expect(body.templates).toEqual([]);
      expect(body.sections).toEqual([]);
    });

    it("answers 502 when HubSpot is down and 404 with a code when the deal is gone, never an empty deal", async () => {
      as("viewer", orgA);
      hsState.fail = true;
      const down = await call("context/[dealId]", "GET", { params: { dealId: "d1" } });
      expect(down.status).toBe(502);
      expect((await json(down)).deal).toBeUndefined();
      hsState.fail = false;
      hsState.missing = true;
      const gone = await call("context/[dealId]", "GET", { params: { dealId: "d1" } });
      expect(gone.status).toBe(404);
      expect((await json(gone)).code).toBe("hubspot_not_found");
    });

    it("answers 404 when the module is off", async () => {
      as("viewer", orgOff);
      expect((await call("context/[dealId]", "GET", { params: { dealId: "d1" } })).status).toBe(404);
    });
  });

  describe("GET variables/names", () => {
    it("gives a viewer the names and descriptions of this org's variables and never their values", async () => {
      as("viewer", orgA);
      const res = await call("variables/names", "GET");
      expect(res.status).toBe(200);
      const text = JSON.stringify(await res.clone().json());
      expect(text).toContain("support_email");
      expect(text).not.toContain("secret-a@example.com");
      expect(text).not.toContain("b_only_variable");
    });

    it("answers 404 when the module is off", async () => {
      as("viewer", orgOff);
      expect((await call("variables/names", "GET")).status).toBe(404);
    });
  });

  describe("board deal labels", () => {
    beforeAll(async () => {
      await t.sql`
        INSERT INTO crm_objects (org_id, object_type, hubspot_id, properties) VALUES
          (${orgA}, 'deals', '9001', ${t.sql.json({ dealname: "Org A synced deal", hubspot_owner_id: "hs-1", amount: "1250.5", deal_currency_code: "USD" })}),
          (${orgA}, 'deals', '9002', ${t.sql.json({ dealname: "Org A other owner", hubspot_owner_id: "hs-2" })}),
          (${orgB}, 'deals', '9001', ${t.sql.json({ dealname: "Org B synced deal", hubspot_owner_id: "hs-1" })})`;
      for (const [org, deal] of [[orgA, "9001"], [orgA, "9002"], [orgB, "9001"]] as const) {
        await t.sql`INSERT INTO quoting_quotes (org_id, deal_id, created_by_user_id, name, deal_owner_id)
                    VALUES (${org}, ${deal}, ${u[`admin:${org}`]}, ${`Labels ${deal}`}, ${deal === "9002" ? "hs-2" : "hs-1"})`;
      }
    });
    afterAll(async () => {
      await t.sql`DELETE FROM quoting_quotes WHERE name LIKE 'Labels %'`;
    });

    const labelCards = async () => {
      const board = await json(await call("quotes/board", "GET", { query: "?view=all" }));
      const cards = Object.values(board.columns as Record<string, Array<{ dealId: string; dealName: string; amount: number | null; currency: string | null; quoteName: string }>>).flat();
      return Object.fromEntries(cards.filter((c) => c.quoteName.startsWith("Labels ")).map((c) => [c.dealId, c]));
    };

    it("names and prices cards from this org's synced deals, never another org's", async () => {
      as("admin", orgA);
      const cards = await labelCards();
      expect(cards["9001"]).toMatchObject({ dealName: "Org A synced deal", amount: 1250.5, currency: "USD" });
      expect(cards["9002"]).toMatchObject({ dealName: "Org A other owner", amount: null });
      as("admin", orgB);
      expect((await labelCards())["9001"]).toMatchObject({ dealName: "Org B synced deal" });
    });

    it("does not name a deal the caller cannot see under an ownership access mode", async () => {
      as("admin", orgA);
      await call("settings/access", "PUT", { body: { accessMode: "DEAL_OWNERSHIP" } });
      await t.sql`UPDATE users SET hubspot_owner_id = 'hs-1' WHERE id = ${u[`viewer:${orgA}`]}`;
      await t.sql`UPDATE quoting_quotes SET created_by_user_id = ${u[`viewer:${orgA}`]} WHERE org_id = ${orgA} AND name LIKE 'Labels %'`;
      try {
        as("viewer", orgA);
        const cards = await labelCards();
        expect(cards["9001"]).toMatchObject({ dealName: "Org A synced deal" });
        if (cards["9002"]) expect(cards["9002"].dealName).toBe("Deal 9002");
      } finally {
        as("admin", orgA);
        await call("settings/access", "PUT", { body: { accessMode: "OPEN" } });
      }
    });
  });

  describe("approval review and PDF preview", () => {
    let quoteId: string;
    let buildRowId: string;
    const KEY = "ui-key-1";

    beforeAll(async () => {
      as("admin", orgA);
      await call("settings", "PUT", { body: { requireApprovalAlways: true, chain: [{ approverUserId: u[`manager:${orgA}`] }] } });
      as("viewer", orgA);
      quoteId = (await json(await call("quotes", "POST", { body: { dealId: "d1", name: "UI quote" } }))).quote.id;
      expect((await call("quotes/[quoteId]", "PUT", { params: { quoteId }, body: { payload: { details: { title: "UI quote title" } } } })).status).toBe(200);
      const submitted = await call("approvals", "POST", { body: { quoteId, buildId: KEY } });
      expect(submitted.status).toBe(201);
      buildRowId = (await json(submitted)).buildId;
    });

    it("returns the steps and the quote content by row id or by build key, with the approval current", async () => {
      as("viewer", orgA);
      for (const ref of [buildRowId, KEY]) {
        const res = await call("approvals/review/[ref]", "GET", { params: { ref } });
        expect(res.status).toBe(200);
        const body = await json(res);
        expect(body.buildRowId).toBe(buildRowId);
        expect(body.clientBuildId).toBe(KEY);
        expect(body.approvalState).toBe("PENDING_APPROVAL");
        expect(body.currentStepOrder).toBe(body.steps[0].stepOrder);
        expect(body.steps[0]).toMatchObject({ state: "PENDING", approverUserIds: [u[`manager:${orgA}`]] });
        expect(body.snapshot.title).toBe("UI quote title");
        expect(body.snapshot.dealName).toBe("Acme renewal");
        expect(body.snapshot.sections.map((s: { name: string }) => s.name)).toContain("Terms");
      }
    });

    it("flags an approved quote as no longer current once its content changes", async () => {
      as("manager", orgA);
      expect((await call("approvals/[id]/decide", "POST", { params: { id: buildRowId }, body: { decision: "approve" } })).status).toBe(200);
      as("viewer", orgA);
      expect((await json(await call("approvals/review/[ref]", "GET", { params: { ref: KEY } }))).snapshot.approvalCurrent).toBe(true);
      await call("quotes/[quoteId]", "PUT", { params: { quoteId }, body: { payload: { details: { title: "Changed after approval" } } } });
      const after = await json(await call("approvals/review/[ref]", "GET", { params: { ref: KEY } }));
      expect(after.approvalState).toBe("APPROVED");
      expect(after.snapshot.approvalCurrent).toBe(false);
    });

    it("answers 404 for another org, for an unknown ref, and when the module is off", async () => {
      as("viewer", orgB);
      expect((await call("approvals/review/[ref]", "GET", { params: { ref: buildRowId } })).status).toBe(404);
      expect((await call("approvals/review/[ref]", "GET", { params: { ref: KEY } })).status).toBe(404);
      as("viewer", orgA);
      expect((await call("approvals/review/[ref]", "GET", { params: { ref: "nope" } })).status).toBe(404);
      as("viewer", orgOff);
      expect((await call("approvals/review/[ref]", "GET", { params: { ref: KEY } })).status).toBe(404);
    });

    it("answers 502 rather than an empty review when HubSpot is down", async () => {
      as("viewer", orgA);
      hsState.fail = true;
      const res = await call("approvals/review/[ref]", "GET", { params: { ref: KEY } });
      expect(res.status).toBe(502);
    });

    it("renders a PDF preview of the saved quote without writing a build, version or audit row", async () => {
      as("viewer", orgA);
      const before = await t.sql<{ builds: number; versions: number }[]>`
        SELECT (SELECT count(*)::int FROM quoting_quote_builds WHERE org_id = ${orgA}) AS builds,
               (SELECT count(*)::int FROM quoting_export_versions WHERE org_id = ${orgA}) AS versions`;
      const res = await call("export/preview", "POST", { body: { quoteId } });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("application/pdf");
      expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(0);
      const after = await t.sql<{ builds: number; versions: number }[]>`
        SELECT (SELECT count(*)::int FROM quoting_quote_builds WHERE org_id = ${orgA}) AS builds,
               (SELECT count(*)::int FROM quoting_export_versions WHERE org_id = ${orgA}) AS versions`;
      expect(after[0]).toEqual(before[0]);
    });

    it("refuses a preview of another org's quote, a non-UUID id, and HubSpot being down", async () => {
      as("viewer", orgB);
      expect((await call("export/preview", "POST", { body: { quoteId } })).status).toBe(404);
      as("viewer", orgA);
      expect((await call("export/preview", "POST", { body: { quoteId: "nope" } })).status).toBe(404);
      expect((await call("export/preview", "POST", { body: {} })).status).toBe(400);
      hsState.fail = true;
      expect((await call("export/preview", "POST", { body: { quoteId } })).status).toBe(502);
      as("viewer", orgOff);
      hsState.fail = false;
      expect((await call("export/preview", "POST", { body: { quoteId } })).status).toBe(404);
    });
  });
});
