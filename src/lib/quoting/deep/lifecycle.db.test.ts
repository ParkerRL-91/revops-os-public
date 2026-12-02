// @vitest-environment node
/**
 * Quote lifecycles through the real /api/quoting route handlers on a fresh Postgres, with
 * HubSpot faked by route-harness.ts (`world.applyWrites` on, so a recorded write lands on the fake
 * deal as HubSpot would hold it). Each lifecycle asserts the recorded HubSpot writes and the same
 * cents at every surface it reaches: the staged price result, the saved quote, the pricing run, the
 * builder context, the approval snapshot and the export preview. Every expected figure is computed
 * by hand beside its assertion.
 *
 * Catalog (AUD deals, `price` is the deal-currency price property):
 *   7001 Users      120.00 annual P12M; price book "Standard": graduated, first 10 at 100.00, then 80.00
 *   7002 Support     50.00 one-time;    rule: per unit 42.50 on SKU SUP
 *   7003 Onboarding 2500.00 one-time;   catalog price only
 *   7004 Training   300.00 one-time;    catalog price only
 *   7009 Unpriced Widget, no price
 *   7101 Platform  4000.00 one-time;    rule: 25% off SKU PLT
 *   7103 Setup     1250.00 one-time
 *   7201 Analytics  500.00 one-time;    book entry: volume, up to 10 at 450.00, above at 400.00
 *   7301 Reports     10.00 one-time;    book entry (role-matrix push): per unit 9.00
 *   7401 License    100.00 one-time
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";
import type { TenantContext } from "@/types";

const deferred = vi.hoisted(() => [] as Array<() => unknown>);
// The impact route schedules the preview with next/server `after()`, which needs a request scope;
// here the scheduled work is queued and run by the test, as the platform would after the response.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (task: () => unknown) => {
    deferred.push(task);
  },
}));
vi.mock("@/lib/auth/with-tenant", () => ({ withTenant: vi.fn() }));
vi.mock("@/lib/hubspot/batch-update", () => ({ getHubSpotClient: vi.fn() }));
import { withTenant } from "@/lib/auth/with-tenant";
import { getHubSpotClient } from "@/lib/hubspot/batch-update";
import { formatAmount, sumMoney } from "../render-doc";
import type { StagedLine } from "../staged-lines";
import { body, call, fakeHubspot, world, type FakeLine, type Json } from "./route-harness";

type Who = "rep" | "rep2" | "mgr" | "admin" | "other";
const ROLE: Record<Who, TenantContext["role"]> = { rep: "viewer", rep2: "viewer", mgr: "manager", admin: "admin", other: "admin" };
const OWNER = "hs-9";
const cents = (n: number) => Math.round(n * 100);
// Several dozen route calls per lifecycle, each against Postgres; the 5s default is too tight under
// parallel database load, so lifecycles get 60s.
const LIFECYCLE_MS = 60_000;

const PRODUCTS: Record<string, Record<string, string>> = {
  "7001": { name: "Users", hs_sku: "USR", price: "120", recurringbillingfrequency: "annually", hs_recurring_billing_period: "P12M" },
  "7002": { name: "Support", hs_sku: "SUP", price: "50" },
  "7003": { name: "Onboarding", hs_sku: "ONB", price: "2500" },
  "7004": { name: "Training", hs_sku: "TRN", price: "300" },
  "7009": { name: "Unpriced Widget", hs_sku: "UNP" },
  "7101": { name: "Platform", hs_sku: "PLT", price: "4000" },
  "7103": { name: "Setup", hs_sku: "SET", price: "1250" },
  "7201": { name: "Analytics", hs_sku: "ANL", price: "500" },
  "7301": { name: "Reports", hs_sku: "RPT", price: "10" },
  "7401": { name: "License", hs_sku: "LIC", price: "100" },
};

const USERS_STEPS = [{ type: "tiered", mode: "graduated", tiers: [{ upTo: 10, unitPrice: { AUD: 100 } }, { upTo: null, unitPrice: { AUD: 80 } }] }];
const ANALYTICS_STEPS = [{ type: "tiered", mode: "volume", tiers: [{ upTo: 10, unitPrice: { AUD: 450 } }, { upTo: null, unitPrice: { AUD: 400 } }] }];

const newLine = (key: string, productId: string, quantity: number, extra: Partial<StagedLine> = {}): StagedLine => ({
  key,
  hubspotId: null,
  productId,
  sku: PRODUCTS[productId]?.hs_sku ?? "",
  name: "",
  quantity,
  startDate: null,
  uplift: null,
  baseline: null,
  removed: false,
  ...extra,
});

const liveLine = (id: string, sku: string, name: string, productId: string, price: number, quantity: number): FakeLine => ({ id, sku, name, productId, price, quantity });

describe.skipIf(!hasTestDb)("quote lifecycles through the routes with a recorded HubSpot", () => {
  let t: TestDatabase;
  let org: string;
  let orgB: string;
  let bookId: string;
  let renderer: { calls: Array<{ html: string }> };
  const u = {} as Record<Who, string>;

  const as = (who: Who) =>
    vi.mocked(withTenant).mockResolvedValue({ orgId: who === "other" ? orgB : org, userId: u[who], hubId: "hub", role: ROLE[who], ownerHubspotId: null });
  const ok = (res: Response, status = 200) => body(res, status);

  function resetHubspotLog() {
    world.writes.length = 0;
    world.creates.length = 0;
    world.archives.length = 0;
    world.ignoreQuantityUpdates = false;
    world.failCreates = false;
  }

  async function newQuote(dealId: string, who: Who = "rep"): Promise<string> {
    as(who);
    const q = (await ok(await call("quotes", "POST", { body: { dealId, name: `Q ${dealId}` } }), 201)).quote;
    await ok(await call("quotes/[quoteId]", "PUT", { params: { quoteId: q.id }, body: { payload: { details: { title: `Q ${dealId}` } } } }));
    return q.id as string;
  }
  async function liveStaged(quoteId: string): Promise<StagedLine[]> {
    as("rep");
    return (await ok(await call("quotes/[quoteId]/lines", "GET", { params: { quoteId } }))).lines;
  }
  async function savedLines(quoteId: string): Promise<StagedLine[]> {
    as("rep");
    return (await ok(await call("quotes/[quoteId]", "GET", { params: { quoteId } }))).quote.payload.lines;
  }
  async function saveLines(quoteId: string, lines: StagedLine[]) {
    as("rep");
    await ok(await call("quotes/[quoteId]/lines", "PUT", { params: { quoteId }, body: { lines } }));
  }
  async function priceLines(quoteId: string, lines: StagedLine[], who: Who = "rep") {
    as(who);
    return call("quotes/[quoteId]/lines/price", "POST", { params: { quoteId }, body: { lines } });
  }
  async function push(quoteId: string, who: Who = "rep") {
    as(who);
    return call("quotes/[quoteId]/lines/push", "POST", { params: { quoteId } });
  }
  async function builderLines(dealId: string): Promise<Array<{ id: string; amount: number; price: number; quantity: number }>> {
    as("rep");
    return (await ok(await call("context/[dealId]", "GET", { params: { dealId } }))).lineItems;
  }
  async function latestRun(dealId: string) {
    const [run] = await t.sql<{ trigger: string; status: string; result_json: { totals: { computed: number }; lines: Array<{ lineItemId: string; computedUnitPrice: number; computedAmount: number }> } }[]>`
      SELECT trigger, status, result_json FROM quoting_pricing_runs WHERE org_id = ${org} AND deal_id = ${dealId} ORDER BY created_at DESC LIMIT 1`;
    return run;
  }
  async function previewDocTotal(quoteId: string, who: Who = "rep"): Promise<string> {
    as(who);
    renderer.calls.length = 0;
    const res = await call("export/preview", "POST", { body: { quoteId } });
    expect(res.status, "export preview").toBe(200);
    const m = /class="q-total-val q-num">([^<]*)</.exec(renderer.calls[0].html);
    expect(m, "rendered total row").not.toBeNull();
    return m![1].replace(/&#39;/g, "'").replace(/&amp;/g, "&");
  }
  async function runDeferred() {
    while (deferred.length > 0) await deferred.shift()!();
  }
  async function saveEntry(productId: string, steps: unknown) {
    as("admin");
    return ok(await call("price-book/books/[bookId]/products/[productId]", "PUT", { params: { bookId, productId }, body: { productName: PRODUCTS[productId].name, productSku: PRODUCTS[productId].hs_sku, steps } }));
  }
  async function previewActivation(productId: string): Promise<{ token: string; result: Json }> {
    as("admin");
    const started = await ok(await call("price-book/books/[bookId]/products/[productId]/impact", "POST", { params: { bookId, productId }, body: { action: "activate" } }), 202);
    await runDeferred();
    const preview = (await ok(await call("price-book/previews/[previewId]", "GET", { params: { previewId: started.previewId } }))).preview;
    expect(preview.status).toBe("DONE");
    return { token: started.previewId, result: preview.result };
  }
  async function apply(productId: string, token: string, who: Who = "admin") {
    as(who);
    return call("price-book/books/[bookId]/products/[productId]/apply", "POST", { params: { bookId, productId }, body: { action: "activate", token } });
  }
  const byKey = (priced: Json) => Object.fromEntries((priced.lines as Array<{ key: string; unitPrice: number; amount: number }>).map((l) => [l.key, [l.unitPrice, l.amount]]));

  beforeAll(async () => {
    t = await createTestDatabase("revops_quoting_lifecycle");
    await bindAppDb(t.url);
    const r = await import("@/lib/quoting/pdf/renderer");
    const fake = new r.FakePdfRenderer();
    r.setPdfRenderer(fake);
    renderer = fake;
    org = await seedOrg(t.sql, { name: "Lifecycle" });
    orgB = await seedOrg(t.sql, { name: "Lifecycle other org" });
    for (const who of ["rep", "rep2", "mgr", "admin"] as const) u[who] = await seedUser(t.sql, org, { role: ROLE[who] });
    u.other = await seedUser(t.sql, orgB, { role: "admin" });
    const modules = { modules: { enabled: { revops: true, gtm: false, quoting: true }, quotingPricing: true, quotingPriceBook: true } };
    await t.sql`UPDATE organizations SET org_config = ${t.sql.json(modules)} WHERE id IN ${t.sql([org, orgB])}`;
    world.products = PRODUCTS;
    vi.mocked(getHubSpotClient).mockImplementation(async () => fakeHubspot() as never);

    as("admin");
    await ok(await call("settings", "PUT", { body: { requireApprovalAlways: false, requireApprovalOnOverride: false, chain: [{ approverUserId: u.mgr }] } }));
    await ok(await call("pricing/rules", "POST", { body: { name: "Support per unit", priority: 1, active: true, ruleJson: { schemaVersion: 1, when: null, appliesTo: { skus: ["SUP"] }, action: { type: "perUnit", unitPrice: { AUD: 42.5 } } } } }), 201);
    await ok(await call("pricing/rules", "POST", { body: { name: "Platform 25% off", priority: 2, active: true, ruleJson: { schemaVersion: 1, when: null, appliesTo: { skus: ["PLT"] }, action: { type: "discount", percent: 25 } } } }), 201);
    bookId = (await ok(await call("price-book/books", "POST", { body: { name: "Standard", priority: 100, when: null } }), 201)).book.id;
    // The Users entry is activated the way an admin does it: save, impact preview, apply with the token.
    await saveEntry("7001", USERS_STEPS);
    const { token } = await previewActivation("7001");
    expect((await ok(await apply("7001", token))).entry.active).toBe(true);
  }, 180_000);

  afterAll(async () => {
    await t?.drop();
  });

  beforeEach(() => {
    resetHubspotLog();
    world.applyWrites = true;
    vi.mocked(getHubSpotClient).mockImplementation(async () => fakeHubspot() as never);
  });

  /** The new-quote steps on an empty deal: create, stage five lines, price, save, push. */
  async function newQuoteLifecycle(dealId: string) {
    world.deals[dealId] = { owner: OWNER, name: `Deal ${dealId}`, currency: "AUD", lines: [] };
    const quoteId = await newQuote(dealId);
    expect(await liveStaged(quoteId)).toEqual([]);
    const staged = [
      newLine("y1", "7001", 20, { name: "Users – Year 1", startDate: "2027-01-01", uplift: { percent: 3, year: 0 } }),
      newLine("y2", "7001", 20, { name: "Users – Year 2", startDate: "2028-01-01", uplift: { percent: 3, year: 1 } }),
      newLine("y3", "7001", 20, { name: "Users – Year 3", startDate: "2029-01-01", uplift: { percent: 3, year: 2 } }),
      newLine("sup", "7002", 4),
      newLine("onb", "7003", 1),
    ];
    const priced = await ok(await priceLines(quoteId, staged));
    await saveLines(quoteId, staged);
    const pushRes = await push(quoteId);
    const pushed = await ok(pushRes, 200);
    const idOf = Object.fromEntries(world.creates.map((c, i) => [staged[i].key, c.id]));
    return { quoteId, staged, priced, pushed, idOf };
  }

  describe("new quote", () => {
    it(
      "creates a quote with three book years at 3% uplift, a rule-priced and a catalog-priced line, prices, saves and pushes them at the same cents everywhere",
      async () => {
        const dealId = "8101";
        const { quoteId, priced, pushed, idOf } = await newQuoteLifecycle(dealId);

        // Users year 1: graduated 10 x 100.00 + 10 x 80.00 = 1,800.00; unit 1,800.00 / 20 = 90.00.
        // Year 2: 90.00 x 1.03 = 92.70; 92.70 x 20 = 1,854.00.
        // Year 3: 90.00 x 1.03^2 = 95.481, rounded to 95.48; 95.48 x 20 = 1,909.60.
        // Support: rule per unit 42.50 x 4 = 170.00. Onboarding: catalog 2,500.00 x 1 = 2,500.00.
        // Total: 1,800.00 + 1,854.00 + 1,909.60 + 170.00 + 2,500.00 = 8,233.60.
        expect(priced.problems).toEqual([]);
        expect(byKey(priced)).toEqual({ y1: [90, 1800], y2: [92.7, 1854], y3: [95.48, 1909.6], sup: [42.5, 170], onb: [2500, 2500] });
        expect(priced.totals.computed).toBe(8233.6);
        expect((priced.lines as Json[]).filter((l) => l.bookName === "Standard – Users").map((l) => l.key)).toEqual(["y1", "y2", "y3"]);

        expect(pushed).toMatchObject({ status: "pushed", updated: 0, archived: 0, repriceStatus: "WRITTEN", mismatches: [] });
        expect(pushed.created).toHaveLength(5);
        const common = { hs_line_item_currency_code: "AUD" };
        const users = { ...common, hs_product_id: "7001", hs_sku: "USR", quantity: "20", recurringbillingfrequency: "annually", hs_recurring_billing_period: "P12M" };
        expect(world.creates.map((c) => [c.dealId, c.properties])).toEqual([
          [dealId, { ...users, name: "Users – Year 1", price: "90", hs_recurring_billing_start_date: "2027-01-01" }],
          [dealId, { ...users, name: "Users – Year 2", price: "92.7", hs_recurring_billing_start_date: "2028-01-01" }],
          [dealId, { ...users, name: "Users – Year 3", price: "95.48", hs_recurring_billing_start_date: "2029-01-01" }],
          // Created at the catalog 50.00; the push's reprice then writes the rule's 42.50.
          [dealId, { ...common, name: "Support", hs_product_id: "7002", hs_sku: "SUP", quantity: "4", price: "50" }],
          [dealId, { ...common, name: "Onboarding", hs_product_id: "7003", hs_sku: "ONB", quantity: "1", price: "2500" }],
        ]);
        expect(world.writes).toEqual([[{ id: idOf.sup, properties: { price: "42.5" } }]]);
        expect(world.archives).toEqual([]);

        // Terms are stored for every created year, so a later reprice keeps the uplift.
        const terms = await t.sql<{ line_item_id: string; uplift_percent: string; year_index: number; deal_id: string }[]>`
          SELECT line_item_id, uplift_percent, year_index, deal_id FROM quoting_line_terms WHERE org_id = ${org} ORDER BY year_index`;
        expect(terms.filter((r) => r.deal_id === dealId).map((r) => [r.line_item_id, r.uplift_percent, r.year_index])).toEqual([
          [idOf.y1, "3.00", 0],
          [idOf.y2, "3.00", 1],
          [idOf.y3, "3.00", 2],
        ]);

        const expected = { [idOf.y1]: 180000, [idOf.y2]: 185400, [idOf.y3]: 190960, [idOf.sup]: 17000, [idOf.onb]: 250000 };
        const run = await latestRun(dealId);
        expect([run.trigger, run.status]).toEqual(["push", "WRITTEN"]);
        expect(Object.fromEntries(run.result_json.lines.map((l) => [l.lineItemId, cents(l.computedAmount)]))).toEqual(expected);
        expect(cents(run.result_json.totals.computed)).toBe(823360);

        // The saved quote is restaged from HubSpot: baseline price x quantity per line.
        const saved = await savedLines(quoteId);
        expect(Object.fromEntries(saved.map((l) => [l.hubspotId, cents(l.baseline!.price * l.quantity)]))).toEqual(expected);
        expect(saved.every((l) => l.hubspotId !== null && !l.removed)).toBe(true);

        const builder = await builderLines(dealId);
        expect(Object.fromEntries(builder.map((li) => [li.id, cents(li.amount)]))).toEqual(expected);
        expect(cents(sumMoney(builder.map((li) => li.amount)))).toBe(823360);
        expect(await previewDocTotal(quoteId)).toBe(formatAmount(8233.6, "AUD"));

        // A reprice after the push finds every line at its price and writes nothing further.
        as("mgr");
        expect(await ok(await call("pricing/reprice/[dealId]", "POST", { params: { dealId } }))).toMatchObject({ status: "NOOP", writtenCount: 0 });
        expect(world.writes).toHaveLength(1);
      },
      LIFECYCLE_MS
    );
  });

  describe("modify", () => {
    it(
      "reopens the pushed quote, changes a quantity and a start date, removes a line, adds a line, and records exactly one update, one archive and one create",
      async () => {
        const dealId = "8201";
        const { quoteId, idOf } = await newQuoteLifecycle(dealId);
        // A pin on the line about to be removed; the push must expire it.
        as("rep");
        const pin = await ok(
          await call("pricing/overrides", "POST", { body: { dealId, lineItemId: idOf.onb, sku: "ONB", overridePrice: 2000, currency: "AUD", reason: "negotiated" } }),
          201
        );
        resetHubspotLog();

        const reopened = await savedLines(quoteId);
        expect(reopened.map((l) => l.key)).toEqual([idOf.y1, idOf.y2, idOf.y3, idOf.sup, idOf.onb].map((id) => `hs_${id}`));
        const modified: StagedLine[] = [
          ...reopened.map((l) =>
            l.hubspotId === idOf.y1 ? { ...l, quantity: 25, startDate: "2027-02-01" } : l.hubspotId === idOf.onb ? { ...l, removed: true } : l
          ),
          newLine("trn", "7004", 2),
        ];
        const priced = await ok(await priceLines(quoteId, modified));
        // Users year 1 at 25: 10 x 100.00 + 15 x 80.00 = 2,200.00; unit 2,200.00 / 25 = 88.00.
        // Years 2 and 3 unchanged (1,854.00 and 1,909.60); Support 170.00; Training 300.00 x 2 = 600.00.
        // Total: 2,200.00 + 1,854.00 + 1,909.60 + 170.00 + 600.00 = 6,733.60.
        expect(byKey(priced)).toEqual({
          [`hs_${idOf.y1}`]: [88, 2200],
          [`hs_${idOf.y2}`]: [92.7, 1854],
          [`hs_${idOf.y3}`]: [95.48, 1909.6],
          [`hs_${idOf.sup}`]: [42.5, 170],
          trn: [300, 600],
        });
        expect(priced.totals.computed).toBe(6733.6);

        await saveLines(quoteId, modified);
        const pushed = await ok(await push(quoteId));
        expect(pushed).toMatchObject({ status: "pushed", updated: 1, archived: 1, repriceStatus: "WRITTEN", mismatches: [] });
        expect(world.creates).toEqual([
          { dealId, id: expect.any(String), properties: { name: "Training", quantity: "2", price: "300", hs_product_id: "7004", hs_sku: "TRN", hs_line_item_currency_code: "AUD" } },
        ]);
        const trn = world.creates[0].id;
        expect(world.archives).toEqual([[idOf.onb]]);
        expect(world.writes).toEqual([
          // The push's one update: the quantity and the start date of year 1.
          [{ id: idOf.y1, properties: { quantity: "25", hs_recurring_billing_start_date: "2027-02-01" } }],
          // Its reprice: year 1 moves from 90.00 to the book's 88.00 at 25 users.
          [{ id: idOf.y1, properties: { price: "88" } }],
        ]);
        const [override] = await t.sql<{ status: string }[]>`SELECT status FROM quoting_price_overrides WHERE id = ${pin.override.id}`;
        expect(override.status).toBe("EXPIRED");

        const expected = { [idOf.y1]: 220000, [idOf.y2]: 185400, [idOf.y3]: 190960, [idOf.sup]: 17000, [trn]: 60000 };
        const run = await latestRun(dealId);
        expect(Object.fromEntries(run.result_json.lines.map((l) => [l.lineItemId, cents(l.computedAmount)]))).toEqual(expected);
        expect(cents(run.result_json.totals.computed)).toBe(673360);
        const saved = await savedLines(quoteId);
        expect(Object.fromEntries(saved.map((l) => [l.hubspotId, cents(l.baseline!.price * l.quantity)]))).toEqual(expected);
        expect(saved.find((l) => l.hubspotId === idOf.y1)?.startDate).toBe("2027-02-01");
        const builder = await builderLines(dealId);
        expect(Object.fromEntries(builder.map((li) => [li.id, cents(li.amount)]))).toEqual(expected);
        expect(await previewDocTotal(quoteId)).toBe(formatAmount(6733.6, "AUD"));
      },
      LIFECYCLE_MS
    );
  });

  describe("conflict", () => {
    const cases: Array<[string, string, (dealId: string) => void, (dealId: string) => Json[]]> = [
      [
        "a line added in HubSpot",
        "8311",
        (d) => world.deals[d].lines.push(liveLine(`${d}3`, "ADD", "Added by hand", "7403", 5, 1)),
        (d) => [{ hubspotId: `${d}3`, name: "Added by hand", reason: "added_in_hubspot" }],
      ],
      [
        "a staged line deleted in HubSpot",
        "8312",
        (d) => {
          world.deals[d].lines = world.deals[d].lines.filter((l) => l.id !== `${d}2`);
        },
        (d) => [{ hubspotId: `${d}2`, name: "Service", reason: "deleted_in_hubspot" }],
      ],
      [
        "a staged quantity moved in HubSpot",
        "8313",
        (d) => {
          world.deals[d].lines[0].quantity = 11;
        },
        (d) => [{ hubspotId: `${d}1`, name: "License", reason: "changed_in_hubspot" }],
      ],
    ];
    it.each(cases)(
      "refuses the push with 409 hubspot_changed and writes nothing when %s",
      async (_label, dealId, change, conflicts) => {
        world.deals[dealId] = {
          owner: OWNER,
          name: `Deal ${dealId}`,
          currency: "AUD",
          lines: [liveLine(`${dealId}1`, "LIC", "License", "7401", 100, 10), liveLine(`${dealId}2`, "SVC", "Service", "7402", 500, 1)],
        };
        const quoteId = await newQuote(dealId);
        const staged = (await liveStaged(quoteId)).map((l) => (l.hubspotId === `${dealId}1` ? { ...l, quantity: 12 } : l));
        await saveLines(quoteId, staged);
        change(dealId);
        const res = await push(quoteId);
        expect(res.status).toBe(409);
        expect(await res.json()).toMatchObject({ code: "hubspot_changed", conflicts: conflicts(dealId) });
        expect({ writes: world.writes, creates: world.creates, archives: world.archives }).toEqual({ writes: [], creates: [], archives: [] });
      },
      LIFECYCLE_MS
    );
  });

  describe("approval", () => {
    it(
      "blocks export of a quote discounted past the ceiling until approved, shows the approved cents, and a staged change voids the approval through withdraw and push",
      async () => {
        const dealId = "8401";
        world.deals[dealId] = { owner: OWNER, name: `Deal ${dealId}`, currency: "AUD", lines: [] };
        await t.sql`UPDATE quoting_settings SET max_discount_percent = 20 WHERE org_id = ${org}`;
        try {
          const quoteId = await newQuote(dealId);
          const staged = [newLine("plt", "7101", 3), newLine("set", "7103", 1)];
          const priced = await ok(await priceLines(quoteId, staged));
          // Platform: 4,000.00 less 25% = 3,000.00 x 3 = 9,000.00. Setup: 1,250.00. Total 10,250.00.
          expect(byKey(priced)).toEqual({ plt: [3000, 9000], set: [1250, 1250] });
          expect(priced.totals.computed).toBe(10250);
          await saveLines(quoteId, staged);
          expect((await ok(await push(quoteId))).status).toBe("pushed");
          const plt = world.creates[0].id;
          const set = world.creates[1].id;
          expect(world.writes).toEqual([[{ id: plt, properties: { price: "3000" } }]]);

          const key = "lifecycle-r4";
          as("rep");
          let exported = await call("export", "POST", { body: { quoteId, buildId: key } });
          expect([exported.status, (await exported.json()).code]).toEqual([409, "approval_required"]);
          const submitted = await ok(await call("approvals", "POST", { body: { quoteId, buildId: key } }), 201);
          // List 3 x 4,000.00 + 1,250.00 = 13,250.00; sold 10,250.00; 3,000.00 / 13,250.00 = 22.64% > 20%.
          expect(submitted.triggerReasons).toEqual(["total discount 22.64% > 20% threshold"]);
          const [stored] = await t.sql<{ approved_snapshot: { amount: number } }[]>`SELECT approved_snapshot FROM quoting_quote_builds WHERE id = ${submitted.buildId}`;
          expect(cents(stored.approved_snapshot.amount)).toBe(1025000);
          exported = await call("export", "POST", { body: { quoteId, buildId: key } });
          expect([exported.status, (await exported.json()).code]).toEqual([409, "approval_pending"]);

          as("mgr");
          await ok(await call("approvals/[id]/decide", "POST", { params: { id: submitted.buildId }, body: { decision: "approve" } }));
          const review = await ok(await call("approvals/review/[ref]", "GET", { params: { ref: submitted.buildId } }));
          expect([cents(review.snapshot.amount), review.snapshot.approvalCurrent]).toEqual([1025000, true]);
          expect(await previewDocTotal(quoteId)).toBe(formatAmount(10250, "AUD"));

          // A staged change after approval: Setup 1 -> 2. The approval blocks the push and nothing is written.
          resetHubspotLog();
          const changed = (await savedLines(quoteId)).map((l) => (l.hubspotId === set ? { ...l, quantity: 2 } : l));
          await saveLines(quoteId, changed);
          const blocked = await push(quoteId);
          expect(blocked.status).toBe(409);
          expect(await blocked.json()).toMatchObject({ code: "blocked_by_approval", quotes: [{ quoteId, state: "APPROVED", buildId: submitted.buildId }] });
          expect({ writes: world.writes, creates: world.creates, archives: world.archives }).toEqual({ writes: [], creates: [], archives: [] });
          // Staged lines sit outside the content hash, so the approved document is unchanged until the push.
          expect(await previewDocTotal(quoteId)).toBe(formatAmount(10250, "AUD"));

          as("rep");
          await ok(await call("approvals/[id]/withdraw", "POST", { params: { id: submitted.buildId } }));
          expect(await ok(await push(quoteId))).toMatchObject({ status: "pushed", updated: 1, repriceStatus: "NOOP" });
          expect(world.writes).toEqual([[{ id: set, properties: { quantity: "2" } }]]);
          // Now 9,000.00 + 2 x 1,250.00 = 11,500.00; discount 3,000.00 / 14,500.00 = 20.69% > 20%, so approval is needed again.
          as("rep");
          exported = await call("export", "POST", { body: { quoteId, buildId: key } });
          expect([exported.status, (await exported.json()).code]).toEqual([409, "approval_required"]);
          expect(await previewDocTotal(quoteId)).toBe(formatAmount(11500, "AUD"));
          const builder = await builderLines(dealId);
          expect(Object.fromEntries(builder.map((li) => [li.id, cents(li.amount)]))).toEqual({ [plt]: 900000, [set]: 250000 });
        } finally {
          await t.sql`UPDATE quoting_settings SET max_discount_percent = NULL WHERE org_id = ${org}`;
        }
      },
      LIFECYCLE_MS
    );
  });

  describe("price book change", () => {
    it(
      "activates an entry for a product an open quote holds: the preview lists the line, the next price shows the book price and drift, and reprice writes it",
      async () => {
        const dealId = "8501";
        const lineId = "85011";
        world.deals[dealId] = { owner: OWNER, name: "Deal 8501", currency: "AUD", lines: [liveLine(lineId, "ANL", "Analytics", "7201", 500, 12)] };
        await t.sql`INSERT INTO crm_objects (org_id, object_type, hubspot_id, properties) VALUES
          (${org}, 'deals', ${dealId}, '{"dealname":"Deal 8501","hs_is_closed":"false"}'::jsonb),
          (${org}, 'line_items', ${lineId}, '{"hs_product_id":"7201"}'::jsonb)`;
        await t.sql`INSERT INTO crm_associations (org_id, from_object_type, from_object_id, to_object_type, to_object_id) VALUES (${org}, 'deals', ${dealId}, 'line_items', ${lineId})`;
        const quoteId = await newQuote(dealId);
        const staged = await liveStaged(quoteId);
        await saveLines(quoteId, staged);
        const key = `hs_${lineId}`;
        // Before the entry: HubSpot's 500.00 x 12 = 6,000.00.
        expect(byKey(await ok(await priceLines(quoteId, staged)))).toEqual({ [key]: [500, 6000] });

        await saveEntry("7201", ANALYTICS_STEPS);
        const { token, result } = await previewActivation("7201");
        // Volume: 12 units fall in the "above 10" tier, so every unit is 400.00; 400.00 x 12 = 4,800.00.
        expect(result).toMatchObject({ dealsWithProduct: 1, termsNeeded: [], errors: [], freeTodayCount: 0 });
        expect(result.changes).toEqual([
          {
            dealId,
            dealName: "Deal 8501",
            lines: [{ lineItemId: lineId, name: "Analytics", quantity: 12, hubspotPrice: 500, before: 500, after: 400, listUnitBefore: 500, fromZero: false }],
          },
        ]);
        expect((await ok(await apply("7201", token))).entry.active).toBe(true);
        expect(world.writes).toEqual([]);

        const after = await ok(await priceLines(quoteId, staged));
        expect(byKey(after)).toEqual({ [key]: [400, 4800] });
        expect(after.lines[0].bookName).toBe("Standard – Analytics");
        expect(after.totals.computed).toBe(4800);
        as("rep");
        const preview = await ok(await call("pricing/preview/[dealId]", "GET", { params: { dealId } }));
        expect(preview.lines.map((l: Json) => [l.lineItemId, l.drift, l.currentUnitPrice, l.computedUnitPrice, l.computedAmount])).toEqual([[lineId, true, 500, 400, 4800]]);
        expect(preview.totals.computed).toBe(4800);

        as("mgr");
        expect(await ok(await call("pricing/reprice/[dealId]", "POST", { params: { dealId } }))).toMatchObject({ status: "WRITTEN", writtenCount: 1 });
        expect(world.writes).toEqual([[{ id: lineId, properties: { price: "400" } }]]);
        const run = await latestRun(dealId);
        expect([run.status, cents(run.result_json.totals.computed)]).toEqual(["WRITTEN", 480000]);
        expect(byKey(await ok(await priceLines(quoteId, await liveStaged(quoteId))))).toEqual({ [key]: [400, 4800] });
        const builder = await builderLines(dealId);
        expect(builder.map((li) => [li.id, cents(li.amount)])).toEqual([[lineId, 480000]]);
      },
      LIFECYCLE_MS
    );
  });

  describe("every push outcome and the role matrix", () => {
    it(
      "answers nothing_staged for a quote whose lines were never staged",
      async () => {
        world.deals["8801"] = { owner: OWNER, name: "Deal 8801", currency: "AUD", lines: [liveLine("88011", "LIC", "License", "7401", 100, 1)] };
        const quoteId = await newQuote("8801");
        const res = await push(quoteId);
        expect([res.status, (await res.json()).code]).toEqual([409, "nothing_staged"]);
        expect(world.writes).toEqual([]);
      },
      LIFECYCLE_MS
    );

    it(
      "answers invalid for a product with no deal-currency price and one gone from the library, and writes nothing",
      async () => {
        world.deals["8802"] = { owner: OWNER, name: "Deal 8802", currency: "AUD", lines: [] };
        const quoteId = await newQuote("8802");
        const staged = [newLine("unp", "7009", 1), newLine("gone", "7999", 1, { name: "Retired product" })];
        const priced = await ok(await priceLines(quoteId, staged));
        expect(priced.problems).toEqual([
          { key: "unp", message: "Unpriced Widget has no price in AUD." },
          { key: "gone", message: "Retired product is no longer in the HubSpot product library." },
        ]);
        await saveLines(quoteId, staged);
        const res = await push(quoteId);
        expect(res.status).toBe(422);
        expect(await res.json()).toMatchObject({ code: "invalid_lines", problems: priced.problems });
        expect({ writes: world.writes, creates: world.creates }).toEqual({ writes: [], creates: [] });
      },
      LIFECYCLE_MS
    );

    it(
      "answers verify_failed with the mismatching line when HubSpot keeps the old quantity",
      async () => {
        world.deals["8803"] = { owner: OWNER, name: "Deal 8803", currency: "AUD", lines: [liveLine("88031", "LIC", "License", "7401", 100, 3)] };
        const quoteId = await newQuote("8803");
        await saveLines(quoteId, (await liveStaged(quoteId)).map((l) => ({ ...l, quantity: 5 })));
        world.ignoreQuantityUpdates = true;
        const res = await push(quoteId);
        expect(res.status).toBe(502);
        const out = await res.json();
        expect(out).toMatchObject({ status: "verify_failed", code: "push_not_verified", updated: 1 });
        expect(out.mismatches).toEqual([{ hubspotId: "88031", name: "License", field: "quantity", expected: "5", actual: "3" }]);
        expect(world.writes).toEqual([[{ id: "88031", properties: { quantity: "5" } }]]);
      },
      LIFECYCLE_MS
    );

    it(
      "answers push_failed with the completed steps when HubSpot errors on a create",
      async () => {
        world.deals["8804"] = { owner: OWNER, name: "Deal 8804", currency: "AUD", lines: [] };
        const quoteId = await newQuote("8804");
        await saveLines(quoteId, [newLine("onb", "7003", 1)]);
        world.failCreates = true;
        const res = await push(quoteId);
        expect(res.status).toBe(502);
        expect(await res.json()).toMatchObject({ code: "push_failed", completed: { created: 0, createTotal: 1, updated: false, archived: false, repriced: false } });
        expect({ writes: world.writes, creates: world.creates }).toEqual({ writes: [], creates: [] });
      },
      LIFECYCLE_MS
    );

    it(
      "prices for a viewer, a manager and an admin at the same cents, and not for another org's user",
      async () => {
        world.deals["8601"] = { owner: OWNER, name: "Deal 8601", currency: "AUD", lines: [liveLine("86011", "LIC", "License", "7401", 100, 10)] };
        const quoteId = await newQuote("8601");
        const staged = await liveStaged(quoteId);
        // 10 x 100.00 = 1,000.00 for every caller who may see the quote.
        for (const who of ["rep2", "mgr", "admin"] as const) {
          const priced = await ok(await priceLines(quoteId, staged, who));
          expect([who, priced.totals.computed]).toEqual([who, 1000]);
        }
        expect((await priceLines(quoteId, staged, "other")).status).toBe(404);
      },
      LIFECYCLE_MS
    );

    it(
      "lets the creator, a manager and an admin push, refuses another viewer (push_forbidden) and hides the quote from another org",
      async () => {
        world.deals["8602"] = { owner: OWNER, name: "Deal 8602", currency: "AUD", lines: [liveLine("86021", "LIC", "License", "7401", 100, 10)] };
        const quoteId = await newQuote("8602");
        await saveLines(quoteId, await liveStaged(quoteId));
        const refused = await push(quoteId, "rep2");
        expect([refused.status, (await refused.json()).code]).toEqual([403, "push_forbidden"]);
        expect((await push(quoteId, "other")).status).toBe(404);
        for (const who of ["mgr", "admin", "rep"] as const) {
          expect([who, (await ok(await push(quoteId, who))).status]).toEqual([who, "pushed"]);
        }
        // Nothing changed, so no push wrote anything.
        expect({ writes: world.writes, creates: world.creates, archives: world.archives }).toEqual({ writes: [], creates: [], archives: [] });
      },
      LIFECYCLE_MS
    );

    it(
      "applies a previewed price book entry only for an admin of the entry's org",
      async () => {
        await saveEntry("7301", [{ type: "perUnit", unitPrice: { AUD: 9 } }]);
        const { token } = await previewActivation("7301");
        const activeNow = async () => (await t.sql<{ active: boolean }[]>`SELECT active FROM quoting_product_prices WHERE org_id = ${org} AND product_id = '7301'`)[0].active;
        for (const who of ["rep2", "mgr"] as const) expect([who, (await apply("7301", token, who)).status]).toEqual([who, 403]);
        const foreign = await apply("7301", token, "other");
        expect([foreign.status, (await foreign.json()).code]).toEqual([400, "bad_token"]);
        expect(await activeNow()).toBe(false);
        expect((await ok(await apply("7301", token, "admin"))).entry.active).toBe(true);
        expect(await activeNow()).toBe(true);
      },
      LIFECYCLE_MS
    );
  });
});
