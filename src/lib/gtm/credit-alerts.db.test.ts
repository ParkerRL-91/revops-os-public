// @vitest-environment node
/**
 * Credit threshold alerts through the REAL dispatcher and database.
 *
 * credit-controls.db.test.ts mocks dispatchAlert to count calls. That mock hid a real failure:
 * automation_alerts.source_id is a uuid, and the first version passed text ids, so every real
 * dispatch threw. This file keeps the dispatcher real so the alert must actually land.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, type TestDatabase } from "@/test/test-db";

describe.skipIf(!hasTestDb)("credit threshold alerts, end to end", () => {
  let t: TestDatabase;
  let appDb: typeof import("@/lib/db");
  let credits: typeof import("./credits");
  let controls: typeof import("./credit-controls");
  let orgId: string;

  beforeAll(async () => {
    t = await createTestDatabase("revops_gtm_credit_alerts");
    appDb = await bindAppDb(t.url);
    credits = await import("./credits");
    controls = await import("./credit-controls");
    orgId = await seedOrg(t.sql, { name: "Alert Org" });
  }, 120_000);

  afterAll(async () => {
    await appDb?.client?.end?.({ timeout: 5 }).catch(() => {});
    await t?.drop();
  });

  it("records an org-cap alert and a budget alert in automation_alerts", async () => {
    await controls.setCreditPolicy({ orgId, provider: "apollo", userId: null, monthlyCap: 10 });
    const { id: budgetId } = await controls.setScopeBudget({ orgId, provider: "apollo", scopeType: "monitor", scopeId: "m-1", name: "Buyer moves", monthlyBudget: 5 });
    const r = await credits.reserveCredits({ orgId, provider: "apollo", scope: { type: "monitor", id: "m-1" }, estimate: { expected: 4, verified: true } });
    expect(r.ok).toBe(true);
    await credits.reserveCredits({ orgId, provider: "apollo", estimate: { expected: 5, verified: true } });
    await credits.checkCreditThresholds({ orgId, provider: "apollo", budgetId });
    // reserveCredits also starts a threshold check in the background without awaiting it. When
    // that check claims a threshold first, the explicit call above skips it, and its alert lands
    // a moment later, so wait for both alerts instead of reading once.
    const readAlerts = () => t.sql<{ title: string; source_id: string | null; status: string }[]>`
      SELECT title, source_id, status FROM automation_alerts WHERE org_id = ${orgId} AND source_type = 'gtm_credits' ORDER BY title`;
    const rows = await vi.waitFor(
      async () => {
        const current = await readAlerts();
        expect(current.map((r) => r.title)).toEqual(
          expect.arrayContaining([
            "GTM credits: 80% of this month's cap used",
            "GTM credits: Buyer moves has used 80% of its budget",
          ])
        );
        return current;
      },
      { timeout: 10_000, interval: 100 }
    );
    expect(rows.find((r) => r.title.includes("Buyer moves"))?.source_id).toBe(budgetId);
  });
});
