// @vitest-environment node
/**
 * Overrides and approvals through the real /api/quoting routes on a fresh Postgres with a
 * fake HubSpot: a pin survives reprice; approve, reject and re-submit; a pin combined with
 * discounts and a total minimum; every combination of the four approval triggers; who may decide
 * (self-approval); the content-hash lock; and the export block.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";
import type { TenantContext } from "@/types";

vi.mock("@/lib/auth/with-tenant", () => ({ withTenant: vi.fn() }));
vi.mock("@/lib/hubspot/batch-update", () => ({ getHubSpotClient: vi.fn() }));
import { withTenant } from "@/lib/auth/with-tenant";
import { getHubSpotClient } from "@/lib/hubspot/batch-update";
import { body, call, dealRule, fakeHubspot, lines, world, type Json } from "./route-harness";

type Who = "rep" | "rep2" | "mgr" | "mgr2" | "admin";
const ROLE: Record<Who, TenantContext["role"]> = { rep: "viewer", rep2: "viewer", mgr: "manager", mgr2: "manager", admin: "admin" };

describe.skipIf(!hasTestDb)("overrides, approvals and the export lock", () => {
  let t: TestDatabase;
  let org: string;
  const u = {} as Record<Who, string>;
  const as = (who: Who) => vi.mocked(withTenant).mockResolvedValue({ orgId: org, userId: u[who], hubId: "hub", role: ROLE[who], ownerHubspotId: null });

  async function settings(input: Record<string, unknown>) {
    as("admin");
    await body(await call("settings", "PUT", { body: { requireApprovalAlways: false, requireApprovalOnOverride: false, chain: [{ approverUserId: u.mgr }], ...input } }), 200);
  }
  async function addRule(name: string, priority: number, ruleJson: unknown) {
    as("admin");
    return body(await call("pricing/rules", "POST", { body: { name, priority, active: true, ruleJson } }), 201);
  }
  const preview = async (dealId: string) => {
    as("rep");
    return body(await call("pricing/preview/[dealId]", "GET", { params: { dealId } }), 200);
  };
  async function override(who: Who, dealId: string, lineItemId: string, overridePrice: number, currency = "USD") {
    as(who);
    return body(await call("pricing/overrides", "POST", { body: { dealId, lineItemId, overridePrice, currency, reason: "negotiated" } }), 201);
  }
  async function decideOverride(who: Who, id: string, decision: "approve" | "reject") {
    as(who);
    return call("pricing/overrides/[id]/decide", "POST", { params: { id }, body: { decision } });
  }
  async function reprice(dealId: string) {
    as("mgr");
    return body(await call("pricing/reprice/[dealId]", "POST", { params: { dealId } }), 200);
  }
  /** HubSpot now holds what reprice wrote. */
  function applyWrites() {
    for (const batch of world.writes as Array<Array<{ id: string; properties: { price: string } }>>) {
      for (const w of batch) {
        const l = Object.values(world.deals).flatMap((d) => d.lines).find((x) => x.id === w.id)!;
        l.price = Number(w.properties.price);
      }
    }
    world.writes.length = 0;
  }
  async function newQuote(who: Who, dealId: string, payload: Record<string, unknown> = {}) {
    as(who);
    const q = (await body(await call("quotes", "POST", { body: { dealId, name: `Q ${dealId}` } }), 201)).quote;
    await body(await call("quotes/[quoteId]", "PUT", { params: { quoteId: q.id }, body: { payload: { details: { title: `Q ${dealId}` }, ...payload } } }), 200);
    return q.id as string;
  }
  let seq = 0;
  async function submit(who: Who, quoteId: string, key = `wf-${++seq}`) {
    as(who);
    const res = await call("approvals", "POST", { body: { quoteId, buildId: key } });
    return { res, key, json: (await res.json()) as Json };
  }
  async function decide(who: Who, buildRowId: string, decision: "approve" | "reject", reason?: string) {
    as(who);
    return call("approvals/[id]/decide", "POST", { params: { id: buildRowId }, body: { decision, reason } });
  }
  async function exportQuote(who: Who, quoteId: string, key: string) {
    as(who);
    const res = await call("export", "POST", { body: { quoteId, buildId: key } });
    return { status: res.status, json: (await res.json()) as Json };
  }

  beforeAll(async () => {
    t = await createTestDatabase("revops_quoting_workflow");
    await bindAppDb(t.url);
    const r = await import("@/lib/quoting/pdf/renderer");
    r.setPdfRenderer(new r.FakePdfRenderer());
    org = await seedOrg(t.sql, { name: "Workflow" });
    for (const who of Object.keys(ROLE) as Who[]) u[who] = await seedUser(t.sql, org, { role: ROLE[who] === "viewer" ? "viewer" : ROLE[who] });
    await t.sql`UPDATE users SET hubspot_owner_id = 'hs-1' WHERE id = ${u.rep}`;
    await t.sql`UPDATE organizations SET org_config = ${t.sql.json({ modules: { enabled: { revops: true, gtm: false, quoting: true }, quotingPricing: true } })} WHERE id = ${org}`;
    world.deals = {
      w1: { owner: "hs-1", name: "Pin and reprice", currency: "USD", lines: lines("w1", [["Seat-A", 1000, 1], ["Seat-B", 2000, 1]]) },
      w2: { owner: "hs-1", name: "Approve reject resubmit", currency: "USD", lines: lines("w2", [["Seat-A", 1000, 1]]) },
      w3: { owner: "hs-1", name: "Pin with discounts", currency: "USD", lines: lines("w3", [["Seat-A", 1000, 3], ["Seat-B", 500, 2], ["SVC", 300, 1]]) },
      w4: { owner: "hs-1", name: "Triggers", currency: "USD", lines: lines("w4", [["Seat-A", 1000, 10]]) },
      w5: { owner: "hs-1", name: "Lock", currency: "USD", lines: lines("w5", [["Seat-A", 1000, 2], ["SVC", 250, 1]]) },
    };
    vi.mocked(getHubSpotClient).mockImplementation(async () => fakeHubspot() as never);
    await addRule("w1 10%", 1, dealRule("w1", { skuPrefix: "Seat-" }, { type: "discount", percent: 10 }));
    await addRule("w2 10%", 1, dealRule("w2", { skuPrefix: "Seat-" }, { type: "discount", percent: 10 }));
    await addRule("w3 10%", 1, dealRule("w3", { all: true }, { type: "discount", percent: 10 }));
    await addRule("w3 50 off", 2, dealRule("w3", { skuPrefix: "Seat-" }, { type: "discount", amount: { USD: 50 } }));
    await addRule("w3 floor", 3, dealRule("w3", { all: true }, { type: "minimum", scope: "total", amount: { USD: 4000 } }));
    await addRule("w4 30%", 1, dealRule("w4", { all: true }, { type: "discount", percent: 30 }));
  }, 180_000);

  afterAll(async () => {
    await t?.drop();
  });

  beforeEach(async () => {
    world.writes.length = 0;
    vi.mocked(getHubSpotClient).mockImplementation(async () => fakeHubspot() as never);
    await settings({ requireApprovalOnOverride: true });
  });

  describe("price overrides", () => {
    it("a pinned override survives every reprice, pending and approved", async () => {
      const pin = await override("rep", "w1", "w1-1", 700);
      expect(pin.approval.required).toBe(true);
      expect(pin.override.status).toBe("PENDING");

      const first = await reprice("w1");
      expect(first).toMatchObject({ status: "WRITTEN", writtenCount: 1 });
      expect(world.writes).toEqual([[{ id: "w1-2", properties: { price: "1800" } }]]);
      applyWrites();

      expect(await reprice("w1")).toMatchObject({ status: "NOOP", writtenCount: 0 });
      expect((await decideOverride("mgr", pin.override.id, "approve")).status).toBe(200);
      expect(await reprice("w1")).toMatchObject({ status: "NOOP", writtenCount: 0 });
      expect(world.writes).toEqual([]);

      const p = await preview("w1");
      expect(p.lines.map((l: Json) => [l.lineItemId, l.overridden, l.computedUnitPrice, l.computedAmount])).toEqual([
        ["w1-1", true, 700, 700],
        ["w1-2", false, 1800, 1800],
      ]);
      expect(p.totals.computed).toBe(2500);
    });

    it("goes through reject, re-submit and approve, and only an eligible non-author decides", async () => {
      const first = await override("rep", "w2", "w2-1", 650);
      expect((await preview("w2")).lines[0]).toMatchObject({ overridden: true, computedUnitPrice: 650 });
      expect((await decideOverride("rep2", first.override.id, "approve")).status).toBe(403);
      expect((await decideOverride("mgr", first.override.id, "reject")).status).toBe(200);
      expect((await decideOverride("mgr", first.override.id, "approve")).status).toBe(409);
      // Rejected: unpinned, the engine price is back.
      expect((await preview("w2")).lines[0]).toMatchObject({ overridden: false, computedUnitPrice: 900 });

      const again = await override("rep", "w2", "w2-1", 800);
      expect(again.overrideDelta).toBe(-100);
      expect((await preview("w2")).lines[0]).toMatchObject({ overridden: true, computedUnitPrice: 800, enginePrice: 900 });
      expect((await decideOverride("mgr2", again.override.id, "approve")).status).toBe(200);
      expect((await preview("w2")).lines[0]).toMatchObject({ overridden: true, computedUnitPrice: 800 });

      const own = await override("mgr", "w2", "w2-1", 850);
      const self = await decideOverride("mgr", own.override.id, "approve");
      expect(self.status).toBe(403);
      expect((await self.json()).code).toBe("self_approval_not_allowed");
      const adminOwn = await override("admin", "w2", "w2-1", 860);
      expect((await decideOverride("admin", adminOwn.override.id, "approve")).status).toBe(200);
      // The newest pinning override wins: own (850) is still PENDING, but the admin's 860 is newer.
      expect((await preview("w2")).lines[0]).toMatchObject({ overridden: true, computedUnitPrice: 860 });
    });

    it("prices a pin beside stacked discounts and a total minimum, and the pin is not re-floored", async () => {
      // Engine: Seat-A 3000 -> 2700 - 50 = 2650; Seat-B 1000 -> 900 - 50 = 850; SVC 300 -> 270. Sum 3770,
      // floored to 4000: 230.00 split 16167 / 5185 / 1648 cents. Seat-B 901.85 over 2 units is lifted to
      // 450.93 each (a minimum lifted it), so 901.86.
      const before = await preview("w3");
      expect(before.lines.map((l: Json) => [l.computedUnitPrice, l.computedAmount])).toEqual([
        [937.23, 2811.69],
        [450.93, 901.86],
        [286.48, 286.48],
      ]);
      expect(before.totals.computed).toBe(4000.03);

      await override("rep", "w3", "w3-1", 800);
      const after = await preview("w3");
      expect(after.lines.map((l: Json) => [l.overridden, l.computedUnitPrice, l.computedAmount])).toEqual([
        [true, 800, 2400],
        [false, 450.93, 901.86],
        [false, 286.48, 286.48],
      ]);
      // The pin takes the quote under the 4,000 floor: the override's approval is the control.
      expect(after.totals.computed).toBe(3588.34);
      expect(after.lines[0].enginePrice).toBe(937.23);
      expect(after.lines[0].overrideDelta).toBe(-137.23);
    });
  });

  describe("approval triggers combined", () => {
    // w4: 10 x 1000 at 30% off = 7,000 (a 30% discount once a pricing run records it).
    const COMBOS = Array.from({ length: 16 }, (_, n) => ({ always: !!(n & 8), threshold: !!(n & 4), override: !!(n & 2), discount: !!(n & 1) }));

    it.each(COMBOS)("always=$always threshold=$threshold override=$override discount=$discount", async (c) => {
      await settings({
        requireApprovalAlways: c.always,
        approvalThresholdAmount: c.threshold ? 5000 : 7000,
        requireApprovalOnOverride: c.override,
      });
      await t.sql`UPDATE quoting_settings SET max_discount_percent = ${c.discount ? 25 : 30} WHERE org_id = ${org}`;
      await t.sql`DELETE FROM quoting_pricing_runs WHERE org_id = ${org} AND deal_id = 'w4'`;
      await reprice("w4");
      world.writes.length = 0;
      const quoteId = await newQuote("rep", "w4", { order: ["note"], customSections: { note: { id: "note", name: "Side letter", html: "<p>Custom terms.</p>" } } });
      const { res, json } = await submit("rep", quoteId);
      const expected = [
        ...(c.always ? ["every quote requires approval"] : []),
        ...(c.threshold ? ["the quote total is over the 5,000 approval threshold"] : []),
        ...(c.override ? ["the quote has edited or custom content"] : []),
        ...(c.discount ? ["total discount 30% > 25% threshold"] : []),
      ];
      if (expected.length === 0) {
        // At the threshold (7,000) and at the ceiling (30%) nothing fires: both gates are strict.
        expect(res.status).toBe(400);
      } else {
        expect(res.status, JSON.stringify(json)).toBe(201);
        expect(json.triggerReasons).toEqual(expected);
      }
    });
  });

  describe("who decides, the content-hash lock and the export block", () => {
    beforeEach(async () => {
      await settings({ requireApprovalAlways: true, chain: [{ approverUserId: u.mgr2 }] });
      world.deals.w5.lines = lines("w5", [["Seat-A", 1000, 2], ["SVC", 250, 1]]);
      await t.sql`DELETE FROM quoting_pricing_rules WHERE org_id = ${org} AND name LIKE 'w5%'`;
      await t.sql`DELETE FROM quoting_price_overrides WHERE org_id = ${org} AND deal_id = 'w5'`;
    });

    it("blocks export until approved: none, pending, rejected, then approved", async () => {
      const quoteId = await newQuote("rep", "w5");
      const key = `wf-${++seq}`;
      expect(await exportQuote("rep", quoteId, key)).toMatchObject({ status: 409, json: { code: "approval_required" } });
      const { json: build } = await submit("rep", quoteId, key);
      expect(await exportQuote("rep", quoteId, key)).toMatchObject({ status: 409, json: { code: "approval_pending" } });
      expect((await decide("mgr2", build.buildId, "reject")).status).toBe(400);
      expect((await decide("mgr2", build.buildId, "reject", "Too cheap")).status).toBe(200);
      expect(await exportQuote("rep", quoteId, key)).toMatchObject({ status: 409, json: { code: "approval_rejected" } });
      await submit("rep", quoteId, key);
      expect((await decide("mgr2", build.buildId, "approve")).status).toBe(200);
      expect((await exportQuote("rep", quoteId, key)).status).toBe(200);
    });

    it("self-approval: a rep cannot decide, a non-approver manager cannot, the chain approver and an admin can, and a manager author may self-approve", async () => {
      const repQuote = await newQuote("rep", "w5");
      const { json: b1 } = await submit("rep", repQuote);
      expect((await decide("rep", b1.buildId, "approve")).status).toBe(403);
      const notOnStep = await decide("mgr", b1.buildId, "approve");
      expect(notOnStep.status).toBe(403);
      expect((await notOnStep.json()).code).toBe("not_an_approver");
      expect(await (await decide("mgr2", b1.buildId, "approve")).json()).toMatchObject({ approvalState: "APPROVED", selfApproved: false });

      const adminQuote = await newQuote("rep", "w5");
      const { json: b2 } = await submit("rep", adminQuote);
      expect(await (await decide("admin", b2.buildId, "approve")).json()).toMatchObject({ approvalState: "APPROVED", selfApproved: false });

      // The chain approver authors and approves their own quote: allowed and flagged.
      const ownQuote = await newQuote("mgr2", "w5");
      const { json: b3 } = await submit("mgr2", ownQuote);
      expect(await (await decide("mgr2", b3.buildId, "approve")).json()).toMatchObject({ approvalState: "APPROVED", selfApproved: true });

      // A manager who authored the quote but is not on the step: the owner may decide (flagged).
      const mgrQuote = await newQuote("mgr", "w5");
      const { json: b4 } = await submit("mgr", mgrQuote);
      const res = await decide("mgr", b4.buildId, "approve");
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ approvalState: "APPROVED", selfApproved: true });
      const [step] = await t.sql<{ self_approved: boolean }[]>`SELECT self_approved FROM quoting_approvals WHERE build_id = ${b4.buildId}`;
      expect(step.self_approved).toBe(true);
    });

    async function approvedQuote() {
      const quoteId = await newQuote("rep", "w5");
      const sub = await submit("rep", quoteId);
      expect((await decide("mgr2", sub.json.buildId, "approve")).status).toBe(200);
      return { quoteId, key: sub.key, buildId: sub.json.buildId as string };
    }

    it.each([
      ["a title edit", async (quoteId: string) => {
        as("rep");
        await call("quotes/[quoteId]", "PUT", { params: { quoteId }, body: { payload: { details: { title: "Edited after approval" } } } });
      }],
      ["a HubSpot quantity change", async () => {
        world.deals.w5.lines[0].quantity = 3;
      }],
      ["a HubSpot price change", async () => {
        world.deals.w5.lines[1].price = 260;
      }],
      ["a new pricing rule that reprices a line", async () => {
        await addRule("w5 5%", 1, dealRule("w5", { skus: ["SVC"] }, { type: "discount", percent: 5 }));
      }],
      ["a price override pinned after approval", async () => {
        await override("rep", "w5", "w5-1", 950);
      }],
      ["a custom section added", async (quoteId: string) => {
        as("rep");
        await call("quotes/[quoteId]", "PUT", {
          params: { quoteId },
          body: { payload: { details: { title: "Q w5" }, order: ["x"], customSections: { x: { id: "x", name: "Extra", html: "<p>x</p>" } } } },
        });
      }],
    ])("any edit after approval voids it: %s", async (_label, edit) => {
      const { quoteId, key, buildId } = await approvedQuote();
      await edit(quoteId);
      expect(await exportQuote("rep", quoteId, key)).toMatchObject({ status: 409, json: { code: "content_changed_after_approval" } });
      as("rep");
      const review = await body(await call("approvals/review/[ref]", "GET", { params: { ref: buildId } }), 200);
      expect(review.snapshot.approvalCurrent).toBe(false);
      // Re-submitting the changed quote and approving it again unlocks the export.
      await submit("rep", quoteId, key);
      expect((await decide("mgr2", buildId, "approve")).status).toBe(200);
      expect((await exportQuote("rep", quoteId, key)).status).toBe(200);
    });

    it("an unchanged quote stays approved: a reprice that writes the approved prices does not void it", async () => {
      await addRule("w5 flat", 1, dealRule("w5", { skus: ["SVC"] }, { type: "flat", flatPrice: { USD: 199.99 } }));
      const { quoteId, key } = await approvedQuote();
      await reprice("w5");
      expect(world.writes).toEqual([[{ id: "w5-2", properties: { price: "199.99" } }]]);
      applyWrites();
      expect((await exportQuote("rep", quoteId, key)).status).toBe(200);
    });
  });
});
