// @vitest-environment node
/**
 * Regression: a quote created and saved through the API carries an
 * empty `order`, and the builder resumed it with `saved.order ?? templateOrder`, so it opened with
 * no sections while the server rendered the template's sections. Both now resolve
 * the order through `resumedOrder`. This drives the real routes the way the builder loads a quote
 * (GET quote, GET context) and checks the builder's order against what the server renders.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";
import type { TenantContext } from "@/types";

vi.mock("@/lib/auth/with-tenant", () => ({ withTenant: vi.fn() }));
vi.mock("@/lib/hubspot/batch-update", () => ({ getHubSpotClient: vi.fn() }));
import { withTenant } from "@/lib/auth/with-tenant";
import { getHubSpotClient } from "@/lib/hubspot/batch-update";
import { resumedOrder } from "../section-resolution";
import { body, call, fakeHubspot, lines, world, type Json } from "./route-harness";

describe("the builder's section order for a resumed quote", () => {
  it("is the saved order when there is one and the template order when it is empty or missing", () => {
    expect(resumedOrder(["b", "a"], ["a", "b", "c"])).toEqual(["b", "a"]);
    expect(resumedOrder([], ["a", "b", "c"])).toEqual(["a", "b", "c"]);
    expect(resumedOrder(undefined, ["a"])).toEqual(["a"]);
    expect(resumedOrder(null, [])).toEqual([]);
  });

  it("the builder resumes through resumedOrder, never a nullish fallback that keeps an empty order", () => {
    const src = readFileSync(path.resolve(process.cwd(), "src/components/quoting/quote-builder.tsx"), "utf8");
    expect(src).toContain("setOrder(resumedOrder(saved.order, templateOrder))");
    expect(src).not.toMatch(/saved\.order\s*\?\?/);
  });
});

describe.skipIf(!hasTestDb)("an API-created quote opens with the template's sections", () => {
  let t: TestDatabase;
  let org: string;
  let rep: string;
  let admin: string;
  let renderer: { calls: Array<{ html: string }> };
  const as = (userId: string, role: TenantContext["role"]) => vi.mocked(withTenant).mockResolvedValue({ orgId: org, userId, hubId: "hub", role, ownerHubspotId: null });

  beforeAll(async () => {
    t = await createTestDatabase("revops_quoting_resume");
    await bindAppDb(t.url);
    const r = await import("@/lib/quoting/pdf/renderer");
    const fake = new r.FakePdfRenderer();
    r.setPdfRenderer(fake);
    renderer = fake;
    org = await seedOrg(t.sql, { name: "Resume" });
    rep = await seedUser(t.sql, org, { role: "viewer" });
    admin = await seedUser(t.sql, org, { role: "admin" });
    await t.sql`UPDATE organizations SET org_config = ${t.sql.json({ modules: { enabled: { revops: true, gtm: false, quoting: true }, quotingPricing: true } })} WHERE id = ${org}`;
    world.deals = { r1: { owner: "hs-1", name: "Resume deal", currency: "USD", lines: lines("r1", [["Seat-A", 100, 2]]) } };
    vi.mocked(getHubSpotClient).mockImplementation(async () => fakeHubspot() as never);

    as(admin, "admin");
    for (const [key, sortOrder, defaultOn] of [
      ["intro", 1, true],
      ["terms", 2, true],
      ["extras", 3, false],
    ] as const) {
      await body(await call("sections", "POST", { body: { sectionId: key, name: `Section ${key}`, body: `<p>${key}</p>`, sortOrder, defaultOn } }), 201);
    }
    const template = await body(
      await call("templates", "POST", {
        body: {
          name: "Resume template",
          columnConfig: { columns: [{ key: "name", enabled: true }, { key: "lineTotal", enabled: true }], showTotalRow: true },
          headerConfig: [{ key: "validUntil", enabled: true }],
          sections: [
            { sectionId: "terms", sortOrder: 1, mandatory: true },
            { sectionId: "intro", sortOrder: 2 },
            { sectionId: "extras", sortOrder: 3 },
          ],
        },
      }),
      201
    );
    await body(await call("templates/[id]", "POST", { params: { id: template.id }, query: "?action=setDefault" }), 200);
  }, 180_000);

  afterAll(async () => {
    await t?.drop();
  });

  it("resumes the order the server renders, not an empty canvas", async () => {
    as(rep, "viewer");
    const created = (await body(await call("quotes", "POST", { body: { dealId: "r1", name: "API quote" } }), 201)).quote;
    // An API client saves details only, as the 2026-11-08 test quotes did.
    await body(await call("quotes/[quoteId]", "PUT", { params: { quoteId: created.id }, body: { payload: { details: { title: "API quote" } } } }), 200);

    // What the builder loads.
    const saved = (await body(await call("quotes/[quoteId]", "GET", { params: { quoteId: created.id } }), 200)).quote.payload as Json;
    expect(saved.order).toEqual([]);
    const context = await body(await call("context/[dealId]", "GET", { params: { dealId: "r1" } }), 200);
    const templateOrder = (context.template.sections as Json[]).map((s) => s.sectionId as string);
    const builderOrder = resumedOrder(saved.order, templateOrder);
    expect(builderOrder).toEqual(["terms", "intro", "extras"]);

    // What the server renders for the same saved quote.
    renderer.calls.length = 0;
    expect((await call("export/preview", "POST", { body: { quoteId: created.id } })).status).toBe(200);
    const rendered = [...renderer.calls[0].html.matchAll(/<h2 class="q-sheading">([^<]*)<\/h2>/g)].map((m) => m[1]);
    // The builder shows the template order; "extras" is offered but off by default, as on the server.
    expect(rendered).toEqual(["Section terms", "Section intro"]);
    expect(builderOrder.filter((id) => id !== "extras").map((id) => `Section ${id}`)).toEqual(rendered);
  });
});
