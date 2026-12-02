// @vitest-environment node
/**
 * Credit guardrails against a real database: budgets enforced inside the atomic
 * reservation, once-per-period threshold alerts, and a spend breakdown that foots to the ledger.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/lib/gtm/credit-controls.db.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, type TestDatabase } from "@/test/test-db";

const dispatchAlert = vi.fn<(payload: Record<string, unknown>) => Promise<{ dispatched: boolean; channels: string[] }>>(
  async () => ({ dispatched: true, channels: ["in_app"] })
);
vi.mock("@/lib/automation/alert-dispatcher", () => ({ dispatchAlert: (payload: Record<string, unknown>) => dispatchAlert(payload) }));
vi.mock("@/lib/automation/org-transport-config", () => ({ loadOrgTransportConfig: async () => ({}) }));

type Credits = typeof import("./credits");
type Controls = typeof import("./credit-controls");
type AppDb = typeof import("@/lib/db");

const est = (expected: number) => ({ expected, verified: true });

describe.skipIf(!hasTestDb)("GTM credit guardrails", () => {
  let t: TestDatabase;
  let appDb: AppDb;
  let credits: Credits;
  let controls: Controls;
  let orgId: string;
  let otherOrgId: string;

  beforeAll(async () => {
    t = await createTestDatabase("revops_gtm_guardrails");
    appDb = await bindAppDb(t.url);
    credits = await import("./credits");
    controls = await import("./credit-controls");
    orgId = await seedOrg(t.sql, { name: "Guardrails Org" });
    otherOrgId = await seedOrg(t.sql, { name: "Other Org" });
  }, 120_000);

  afterAll(async () => {
    await appDb?.client?.end?.({ timeout: 5 }).catch(() => {});
    await t?.drop();
  });

  beforeEach(async () => {
    await t.sql`DELETE FROM gtm_credit_ledger`;
    await t.sql`DELETE FROM gtm_credit_budget_periods`;
    await t.sql`DELETE FROM gtm_credit_budgets`;
    await t.sql`DELETE FROM gtm_credit_periods`;
    await t.sql`DELETE FROM gtm_credit_policies`;
    dispatchAlert.mockClear();
  });

  const monitor = (id: string) => ({ type: "monitor" as const, id });
  const used = async (org = orgId) => (await credits.creditBalance({ orgId: org, provider: "apollo" })).used;
  const budgetUsed = async (id: string) =>
    Number((await t.sql`SELECT coalesce(sum(used), 0) AS u FROM gtm_credit_budget_periods WHERE budget_id = ${id}`)[0].u);

  describe("the standing cap", () => {
    it("applies a newly set cap to the current month immediately", async () => {
      await credits.ensurePeriod({ orgId, provider: "apollo", defaultCap: null });
      await controls.setCreditPolicy({ orgId, provider: "apollo", userId: null, monthlyCap: 100 });
      expect((await credits.creditBalance({ orgId, provider: "apollo" })).cap).toBe(100);
      expect(await credits.reserveCredits({ orgId, provider: "apollo", estimate: est(101) })).toMatchObject({ ok: false, reason: "cap_exceeded" });
      expect(await credits.reserveCredits({ orgId, provider: "apollo", estimate: est(100) })).toMatchObject({ ok: true });
    });

    it("refuses invalid policy input before storing it", async () => {
      await expect(controls.setCreditPolicy({ orgId, provider: "apollo", userId: null, monthlyCap: -1 })).rejects.toThrow(/zero or more/);
      await expect(
        controls.setCreditPolicy({ orgId, provider: "apollo", userId: null, monthlyCap: 10, creditPrice: 0.05 })
      ).rejects.toThrow(/currency/);
      expect((await controls.getCreditPolicy(orgId, "apollo")).monthlyCap).toBeNull();
    });
  });

  describe("per-spender budgets", () => {
    beforeEach(async () => {
      await controls.setCreditPolicy({ orgId, provider: "apollo", userId: null, monthlyCap: 1000 });
    });

    it("refuses past the budget even when the org cap has room, and takes nothing", async () => {
      const { id } = await controls.setScopeBudget({ orgId, provider: "apollo", scopeType: "monitor", scopeId: "m-1", name: "Buyers", monthlyBudget: 10 });
      expect(await credits.reserveCredits({ orgId, provider: "apollo", scope: monitor("m-1"), estimate: est(8) })).toMatchObject({ ok: true });
      const refused = await credits.reserveCredits({ orgId, provider: "apollo", scope: monitor("m-1"), estimate: est(5) });
      expect(refused).toMatchObject({ ok: false, reason: "budget_exceeded", budget: { monthlyBudget: 10, used: 8 } });
      expect(await used()).toBe(8);
      expect(await budgetUsed(id)).toBe(8);
    });

    it("rolls the budget back when the org cap refuses after the budget accepted", async () => {
      await controls.setCreditPolicy({ orgId, provider: "apollo", userId: null, monthlyCap: 5 });
      const { id } = await controls.setScopeBudget({ orgId, provider: "apollo", scopeType: "monitor", scopeId: "m-2", name: "Big", monthlyBudget: 500 });
      expect(await credits.reserveCredits({ orgId, provider: "apollo", scope: monitor("m-2"), estimate: est(20) })).toMatchObject({ ok: false, reason: "cap_exceeded" });
      expect(await budgetUsed(id)).toBe(0);
      expect(await used()).toBe(0);
    });

    it("keeps the budget in step when a reservation settles lower", async () => {
      const { id } = await controls.setScopeBudget({ orgId, provider: "apollo", scopeType: "monitor", scopeId: "m-3", name: "Settle", monthlyBudget: 50 });
      await credits.reserveCredits({ orgId, provider: "apollo", scope: monitor("m-3"), estimate: est(10) });
      await credits.settleCredits({ orgId, provider: "apollo", scope: monitor("m-3"), reserved: 10, cost: { quantity: 4 } });
      expect(await budgetUsed(id)).toBe(4);
      expect(await used()).toBe(4);
    });

    it("holds a budget under twenty concurrent reservations", async () => {
      const { id } = await controls.setScopeBudget({ orgId, provider: "apollo", scopeType: "monitor", scopeId: "m-race", name: "Race", monthlyBudget: 10 });
      const results = await Promise.all(
        Array.from({ length: 20 }, () => credits.reserveCredits({ orgId, provider: "apollo", scope: monitor("m-race"), estimate: est(1) }))
      );
      expect(results.filter((r) => r.ok)).toHaveLength(10);
      expect(await budgetUsed(id)).toBe(10);
    });

    it("reports an exhausted budget as paused until the first of next month UTC", async () => {
      await controls.setScopeBudget({ orgId, provider: "apollo", scopeType: "monitor", scopeId: "m-4", name: "Spent", monthlyBudget: 3 });
      await credits.reserveCredits({ orgId, provider: "apollo", scope: monitor("m-4"), estimate: est(3) });
      const [b] = (await controls.listBudgets(orgId, "apollo")).filter((x) => x.scopeId === "m-4");
      expect(b).toMatchObject({ used: 3, monthlyBudget: 3, exhausted: true });
      const now = new Date();
      expect(b.resetsAt).toBe(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString());
    });

    it("applies a changed budget to the very next reservation", async () => {
      await controls.setScopeBudget({ orgId, provider: "apollo", scopeType: "monitor", scopeId: "m-5", name: "Change", monthlyBudget: 2 });
      expect((await credits.reserveCredits({ orgId, provider: "apollo", scope: monitor("m-5"), estimate: est(3) })).ok).toBe(false);
      await controls.setScopeBudget({ orgId, provider: "apollo", scopeType: "monitor", scopeId: "m-5", name: "Change", monthlyBudget: 5 });
      expect((await credits.reserveCredits({ orgId, provider: "apollo", scope: monitor("m-5"), estimate: est(3) })).ok).toBe(true);
    });
  });

  describe("threshold alerts", () => {
    beforeEach(async () => {
      await controls.setCreditPolicy({ orgId, provider: "apollo", userId: null, monthlyCap: 100 });
    });

    it("alerts once at 80% and once at 100% of the org cap, never twice", async () => {
      await credits.reserveCredits({ orgId, provider: "apollo", estimate: est(79) });
      await credits.checkCreditThresholds({ orgId, provider: "apollo" });
      expect(dispatchAlert).not.toHaveBeenCalled();

      await credits.reserveCredits({ orgId, provider: "apollo", estimate: est(2) });
      await vi.waitFor(() => expect(dispatchAlert).toHaveBeenCalledTimes(1));
      expect(await credits.checkCreditThresholds({ orgId, provider: "apollo" })).toEqual({ sent: [] });
      expect(dispatchAlert.mock.calls[0][0]).toMatchObject({ severity: "warning", sourceType: "gtm_credits" });

      await credits.reserveCredits({ orgId, provider: "apollo", estimate: est(19) });
      await vi.waitFor(() => expect(dispatchAlert).toHaveBeenCalledTimes(2));
      expect(dispatchAlert.mock.calls[1][0]).toMatchObject({ severity: "error" });
      await credits.checkCreditThresholds({ orgId, provider: "apollo" });
      expect(dispatchAlert).toHaveBeenCalledTimes(2);
    });

    it("releases the claim when sending fails, so the next spend retries instead of losing the alert", async () => {
      dispatchAlert.mockRejectedValueOnce(new Error("transport down"));
      await credits.reserveCredits({ orgId, provider: "apollo", estimate: est(81) });
      await vi.waitFor(() => expect(dispatchAlert).toHaveBeenCalledTimes(1));
      await vi.waitFor(async () =>
        expect((await t.sql`SELECT alerted_80_at FROM gtm_credit_periods WHERE org_id = ${orgId}`)[0].alerted_80_at).toBeNull()
      );
      expect((await credits.checkCreditThresholds({ orgId, provider: "apollo" })).sent).toEqual(["org:80"]);
      expect(dispatchAlert).toHaveBeenCalledTimes(2);
    });

    it("alerts on a monitor's budget separately from the org cap", async () => {
      await controls.setCreditPolicy({ orgId, provider: "apollo", userId: null, monthlyCap: 10_000 });
      await controls.setScopeBudget({ orgId, provider: "apollo", scopeType: "monitor", scopeId: "m-alert", name: "Buyer moves", monthlyBudget: 10 });
      await credits.reserveCredits({ orgId, provider: "apollo", scope: monitor("m-alert"), estimate: est(9) });
      await vi.waitFor(() => expect(dispatchAlert).toHaveBeenCalledTimes(1));
      expect(dispatchAlert.mock.calls[0][0]).toMatchObject({ title: expect.stringContaining("Buyer moves") });
    });
  });

  describe("the spend breakdown", () => {
    it("breaks spend down by source, and the lines sum exactly to the total", async () => {
      await controls.setCreditPolicy({ orgId, provider: "apollo", userId: null, monthlyCap: 10_000 });
      await controls.setScopeBudget({ orgId, provider: "apollo", scopeType: "monitor", scopeId: "m-a", name: "Buyer moves", monthlyBudget: 1000 });
      await credits.reserveCredits({ orgId, provider: "apollo", scope: monitor("m-a"), operation: "personMatch", estimate: est(40) });
      await credits.settleCredits({ orgId, provider: "apollo", scope: monitor("m-a"), operation: "personMatch", reserved: 40, cost: { quantity: 31 } });
      await credits.reserveCredits({ orgId, provider: "apollo", scope: { type: "reveal", id: "reveals" }, operation: "personMatch", estimate: est(5) });
      await credits.reserveCredits({ orgId, provider: "apollo", scope: { type: "run", id: "00000000-0000-0000-0000-000000000001" }, operation: "enrichCompany", estimate: est(12.5) });
      await credits.releaseCredits({ orgId, provider: "apollo", scope: { type: "run", id: "00000000-0000-0000-0000-000000000001" }, operation: "enrichCompany", amount: 2.5 });
      await credits.reserveCredits({ orgId, provider: "apollo", estimate: est(3) }); // unscoped, as older code did

      const b = await controls.spendBreakdown(orgId, "apollo");
      const sum = b.lines.reduce((s, l) => s + l.credits, 0);
      expect(b.total).toBe(31 + 5 + 10 + 3);
      expect(sum).toBeCloseTo(b.total, 6);
      expect(b.lines.find((l) => l.scopeId === "m-a")).toMatchObject({ label: "Buyer moves", credits: 31 });
      expect(b.lines.find((l) => l.scopeType === null)?.label).toMatch(/Earlier spend/);

      const entries = await controls.spendLineEntries(orgId, "apollo", { type: "monitor", id: "m-a" });
      expect(entries.map((e) => e.entryType).sort()).toEqual(["reserve", "settle"]);
      // UTC wall-clock time exactly as stored, independent of the Node process's time zone.
      const [db0] = await t.sql`SELECT to_char(max(created_at), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS ts FROM gtm_credit_ledger WHERE scope_id = 'm-a'`;
      expect(entries[0].createdAt).toBe(db0.ts);

      const accuracy = await controls.estimateAccuracy(orgId, "apollo");
      expect(accuracy.find((a) => a.operation === "personMatch")).toMatchObject({ estimated: 40, actual: 31 });
    });

    it("shows another org nothing of this org's spend", async () => {
      await controls.setCreditPolicy({ orgId, provider: "apollo", userId: null, monthlyCap: 100 });
      await credits.reserveCredits({ orgId, provider: "apollo", estimate: est(7) });
      await controls.setScopeBudget({ orgId, provider: "apollo", scopeType: "monitor", scopeId: "m-private", name: "Private", monthlyBudget: 5 });
      expect((await controls.spendBreakdown(otherOrgId, "apollo")).lines).toEqual([]);
      expect(await controls.listBudgets(otherOrgId, "apollo")).toEqual([]);
      expect(await used(otherOrgId)).toBe(0);
    });
  });
});
