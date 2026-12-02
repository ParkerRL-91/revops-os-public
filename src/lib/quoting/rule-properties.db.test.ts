// @vitest-environment node
/**
 * A section or pricing rule on a deal property outside DEAL_PROPERTIES evaluates against
 * the live value in every path (section evaluation, pricing preview, reprice). The fake reader
 * returns only the properties it is asked for, as HubSpot does.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/lib/quoting/rule-properties.db.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";

const TIER_GOLD = { op: "EQ", source: "deal", property: "region_tier", value: "gold" };

describe.skipIf(!hasTestDb)("rule-referenced deal properties reach every evaluation path", () => {
  let t: TestDatabase;
  let appDb: typeof import("@/lib/db");
  let p: typeof import("./pricing");
  let a: typeof import("./assembly");
  let content: typeof import("./content");
  let orgA: string, orgB: string, userA: string, userB: string;

  const ctx = (orgId: string, userId: string) => ({ orgId, userId, hubId: "hub", role: "admin" as const, ownerHubspotId: null });

  function liveReader(deal: Record<string, string>) {
    const pick = (record: Record<string, string>, names: string[]) =>
      Object.fromEntries(names.filter((n) => n in record).map((n) => [n, record[n]]));
    return {
      getDeal: vi.fn(async (_id: string, properties: string[]) => ({
        properties: pick(deal, properties),
        associations: { line_items: { results: [{ id: "L1" }] } },
      })),
      getCompany: vi.fn(async () => ({ properties: {} })),
      batchReadLineItems: vi.fn(async () => [
        { id: "L1", properties: { hs_sku: "Seat-Std-50", name: "License", price: "1000", quantity: "1", amount: "1000" } },
      ]),
      batchUpdateLineItems: vi.fn(async (inputs: { id: string; properties: Record<string, string> }[]) => (void inputs, [] as unknown[])),
      updateDeal: vi.fn(async () => ({})),
    };
  }

  async function addSection(orgId: string, key: string, rule: unknown) {
    await content.createSection(orgId, { sectionKey: key, name: key, body: "<p>x</p>", ruleJson: rule, sortOrder: 1, defaultOn: false, active: true, notes: null });
  }

  beforeAll(async () => {
    t = await createTestDatabase("revops_quoting_rule_props");
    appDb = await bindAppDb(t.url);
    p = await import("./pricing");
    a = await import("./assembly");
    content = await import("./content");
    const { writeValidatedConfigSection: write } = await import("@/lib/config/write-section");
    orgA = await seedOrg(t.sql, { name: "Rule props A" });
    orgB = await seedOrg(t.sql, { name: "Rule props B" });
    userA = await seedUser(t.sql, orgA);
    userB = await seedUser(t.sql, orgB);
    for (const [org, user] of [[orgA, userA], [orgB, userB]] as const) {
      const partial = { enabled: { revops: true, gtm: false, quoting: true }, quotingPricing: true };
      expect((await write({ ctx: ctx(org, user), key: "modules", partial })).ok).toBe(true);
    }
  }, 180_000);

  afterAll(async () => {
    await appDb?.client?.end?.({ timeout: 5 }).catch(() => {});
    await t?.drop();
  });

  beforeEach(async () => {
    await t.sql`DELETE FROM quoting_pricing_runs`;
    await t.sql`DELETE FROM quoting_pricing_rules`;
    await t.sql`DELETE FROM quoting_sections`;
    await addSection(orgA, "gold_terms", TIER_GOLD);
    await p.createPricingRule({
      orgId: orgA,
      userId: userA,
      input: { name: "Gold 10% off", description: null, active: true, priority: 10, ruleJson: { schemaVersion: 1, when: TIER_GOLD, appliesTo: { skuPrefix: "Seat-" }, action: { type: "discount", percent: 10 } } },
    });
    await addSection(orgB, "b_only", { op: "EQ", source: "company", property: "org_b_secret_field", value: "y" });
  });

  it("a section rule on region_tier matches the live deal", async () => {
    const reader = liveReader({ deal_currency_code: "USD", region_tier: "gold" });
    const evaluation = await a.evaluateDeal(orgA, reader, "D1");
    expect(evaluation.sections.find((s) => s.sectionId === "gold_terms")).toMatchObject({ matched: true });
    expect(evaluation.sections.find((s) => s.sectionId === "gold_terms")?.error).toBeUndefined();
  });

  it("the pricing preview applies a pricing rule conditioned on region_tier", async () => {
    const pricing = await p.computeDealPricing(orgA, liveReader({ deal_currency_code: "USD", region_tier: "gold" }), "D2");
    expect(pricing.lines[0].computedUnitPrice).toBe(900);
    const other = await p.computeDealPricing(orgA, liveReader({ deal_currency_code: "USD", region_tier: "silver" }), "D2");
    expect(other.lines[0].computedUnitPrice).toBe(1000);
  });

  it("the preview also loads the properties an unsaved draft rule reads", async () => {
    const draft = { id: "draft", name: "draft", priority: 1, active: true, rule_json: { schemaVersion: 1, when: { op: "EQ", property: "draft_only_flag", value: "yes" }, appliesTo: { skuPrefix: "Seat-" }, action: { type: "discount", percent: 50 } } };
    const pricing = await p.computeDealPricing(orgA, liveReader({ deal_currency_code: "USD", draft_only_flag: "yes" }), "D5", { rulesOverride: [draft as never] });
    expect(pricing.lines[0].computedUnitPrice).toBe(500);
  });

  it("reprice writes the price the rule on region_tier computes", async () => {
    const reader = liveReader({ deal_currency_code: "USD", region_tier: "gold" });
    const run = await p.repriceDeal(orgA, reader, "D3", "manual");
    expect(run.status).toBe("WRITTEN");
    expect(reader.batchUpdateLineItems).toHaveBeenCalledWith([{ id: "L1", properties: { price: "900" } }]);
  });

  it("collects only the calling org's rule properties", async () => {
    const reader = liveReader({ deal_currency_code: "USD", region_tier: "gold" });
    await a.evaluateDeal(orgA, reader, "D4");
    const requested = reader.getDeal.mock.calls[0][1] as string[];
    expect(requested).toContain("region_tier");
    expect(requested).not.toContain("org_b_secret_field");
    expect(await p.loadRuleReferencedProperties(orgB)).toEqual({ deal: [], company: ["org_b_secret_field"] });
  });
});
