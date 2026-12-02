// @vitest-environment node
/**
 * End-to-end money consistency, through the real /api/quoting routes on a fresh Postgres
 * with a fake HubSpot and the fake PDF renderer. For every scenario the pricing preview total
 * (GET pricing/preview), the builder total (GET context, summed as the builder sums it), the
 * rendered document total (POST export/preview and the real export, read from the rendered HTML),
 * the approval snapshot total (stored at submit, and recomputed on the review page) and the
 * approval-queue amount must be the same number of cents.
 *
 * Nothing reaches HubSpot: the fake records writes and the suite asserts there are none.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";
import type { TenantContext } from "@/types";

vi.mock("@/lib/auth/with-tenant", () => ({ withTenant: vi.fn() }));
vi.mock("@/lib/hubspot/batch-update", () => ({ getHubSpotClient: vi.fn() }));
import { withTenant } from "@/lib/auth/with-tenant";
import { getHubSpotClient } from "@/lib/hubspot/batch-update";
import { formatAmount, sumMoney } from "../render-doc";
import { body, call, fakeHubspot, world } from "./route-harness";
import { scenarios } from "./scenarios";

const toCents = (n: number) => Math.round(n * 100);

describe.skipIf(!hasTestDb)("quote money is the same number everywhere", () => {
  let t: TestDatabase;
  let orgA: string;
  let renderer: { calls: Array<{ html: string }> };
  const u: Record<string, string> = {};
  const tenantMock = vi.mocked(withTenant);
  const as = (role: TenantContext["role"]) => tenantMock.mockResolvedValue({ orgId: orgA, userId: u[role], hubId: "hub", role, ownerHubspotId: null });

  const ok = (res: Response, status = 200) => body(res, status);

  const renderedTotal = (html: string) => {
    const m = /class="q-total-val q-num">([^<]*)</.exec(html);
    expect(m, "rendered total row").not.toBeNull();
    return m![1].replace(/&#39;/g, "'").replace(/&amp;/g, "&");
  };

  beforeAll(async () => {
    t = await createTestDatabase("revops_quoting_money");
    await bindAppDb(t.url);
    const r = await import("@/lib/quoting/pdf/renderer");
    const fake = new r.FakePdfRenderer();
    r.setPdfRenderer(fake);
    renderer = fake;
    orgA = await seedOrg(t.sql, { name: "Money" });
    for (const role of ["viewer", "manager", "admin"] as const) u[role] = await seedUser(t.sql, orgA, { role });
    await t.sql`UPDATE users SET hubspot_owner_id = 'hs-1' WHERE id = ${u.viewer}`;
    await t.sql`UPDATE organizations SET org_config = ${t.sql.json({ modules: { enabled: { revops: true, gtm: false, quoting: true }, quotingPricing: true } })} WHERE id = ${orgA}`;
    vi.mocked(getHubSpotClient).mockImplementation(async () => fakeHubspot() as never);
    as("admin");
    await ok(await call("settings", "PUT", { body: { requireApprovalAlways: true, chain: [{ approverUserId: u.manager }] } }));
    for (const [, sc] of scenarios()) {
      world.deals[sc.key] = sc.deal;
      for (const r2 of sc.rules) await ok(await call("pricing/rules", "POST", { body: { ...r2, active: true } }), 201);
    }
  }, 180_000);

  afterAll(async () => {
    await t?.drop();
  });

  beforeEach(() => {
    vi.mocked(getHubSpotClient).mockImplementation(async () => fakeHubspot() as never);
  });

  let seq = 0;
  for (const [name, sc] of scenarios()) {
    it(name, async () => {
      const dealId = sc.key;
      const currency = sc.deal.currency;

      if (sc.pin) {
        as("viewer");
        const line = sc.deal.lines.find((l) => l.id === sc.pin!.line)!;
        const created = await ok(
          await call("pricing/overrides", "POST", { body: { dealId, lineItemId: line.id, sku: line.sku, overridePrice: sc.pin.price, currency: sc.pin.currency, reason: "negotiated" } }),
          201
        );
        if (sc.pin.approve) {
          as("manager");
          await ok(await call("pricing/overrides/[id]/decide", "POST", { params: { id: created.override.id }, body: { decision: "approve" } }));
        }
      }

      as("viewer");
      const preview = await ok(await call("pricing/preview/[dealId]", "GET", { params: { dealId } }));
      const builder = await ok(await call("context/[dealId]", "GET", { params: { dealId } }));
      const quote = (await ok(await call("quotes", "POST", { body: { dealId, name: name.slice(0, 60) } }), 201)).quote;
      await ok(await call("quotes/[quoteId]", "PUT", { params: { quoteId: quote.id }, body: { payload: { details: { title: `Q ${dealId}` } } } }));

      renderer.calls.length = 0;
      const pdf = await call("export/preview", "POST", { body: { quoteId: quote.id } });
      expect(pdf.status).toBe(200);
      const previewDocTotal = renderedTotal(renderer.calls[0].html);

      const key = `money-${dealId}-${++seq}`;
      const submitted = await ok(await call("approvals", "POST", { body: { quoteId: quote.id, buildId: key } }), 201);
      const [stored] = await t.sql<{ approved_snapshot: { amount: number; lineItems: Array<{ amount: number }> } }[]>`
        SELECT approved_snapshot FROM quoting_quote_builds WHERE id = ${submitted.buildId}`;
      as("manager");
      const review = await ok(await call("approvals/review/[ref]", "GET", { params: { ref: submitted.buildId } }));
      const queue = (await ok(await call("approvals", "GET"))).approvals as Array<{ title: string; amount: number | null }>;
      await ok(await call("approvals/[id]/decide", "POST", { params: { id: submitted.buildId }, body: { decision: "approve" } }));

      as("viewer");
      renderer.calls.length = 0;
      const exported = await call("export", "POST", { body: { quoteId: quote.id, buildId: key } });
      expect(exported.status, JSON.stringify(await exported.clone().json())).toBe(200);
      const exportDocTotal = renderedTotal(renderer.calls[0].html);

      const previewCents = toCents(preview.totals.computed);
      const figures = {
        "pricing preview": previewCents,
        "builder total": toCents(sumMoney(builder.lineItems.map((li: { amount: number }) => li.amount))),
        "stored approval snapshot": toCents(stored.approved_snapshot.amount),
        "stored snapshot lines": toCents(sumMoney(stored.approved_snapshot.lineItems.map((li) => li.amount))),
        "review snapshot": toCents(review.snapshot.amount),
        "approval queue card": toCents(queue.find((c) => c.title === `Q ${dealId}`)!.amount ?? NaN),
      };
      expect(figures).toEqual(Object.fromEntries(Object.keys(figures).map((k) => [k, previewCents])));
      expect({ previewDocTotal, exportDocTotal }).toEqual({ previewDocTotal: formatAmount(previewCents / 100, currency), exportDocTotal: formatAmount(previewCents / 100, currency) });
      // Each preview line is what the builder shows for it.
      for (const l of preview.lines as Array<{ lineItemId: string; computedAmount: number }>) {
        const shown = builder.lineItems.find((li: { id: string }) => li.id === l.lineItemId);
        expect(toCents(shown.amount), l.lineItemId).toBe(toCents(l.computedAmount));
      }
      expect(world.writes).toEqual([]);
    });
  }

  it("shows a repriced line that carries a HubSpot discount at the amount HubSpot will hold", async () => {
    as("viewer");
    const preview = await ok(await call("pricing/preview/[dealId]", "GET", { params: { dealId: "m10" } }));
    expect(preview.lines.map((l: { lineItemId: string; computedUnitPrice: number; computedAmount: number }) => [l.lineItemId, l.computedUnitPrice, l.computedAmount])).toEqual([
      ["m10-1", 80, 216],
      ["m10-2", 40, 140],
      ["m10-3", 20, 75],
    ]);
    expect(preview.totals.computed).toBe(431);
    const builder = await ok(await call("context/[dealId]", "GET", { params: { dealId: "m10" } }));
    expect(builder.lineItems.map((li: { id: string; amount: number }) => [li.id, li.amount])).toEqual([["m10-1", 216], ["m10-2", 140], ["m10-3", 75]]);
    const pinned = await ok(await call("pricing/preview/[dealId]", "GET", { params: { dealId: "m11" } }));
    expect(pinned.lines.map((l: { lineItemId: string; computedAmount: number }) => [l.lineItemId, l.computedAmount])).toEqual([["m11-1", 270], ["m11-2", 150]]);
  });

  it("states the graduated-tier scenario exactly: 732.86 x 35, the HubSpot-discounted line at 7,999.50, the amount-discounted platform fee", async () => {
    as("viewer");
    const preview = await ok(await call("pricing/preview/[dealId]", "GET", { params: { dealId: "m1" } }));
    expect(preview.lines.map((l: { lineItemId: string; computedUnitPrice: number; computedAmount: number }) => [l.lineItemId, l.computedUnitPrice, l.computedAmount])).toEqual([
      ["m1-1", 732.86, 25650.1],
      ["m1-2", 15999, 7999.5],
      ["m1-3", 39750, 39750],
    ]);
    expect(preview.totals.computed).toBe(73399.6);
  });
});
