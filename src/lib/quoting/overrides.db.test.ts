// @vitest-environment node
/**
 * Pinned price overrides on Postgres: approval requirement from the approval config,
 * who may decide, reject-unpins, expiry and org isolation. HubSpot is a mock.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/lib/quoting/overrides.db.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";

const RULE = { schemaVersion: 1, when: null, appliesTo: { skuPrefix: "Seat-" }, action: { type: "discount", percent: 10 } };

describe.skipIf(!hasTestDb)("quoting price overrides", () => {
  let t: TestDatabase;
  let appDb: typeof import("@/lib/db");
  let p: typeof import("./pricing");
  let ov: typeof import("./overrides");
  let orgA: string, orgB: string;
  let adminA: string, repA: string, mgrA: string, adminB: string, mgrB: string;

  const ctx = (orgId: string, userId: string) => ({ orgId, userId, hubId: "hub", role: "admin" as const, ownerHubspotId: null });
  const input = (price = 700, lineItemId = "L1") => ({ dealId: "D1", lineItemId, sku: "Seat-Std-50", overridePrice: price, currency: "USD", reason: "negotiated" });

  function client() {
    return {
      getDeal: vi.fn(async () => ({ properties: { deal_currency_code: "USD" }, associations: { line_items: { results: [{ id: "L1" }] } } })),
      getCompany: vi.fn(async () => ({ properties: {} })),
      batchReadLineItems: vi.fn(async () => [{ id: "L1", properties: { hs_sku: "Seat-Std-50", price: "1000", quantity: "1", amount: "1000" } }]),
      batchUpdateLineItems: vi.fn(async () => []),
    };
  }

  const create = async (orgId: string, userId: string, price = 700) => {
    const r = await ov.createPriceOverride({ orgId, userId, reader: client(), input: input(price) });
    if ("error" in r) throw new Error(r.error);
    return r;
  };

  beforeAll(async () => {
    t = await createTestDatabase("revops_quoting_overrides");
    appDb = await bindAppDb(t.url);
    p = await import("./pricing");
    ov = await import("./overrides");
    const { writeValidatedConfigSection: write } = await import("@/lib/config/write-section");
    orgA = await seedOrg(t.sql, { name: "Overrides A" });
    orgB = await seedOrg(t.sql, { name: "Overrides B" });
    adminA = await seedUser(t.sql, orgA, { role: "admin" });
    repA = await seedUser(t.sql, orgA, { role: "viewer" });
    mgrA = await seedUser(t.sql, orgA, { role: "manager" });
    adminB = await seedUser(t.sql, orgB, { role: "admin" });
    mgrB = await seedUser(t.sql, orgB, { role: "manager" });
    for (const [org, user] of [[orgA, adminA], [orgB, adminB]] as const) {
      expect((await write({ ctx: ctx(org, user), key: "modules", partial: { enabled: { revops: true, gtm: false, quoting: true }, quotingPricing: true } })).ok).toBe(true);
      await p.createPricingRule({ orgId: org, userId: user, input: { name: "10% off", description: null, active: true, priority: 1, ruleJson: RULE } });
    }
  }, 180_000);

  afterAll(async () => {
    await appDb?.client?.end?.({ timeout: 5 }).catch(() => {});
    await t?.drop();
  });

  beforeEach(async () => {
    await t.sql`DELETE FROM quoting_price_overrides`;
    await t.sql`DELETE FROM quoting_pricing_runs`;
    await t.sql`UPDATE quoting_settings SET require_approval_on_override = true`;
  });

  it("creates a PENDING pin that requires approval and reports the delta against the engine price", async () => {
    const r = await create(orgA, repA);
    expect(r.override).toMatchObject({ status: "PENDING", currency: "USD", orgId: orgA });
    expect(Number(r.override.overridePrice)).toBe(700);
    expect(r.enginePrice).toBe(900);
    expect(r.overrideDelta).toBe(-200);
    expect(r.approval.required).toBe(true);
    expect(r.approval.reasons[0]).toMatch(/price override pins USD 700\.00/);
  });

  it("does not require approval when the org setting is off", async () => {
    await t.sql`UPDATE quoting_settings SET require_approval_on_override = false WHERE org_id = ${orgA}`;
    expect((await create(orgA, repA)).approval.required).toBe(false);
  });

  it("refuses to pin a line that is not on the deal", async () => {
    const r = await ov.createPriceOverride({ orgId: orgA, userId: repA, reader: client(), input: input(700, "L99") });
    expect(r).toEqual({ error: "line_item_not_on_deal" });
  });

  it("a rep who is not an approver cannot decide, the creator cannot self-approve, a manager can", async () => {
    const { override } = await create(orgA, repA);
    const decide = (actorUserId: string, actorRole: string, decision: "approve" | "reject" = "approve") =>
      ov.decidePriceOverride({ orgId: orgA, overrideId: override.id, actorUserId, actorRole, decision });
    expect(await decide(repA, "viewer")).toEqual({ ok: false, reason: "not_an_approver" });
    const mgrOwn = await create(orgA, mgrA);
    expect(await ov.decidePriceOverride({ orgId: orgA, overrideId: mgrOwn.override.id, actorUserId: mgrA, actorRole: "manager", decision: "approve" })).toEqual({
      ok: false,
      reason: "self_approval_not_allowed",
    });
    const ok = await decide(mgrA, "manager");
    expect(ok).toMatchObject({ ok: true, override: { status: "APPROVED" } });
    expect(await decide(mgrA, "manager")).toEqual({ ok: false, reason: "not_pending" });
  });

  it("an approved pin stays pinned and a rejected pin unpins so reprice restores the engine price", async () => {
    const approved = await create(orgA, repA);
    await ov.decidePriceOverride({ orgId: orgA, overrideId: approved.override.id, actorUserId: mgrA, actorRole: "manager", decision: "approve" });
    const c1 = client();
    const run1 = await p.repriceDeal(orgA, c1, "D1", "card");
    expect(run1.pricing.lines[0]).toMatchObject({ overridden: true, computedUnitPrice: 700 });
    expect(c1.batchUpdateLineItems).not.toHaveBeenCalled();
    expect(run1.status).toBe("NOOP");

    await t.sql`UPDATE quoting_price_overrides SET status = 'PENDING', resolved_at = NULL`;
    await ov.decidePriceOverride({ orgId: orgA, overrideId: approved.override.id, actorUserId: mgrA, actorRole: "manager", decision: "reject" });
    const c2 = client();
    const run2 = await p.repriceDeal(orgA, c2, "D1", "card");
    expect(run2.status).toBe("WRITTEN");
    expect(c2.batchUpdateLineItems).toHaveBeenCalledWith([{ id: "L1", properties: { price: "900" } }]);
  });

  it("expiry unpins every still-pinning override on the deal and leaves other deals alone", async () => {
    await create(orgA, repA);
    await t.sql`INSERT INTO quoting_price_overrides (org_id, deal_id, line_item_id, override_price, currency, reason, created_by_user_id, status)
                VALUES (${orgA}, 'D2', 'L1', 10, 'USD', 'x', ${repA}, 'APPROVED')`;
    expect(await ov.expireOverridesForDeal(orgA, "D1")).toBe(1);
    expect(await ov.expireOverridesForDeal(orgA, "D1")).toBe(0);
    const rows = await t.sql<{ deal_id: string; status: string }[]>`SELECT deal_id, status FROM quoting_price_overrides ORDER BY deal_id`;
    expect(rows).toEqual([{ deal_id: "D1", status: "EXPIRED" }, { deal_id: "D2", status: "APPROVED" }]);
  });

  it("another org cannot decide, expire or be pinned by an override of this org", async () => {
    const { override } = await create(orgA, repA);
    expect(await ov.decidePriceOverride({ orgId: orgB, overrideId: override.id, actorUserId: mgrB, actorRole: "manager", decision: "approve" })).toEqual({
      ok: false,
      reason: "not_found",
    });
    expect(await ov.expireOverridesForDeal(orgB, "D1")).toBe(0);
    expect(await p.loadPinningOverrides(orgB, "D1")).toEqual([]);
    expect((await p.loadPinningOverrides(orgA, "D1")).map((o) => o.id)).toEqual([override.id]);
    const pricingB = await p.computeDealPricing(orgB, client(), "D1");
    expect(pricingB.lines[0].overridden).toBe(false);
  });

  it("rounds a sub-cent override price once so stored price, audit and delta agree", async () => {
    expect(ov.validateOverrideInput(input(10.006)).value?.overridePrice).toBe(10.01);
    expect(ov.validateOverrideInput({ ...input(), overridePrice: "10.004" }).value?.overridePrice).toBe(10);
    const r = await ov.createPriceOverride({ orgId: orgA, userId: repA, reader: client(), input: input(700.006) });
    if ("error" in r) throw new Error(r.error);
    expect(r.override.overridePrice).toBe("700.01");
    expect(r.overrideDelta).toBe(-199.99);
    const [audit] = await t.sql`SELECT changes FROM audit_log WHERE entity_id = ${r.override.id}`;
    expect(audit.changes.overridePrice.after).toBe(700.01);
    expect(r.approval.reasons[0]).toMatch(/USD 700\.01/);
  });

  it("validates override input: reason required, non-negative price, 3-letter currency", () => {
    expect(ov.validateOverrideInput({ dealId: "D1", lineItemId: "L1", overridePrice: "12.5", currency: "usd", reason: " r " }).value).toMatchObject({
      overridePrice: 12.5,
      reason: "r",
    });
    const { errors } = ov.validateOverrideInput({ dealId: "", lineItemId: "L1", overridePrice: -1, currency: "US", reason: "" });
    expect(Object.keys(errors).sort()).toEqual(["currency", "dealId", "overridePrice", "reason"]);
  });
});
