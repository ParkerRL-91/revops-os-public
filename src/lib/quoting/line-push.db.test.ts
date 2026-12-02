// @vitest-environment node
/**
 * Line push on Postgres: role rule, approval block and withdrawal, HubSpot-changed
 * conflicts, resumable partial failure, override expiry, read-back verification, write-through and
 * the staged total equalling HubSpot's total after the push. HubSpot is an in-memory fake.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/lib/quoting/line-push.db.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";
import type { PushHubSpot } from "./line-push";
import type { StagedLine } from "./staged-lines";

type Props = Record<string, string>;

interface FakeState {
  deal: Props;
  lines: Map<string, Props>;
  products: Map<string, Props>;
  nextId: number;
  failCreateAt: number | null;
  ignoreQuantityUpdates: boolean;
  writes: number;
}

function fakeHubSpot(state: FakeState): PushHubSpot {
  const amountOf = (p: Props) => String(Math.round(Number(p.price) * Number(p.quantity) * 100) / 100);
  return {
    getDeal: async () => ({ properties: state.deal, associations: { line_items: { results: [...state.lines.keys()].map((id) => ({ id })) } } }),
    getCompany: async () => ({ properties: {} }),
    batchReadLineItems: async (ids) => ids.filter((id) => state.lines.has(id)).map((id) => ({ id, properties: { ...state.lines.get(id)! } })),
    batchUpdateLineItems: async (inputs) => {
      state.writes++;
      for (const { id, properties } of inputs) {
        const current = state.lines.get(id);
        if (!current) continue;
        const next = { ...current, ...properties };
        if (state.ignoreQuantityUpdates) next.quantity = current.quantity;
        next.amount = amountOf(next);
        state.lines.set(id, next);
      }
      return [];
    },
    createLineItemOnDeal: async (_dealId, properties) => {
      state.writes++;
      if (state.failCreateAt !== null && state.nextId === state.failCreateAt) throw new Error("HubSpot 500");
      const id = String(state.nextId++);
      state.lines.set(id, { ...properties, amount: amountOf(properties) });
      return { id };
    },
    batchArchiveLineItems: async (ids) => {
      state.writes++;
      for (const id of ids) state.lines.delete(id);
    },
    getProperties: async () => ({ results: [{ name: "price" }, { name: "hs_price_aud" }] }),
    getObjects: async () => ({ results: [...state.products].map(([id, properties]) => ({ id, properties })) }),
    batchReadObjects: async (_type, ids) => ids.filter((id) => state.products.has(id)).map((id) => ({ id, properties: state.products.get(id)! })),
  };
}

const RULE = { schemaVersion: 1, when: null, appliesTo: { all: true }, action: { type: "discount", percent: 10 } };

describe.skipIf(!hasTestDb)("line push", () => {
  let t: TestDatabase;
  let appDb: typeof import("@/lib/db");
  let push: typeof import("./line-push");
  let approvals: typeof import("./approvals");
  let staged: typeof import("./staged-pricing");
  let orgA: string, orgB: string, adminA: string, adminB: string, creator: string, otherRep: string, ownerRep: string, manager: string;
  let state: FakeState;

  const ctx = (orgId: string, userId: string) => ({ orgId, userId, hubId: "hub", role: "admin" as const, ownerHubspotId: null });

  async function setPricing(org: string, user: string, on: boolean) {
    const { writeValidatedConfigSection: write } = await import("@/lib/config/write-section");
    expect((await write({ ctx: ctx(org, user), key: "modules", partial: { enabled: { revops: true, gtm: false, quoting: true }, quotingPricing: on } })).ok).toBe(true);
  }

  async function quoteWith(lines: StagedLine[], createdBy = creator, org = orgA): Promise<{ id: string; dealId: string; createdByUserId: string; payload: unknown }> {
    const [row] = await t.sql<{ id: string }[]>`
      INSERT INTO quoting_quotes (org_id, deal_id, created_by_user_id, name, payload)
      VALUES (${org}, 'D1', ${createdBy}, 'Main quote', ${t.sql.json({ lines } as never)}) RETURNING id`;
    return { id: row.id, dealId: "D1", createdByUserId: createdBy, payload: { lines } };
  }

  async function savedLines(quoteId: string): Promise<StagedLine[]> {
    const [row] = await t.sql<{ payload: { lines: StagedLine[] } }[]>`SELECT payload FROM quoting_quotes WHERE id = ${quoteId}`;
    return row.payload.lines;
  }

  const liveStaged = (id: string, over: Partial<StagedLine> = {}): StagedLine => {
    const p = state.lines.get(id)!;
    return {
      key: `hs_${id}`,
      hubspotId: id,
      productId: p.hs_product_id ?? "",
      sku: p.hs_sku ?? "",
      name: p.name,
      quantity: Number(p.quantity),
      startDate: p.hs_recurring_billing_start_date ?? null,
      uplift: null,
      baseline: { quantity: Number(p.quantity), price: Number(p.price), startDate: p.hs_recurring_billing_start_date ?? null },
      removed: false,
      ...over,
    };
  };
  const newLine = (key: string, productId: string, over: Partial<StagedLine> = {}): StagedLine => ({
    key,
    hubspotId: null,
    productId,
    sku: "",
    name: "",
    quantity: 1,
    startDate: "2035-01-01",
    uplift: null,
    baseline: null,
    removed: false,
    ...over,
  });

  beforeAll(async () => {
    t = await createTestDatabase("revops_quoting_line_push");
    appDb = await bindAppDb(t.url);
    push = await import("./line-push");
    approvals = await import("./approvals");
    staged = await import("./staged-pricing");
    const pricing = await import("./pricing");
    orgA = await seedOrg(t.sql, { name: "Push A" });
    orgB = await seedOrg(t.sql, { name: "Push B" });
    adminA = await seedUser(t.sql, orgA, { role: "admin" });
    adminB = await seedUser(t.sql, orgB, { role: "admin" });
    creator = await seedUser(t.sql, orgA, { role: "viewer" });
    otherRep = await seedUser(t.sql, orgA, { role: "viewer" });
    ownerRep = await seedUser(t.sql, orgA, { role: "viewer" });
    manager = await seedUser(t.sql, orgA, { role: "manager" });
    await t.sql`UPDATE users SET hubspot_owner_id = 'OWNER-1' WHERE id = ${ownerRep}`;
    for (const [org, user] of [[orgA, adminA], [orgB, adminB]] as const) {
      await setPricing(org, user, true);
      await pricing.createPricingRule({ orgId: org, userId: user, input: { name: "10% off", description: null, active: true, priority: 1, ruleJson: RULE } });
    }
  }, 180_000);

  afterAll(async () => {
    await appDb?.client?.end?.({ timeout: 5 }).catch(() => {});
    await t?.drop();
  });

  beforeEach(async () => {
    await t.sql`DELETE FROM quoting_approvals`;
    await t.sql`DELETE FROM quoting_quote_builds`;
    await t.sql`DELETE FROM quoting_quotes`;
    await t.sql`DELETE FROM quoting_price_overrides`;
    await t.sql`DELETE FROM quoting_pricing_runs`;
    await t.sql`DELETE FROM quoting_line_terms`;
    await t.sql`DELETE FROM crm_associations`;
    await t.sql`DELETE FROM crm_objects`;
    await setPricing(orgA, adminA, true);
    state = {
      deal: { dealname: "Acme", deal_currency_code: "AUD", hubspot_owner_id: "OWNER-1" },
      lines: new Map<string, Props>([
        ["11", { name: "Setup", hs_sku: "SET", hs_product_id: "900", quantity: "1", price: "1000", amount: "1000" }],
        ["12", { name: "Users", hs_sku: "USR", hs_product_id: "901", quantity: "10", price: "100", amount: "1000", hs_recurring_billing_start_date: "2035-01-01", recurringbillingfrequency: "annually" }],
      ]),
      products: new Map<string, Props>([
        ["902", { name: "Platform Fee", hs_sku: "PLT", price: "40000", hs_price_aud: "50000", recurringbillingfrequency: "annually", hs_recurring_billing_period: "P12M" }],
      ]),
      nextId: 100,
      failCreateAt: null,
      ignoreQuantityUpdates: false,
      writes: 0,
    };
  });

  const callerOf = (userId: string, role: string, hubspotOwnerId: string | null = null) => ({ userId, role, hubspotOwnerId });

  it("creates, updates and archives, reprices, and leaves HubSpot holding the staged total to the cent", async () => {
    const lines = [
      liveStaged("11", { removed: true }),
      liveStaged("12", { quantity: 20 }),
      newLine("n1", "902", { name: "Platform Fee – Year 1" }),
      newLine("n2", "902", { name: "Platform Fee – Year 2", startDate: "2036-01-01", uplift: { percent: 3, year: 1 } }),
    ];
    const quote = await quoteWith(lines);
    const client = fakeHubSpot(state);
    const before = await staged.priceStagedLines(orgA, client, client, "D1", lines);
    expect(before.problems).toEqual([]);

    const outcome = await push.pushStagedLines({ orgId: orgA, caller: callerOf(creator, "viewer"), quote, client });
    expect(outcome.status).toBe("pushed");
    if (outcome.status !== "pushed") return;
    expect([outcome.created.length, outcome.updated, outcome.archived, outcome.repriceStatus]).toEqual([2, 1, 1, "WRITTEN"]);

    const hubspotTotal = [...state.lines.values()].reduce((sum, p) => sum + Math.round(Number(p.amount) * 100), 0) / 100;
    expect(hubspotTotal).toBe(before.totals.computed);
    expect(state.lines.has("11")).toBe(false);
    expect(state.lines.get("12")).toMatchObject({ quantity: "20", price: "90" });
    expect(state.lines.get("100")).toMatchObject({
      name: "Platform Fee – Year 1",
      price: "45000",
      hs_product_id: "902",
      hs_sku: "PLT",
      hs_line_item_currency_code: "AUD",
      recurringbillingfrequency: "annually",
      hs_recurring_billing_period: "P12M",
      hs_recurring_billing_start_date: "2035-01-01",
    });
    expect(state.lines.get("101")).toMatchObject({ price: "46350", hs_recurring_billing_start_date: "2036-01-01" });
    expect(state.deal).not.toHaveProperty("amount");
    const [run] = await t.sql<{ trigger: string; status: string }[]>`SELECT trigger, status FROM quoting_pricing_runs WHERE org_id = ${orgA}`;
    expect(run).toEqual({ trigger: "push", status: "WRITTEN" });
  });

  it("restages the draft from HubSpot and writes the synced rows through", async () => {
    const quote = await quoteWith([liveStaged("11", { removed: true }), liveStaged("12"), newLine("n1", "902")]);
    await t.sql`INSERT INTO crm_objects (org_id, object_type, hubspot_id, properties) VALUES (${orgA}, 'line_items', '11', '{"name":"Setup"}'::jsonb), (${orgA}, 'line_items', '12', '{"name":"Users","hs_term_in_months":"12"}'::jsonb)`;
    await t.sql`INSERT INTO crm_associations (org_id, from_object_type, from_object_id, to_object_type, to_object_id) VALUES (${orgA}, 'deals', 'D1', 'line_items', '11')`;
    await t.sql`INSERT INTO crm_objects (org_id, object_type, hubspot_id, properties) VALUES (${orgB}, 'line_items', '11', '{"name":"Org B line"}'::jsonb)`;

    await push.pushStagedLines({ orgId: orgA, caller: callerOf(creator, "viewer"), quote, client: fakeHubSpot(state) });

    const rows = await t.sql<{ hubspot_id: string; properties: Props }[]>`SELECT hubspot_id, properties FROM crm_objects WHERE org_id = ${orgA} ORDER BY hubspot_id`;
    expect(rows.map((r) => r.hubspot_id)).toEqual(["100", "12"]);
    expect(rows.find((r) => r.hubspot_id === "12")?.properties).toMatchObject({ price: "90", hs_term_in_months: "12" });
    const assoc = await t.sql<{ to_object_id: string }[]>`SELECT to_object_id FROM crm_associations WHERE org_id = ${orgA} AND from_object_id = 'D1' ORDER BY to_object_id`;
    expect(assoc.map((a) => a.to_object_id)).toEqual(["100", "12"]);
    expect((await t.sql`SELECT 1 FROM crm_objects WHERE org_id = ${orgB} AND hubspot_id = '11'`).length).toBe(1);

    const restaged = await savedLines(quote.id);
    expect(restaged.map((l) => [l.hubspotId, l.removed, l.baseline?.price])).toEqual([
      ["12", false, 90],
      ["100", false, 45000],
    ]);
  });

  it("refuses while any quote on the deal is awaiting approval, and pushes once the approval is withdrawn", async () => {
    const quote = await quoteWith([liveStaged("11"), liveStaged("12", { quantity: 5 })]);
    const other = await quoteWith([], creator);
    await t.sql`UPDATE quoting_quotes SET name = 'Option B' WHERE id = ${other.id}`;
    const [build] = await t.sql<{ id: string }[]>`
      INSERT INTO quoting_quote_builds (org_id, build_key, deal_id, quote_id, approval_state, created_by_user_id)
      VALUES (${orgA}, 'bk-1', 'D1', ${other.id}, 'PENDING_APPROVAL', ${creator}) RETURNING id`;
    await t.sql`INSERT INTO quoting_approvals (org_id, build_id, step_order, content_hash) VALUES (${orgA}, ${build.id}, 0, 'h')`;

    const blocked = await push.pushStagedLines({ orgId: orgA, caller: callerOf(creator, "viewer"), quote, client: fakeHubSpot(state) });
    expect(blocked).toMatchObject({ status: "blocked_by_approval", quotes: [{ name: "Option B", state: "PENDING_APPROVAL", buildId: build.id }] });
    expect(state.writes).toBe(0);

    expect(await approvals.withdrawApproval({ orgId: orgB, buildId: build.id })).toEqual({ ok: false, reason: "not_found" });
    expect(await approvals.withdrawApproval({ orgId: orgA, buildId: build.id })).toEqual({ ok: true, previousState: "PENDING_APPROVAL", dealId: "D1" });
    const [after] = await t.sql<{ approval_state: string }[]>`SELECT approval_state FROM quoting_quote_builds WHERE id = ${build.id}`;
    expect(after.approval_state).toBe("DRAFT");
    expect((await t.sql`SELECT 1 FROM quoting_approvals WHERE build_id = ${build.id}`).length).toBe(0);
    expect(await approvals.withdrawApproval({ orgId: orgA, buildId: build.id })).toEqual({ ok: false, reason: "not_withdrawable" });

    const pushed = await push.pushStagedLines({ orgId: orgA, caller: callerOf(creator, "viewer"), quote, client: fakeHubSpot(state) });
    expect(pushed.status).toBe("pushed");
  });

  it("lets the creator, the deal owner and a manager push, and refuses any other rep", async () => {
    const lines = [liveStaged("11"), liveStaged("12")];
    const quote = await quoteWith(lines);
    expect((await push.pushStagedLines({ orgId: orgA, caller: callerOf(otherRep, "viewer", "OWNER-2"), quote, client: fakeHubSpot(state) })).status).toBe("forbidden");
    expect(state.writes).toBe(0);
    for (const caller of [callerOf(ownerRep, "viewer", "OWNER-1"), callerOf(manager, "manager"), callerOf(creator, "viewer")]) {
      const fresh = await quoteWith([liveStaged("11"), liveStaged("12")]);
      expect((await push.pushStagedLines({ orgId: orgA, caller, quote: fresh, client: fakeHubSpot(state) })).status).toBe("pushed");
    }
  });

  it("refuses when a line was added in HubSpot after staging, and writes nothing", async () => {
    const quote = await quoteWith([liveStaged("11"), liveStaged("12")]);
    state.lines.set("13", { name: "Added by hand", quantity: "1", price: "5", amount: "5" });
    const outcome = await push.pushStagedLines({ orgId: orgA, caller: callerOf(creator, "viewer"), quote, client: fakeHubSpot(state) });
    expect(outcome).toEqual({ status: "conflict", conflicts: [{ hubspotId: "13", name: "Added by hand", reason: "added_in_hubspot" }] });
    expect(state.writes).toBe(0);
  });

  it("saves each created line before the next, so a retry after a failure does not create it twice", async () => {
    const quote = await quoteWith([liveStaged("11"), liveStaged("12"), newLine("n1", "902"), newLine("n2", "902", { startDate: "2036-01-01" })]);
    state.failCreateAt = 101;
    const error = await push.pushStagedLines({ orgId: orgA, caller: callerOf(creator, "viewer"), quote, client: fakeHubSpot(state) }).catch((e) => e);
    expect(error).toBeInstanceOf(push.LinePushFailedError);
    expect(error.completed).toEqual({ created: 1, createTotal: 2, updated: false, archived: false, repriced: false });
    const saved = await savedLines(quote.id);
    expect(saved.find((l) => l.key === "n1")?.hubspotId).toBe("100");
    expect(saved.find((l) => l.key === "n2")?.hubspotId).toBeNull();

    state.failCreateAt = null;
    const retry = await push.pushStagedLines({ orgId: orgA, caller: callerOf(creator, "viewer"), quote: { ...quote, payload: { lines: saved } }, client: fakeHubSpot(state) });
    expect(retry.status).toBe("pushed");
    expect([...state.lines.keys()].sort()).toEqual(["100", "101", "11", "12"]);
  });

  it("expires the PENDING and APPROVED overrides pinned to an archived line", async () => {
    const quote = await quoteWith([liveStaged("11", { removed: true }), liveStaged("12")]);
    for (const [line, status] of [["11", "PENDING"], ["11", "APPROVED"], ["12", "PENDING"]] as const) {
      await t.sql`INSERT INTO quoting_price_overrides (org_id, deal_id, line_item_id, override_price, currency, reason, created_by_user_id, status)
                  VALUES (${orgA}, 'D1', ${line}, 50, 'AUD', 'r', ${creator}, ${status})`;
    }
    await push.pushStagedLines({ orgId: orgA, caller: callerOf(creator, "viewer"), quote, client: fakeHubSpot(state) });
    const rows = await t.sql<{ line_item_id: string; status: string }[]>`SELECT line_item_id, status FROM quoting_price_overrides ORDER BY line_item_id, created_at`;
    expect(rows.map((r) => [r.line_item_id, r.status])).toEqual([["11", "EXPIRED"], ["11", "EXPIRED"], ["12", "PENDING"]]);
  });

  it("reports the push as unverified, naming the line, when HubSpot does not take a change", async () => {
    const quote = await quoteWith([liveStaged("11"), liveStaged("12", { quantity: 20 })]);
    state.ignoreQuantityUpdates = true;
    const outcome = await push.pushStagedLines({ orgId: orgA, caller: callerOf(creator, "viewer"), quote, client: fakeHubSpot(state) });
    expect(outcome.status).toBe("verify_failed");
    if (outcome.status !== "verify_failed") return;
    expect(outcome.mismatches).toContainEqual({ hubspotId: "12", name: "Users", field: "quantity", expected: "20", actual: "10" });
  });

  it("with pricing off, creates lines at catalog price and skips the reprice", async () => {
    await setPricing(orgA, adminA, false);
    const quote = await quoteWith([liveStaged("11"), liveStaged("12"), newLine("n1", "902")]);
    const outcome = await push.pushStagedLines({ orgId: orgA, caller: callerOf(creator, "viewer"), quote, client: fakeHubSpot(state) });
    expect(outcome).toMatchObject({ status: "pushed", repriceStatus: "SKIPPED", runId: null });
    expect(state.lines.get("100")?.price).toBe("50000");
    expect(state.lines.get("12")?.price).toBe("100");
    expect((await t.sql`SELECT 1 FROM quoting_pricing_runs`).length).toBe(0);
  });

  it("stores each created multi-year line's year and uplift, scoped to the org", async () => {
    const quote = await quoteWith([
      liveStaged("11"),
      liveStaged("12"),
      newLine("y1", "902", { name: "Platform Fee – Year 1", uplift: { percent: 3, year: 0 } }),
      newLine("y2", "902", { name: "Platform Fee – Year 2", startDate: "2036-01-01", uplift: { percent: 3, year: 1 } }),
      newLine("plain", "902", { startDate: "2037-01-01" }),
    ]);
    expect((await push.pushStagedLines({ orgId: orgA, caller: callerOf(creator, "viewer"), quote, client: fakeHubSpot(state) })).status).toBe("pushed");
    const rows = await t.sql<{ org_id: string; line_item_id: string; deal_id: string; uplift_percent: string; year_index: number; source: string }[]>`
      SELECT org_id, line_item_id, deal_id, uplift_percent, year_index, source FROM quoting_line_terms ORDER BY line_item_id`;
    expect(rows.map((r) => [r.org_id === orgA, r.line_item_id, r.deal_id, r.uplift_percent, r.year_index, r.source])).toEqual([
      [true, "100", "D1", "3.00", 0, "push"],
      [true, "101", "D1", "3.00", 1, "push"],
    ]);
  });

  it("stops before repricing when the terms cannot be stored, keeping the created line id in the draft", async () => {
    const quote = await quoteWith([liveStaged("11"), liveStaged("12"), newLine("y2", "902", { uplift: { percent: 3, year: 1 } })]);
    await t.sql`ALTER TABLE quoting_line_terms RENAME TO quoting_line_terms_unavailable`;
    try {
      const error = await push.pushStagedLines({ orgId: orgA, caller: callerOf(creator, "viewer"), quote, client: fakeHubSpot(state) }).catch((e) => e);
      expect(error).toBeInstanceOf(push.LinePushFailedError);
      expect(error.completed).toEqual({ created: 1, createTotal: 1, updated: false, archived: false, repriced: false });
    } finally {
      await t.sql`ALTER TABLE quoting_line_terms_unavailable RENAME TO quoting_line_terms`;
    }
    expect((await savedLines(quote.id)).find((l) => l.key === "y2")?.hubspotId).toBe("100");
    expect((await t.sql`SELECT 1 FROM quoting_pricing_runs`).length).toBe(0);
  });
});
