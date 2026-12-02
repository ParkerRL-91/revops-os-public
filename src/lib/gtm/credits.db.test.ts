// @vitest-environment node
/**
 * Reserving and settling credits, against a real database.
 *
 * The test that earns its place is the concurrent one. A sequential test of a conditional
 * UPDATE passes whether or not the predicate is correct, because nothing contends for the row
 * — so the only way to know the cap holds is to make two reservations race for it.
 *
 * Opt-in:
 *   TEST_DATABASE_URL=… npx vitest run src/lib/gtm/credits.db.test.ts
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, type TestDatabase } from "@/test/test-db";

type Credits = typeof import("./credits");
type AppDb = typeof import("@/lib/db");

const estimate = (expected: number, verified = true) => ({ expected, verified });

describe.skipIf(!hasTestDb)("GTM credits", () => {
  let t: TestDatabase;
  let appDb: AppDb;
  let credits: Credits;
  let orgId: string;

  beforeAll(async () => {
    t = await createTestDatabase("revops_gtm_credits");
    appDb = await bindAppDb(t.url);
    credits = await import("./credits");
  }, 120_000);

  afterEach(async () => {
    await t.sql`DELETE FROM gtm_credit_ledger`;
    await t.sql`DELETE FROM gtm_credit_periods`;
  });

  afterAll(async () => {
    await appDb?.client?.end?.({ timeout: 5 }).catch(() => {});
    await t?.drop();
  });

  beforeAll(async () => {
    orgId = await seedOrg(t.sql, { name: "Credits Org" });
    // A standing cap: without one, every paid reservation is refused.
    await t.sql`INSERT INTO gtm_credit_policies (org_id, provider, monthly_cap) VALUES (${orgId}, 'apollo', 1000000), (${orgId}, 'clearbit', 1000000)`;
  });

  const cap = async (amount: number | null, used = 0) => {
    await t.sql`
      INSERT INTO gtm_credit_periods (org_id, provider, unit, period_start, cap, used)
      VALUES (${orgId}, 'apollo', 'credit', date_trunc('month', now() AT TIME ZONE 'UTC'), ${amount}, ${used})`;
  };

  const reserve = (expected: number, verified = true) =>
    credits.reserveCredits({ orgId, provider: "apollo", operation: "enrichCompany", estimate: estimate(expected, verified) });

  describe("reserving", () => {
    it("creates the period on first use, inheriting the org's standing cap", async () => {
      const result = await reserve(10);
      expect(result.ok).toBe(true);
      expect(await credits.creditBalance({ orgId, provider: "apollo" })).toMatchObject({ used: 10, cap: 1_000_000 });
    });

    it("refuses a reservation that would pass the cap, and says what is left", async () => {
      await cap(100, 90);
      const result = await reserve(20);
      expect(result).toMatchObject({ ok: false, reason: "cap_exceeded", used: 90, cap: 100, remaining: 10 });
      // Nothing was taken.
      expect((await credits.creditBalance({ orgId, provider: "apollo" })).used).toBe(90);
    });

    it("allows a reservation that exactly reaches the cap", async () => {
      await cap(100, 90);
      expect(await reserve(10)).toMatchObject({ ok: true, used: 100 });
    });

    it("refuses every reservation while no cap is set, and moves no counter", async () => {
      await cap(null, 0);
      expect(await reserve(5)).toMatchObject({ ok: false, reason: "no_cap", cap: null });
      expect((await credits.creditBalance({ orgId, provider: "apollo" })).used).toBe(0);
      const ledger = await t.sql`SELECT count(*)::int AS n FROM gtm_credit_ledger`;
      expect(ledger[0].n).toBe(0);
    });

    it("refuses for an org that has never set a cap at all", async () => {
      const fresh = await seedOrg(t.sql, { name: "No Policy Org" });
      const r = await credits.reserveCredits({ orgId: fresh, provider: "apollo", estimate: estimate(1) });
      expect(r).toMatchObject({ ok: false, reason: "no_cap" });
    });

    it("holds the cap when two reservations race for the same row", async () => {
      // 100 left, two concurrent reservations of 80: exactly one may win.
      //
      // Verified by sabotage: replacing the conditional predicate with a read-then-decide and
      // re-running. This two-way case did NOT catch it — the race is narrow enough to come out
      // right by luck — but the twenty-way case below did. Keep both: this one documents the
      // rule, that one actually enforces it.
      await cap(1000, 900);
      const [a, b] = await Promise.all([reserve(80), reserve(80)]);
      expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
      expect((await credits.creditBalance({ orgId, provider: "apollo" })).used).toBe(980);
    });

    it("lets many small concurrent reservations through only up to the cap", async () => {
      // THE test. This is the one that fails against a read-then-write implementation, which
      // passes every other assertion in this file. Do not remove it as a duplicate of the
      // two-way case above; that one cannot tell the two implementations apart.
      await cap(50);
      const results = await Promise.all(Array.from({ length: 20 }, () => reserve(10)));
      expect(results.filter((r) => r.ok)).toHaveLength(5);
      expect((await credits.creditBalance({ orgId, provider: "apollo" })).used).toBe(50);
    });

    it("records the reservation, and whether its estimate could be trusted", async () => {
      await reserve(25, false);
      const [row] = await t.sql<{ entry_type: string; estimated: string; estimate_verified: boolean }[]>`
        SELECT entry_type, estimated, estimate_verified FROM gtm_credit_ledger WHERE org_id = ${orgId}`;
      expect(row).toMatchObject({ entry_type: "reserve", estimate_verified: false });
      expect(Number(row.estimated)).toBe(25);
    });

    it("treats a nonsense estimate as nothing rather than letting it corrupt the total", async () => {
      for (const bad of [-5, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect((await reserve(bad)).ok, String(bad)).toBe(true);
      }
      expect((await credits.creditBalance({ orgId, provider: "apollo" })).used).toBe(0);
    });
  });

  describe("settling", () => {
    it("hands back the difference when the provider billed less than was reserved", async () => {
      // Apollo does not charge for a company it cannot find, so this is the normal case.
      await reserve(10);
      const settled = await credits.settleCredits({
        orgId,
        provider: "apollo",
        reserved: 10,
        cost: { quantity: 4, balanceReported: 98_765 },
      });
      expect(settled).toMatchObject({ used: 4, released: 6 });
      expect((await credits.creditBalance({ orgId, provider: "apollo" })).balanceReported).toBe(98_765);
    });

    it("records an overspend in full rather than hiding it under the cap", async () => {
      await cap(100, 0);
      await reserve(10);
      const settled = await credits.settleCredits({ orgId, provider: "apollo", reserved: 10, cost: { quantity: 30 } });
      // The cap gates what we plan to spend. It cannot un-spend what a provider already billed.
      expect(settled.used).toBe(30);
      expect(settled.released).toBe(0);
    });

    it("keeps the provider's request id and the maybe-charged flag for reconciliation", async () => {
      await reserve(10);
      await credits.settleCredits({
        orgId,
        provider: "apollo",
        reserved: 10,
        cost: { quantity: 10, requestId: "req-7" },
        maybeCharged: true,
      });
      const [row] = await t.sql<{ provider_request_id: string; maybe_charged: boolean }[]>`
        SELECT provider_request_id, maybe_charged FROM gtm_credit_ledger WHERE entry_type = 'settle'`;
      expect(row).toMatchObject({ provider_request_id: "req-7", maybe_charged: true });
    });

    it("never drives the period negative, however the arithmetic lands", async () => {
      await credits.settleCredits({ orgId, provider: "apollo", reserved: 500, cost: { quantity: 0 } });
      expect((await credits.creditBalance({ orgId, provider: "apollo" })).used).toBe(0);
    });

    it("leaves the last reported balance alone when the provider reported none", async () => {
      await reserve(10);
      await credits.settleCredits({ orgId, provider: "apollo", reserved: 10, cost: { quantity: 10, balanceReported: 5000 } });
      await credits.settleCredits({ orgId, provider: "apollo", reserved: 0, cost: { quantity: 1 } });
      // A later call that reported nothing must not erase what the earlier one told us.
      expect((await credits.creditBalance({ orgId, provider: "apollo" })).balanceReported).toBe(5000);
    });

    it("keeps the running total exact over many fractional settlements", async () => {
      for (let i = 0; i < 10; i++) {
        await credits.settleCredits({ orgId, provider: "apollo", reserved: 0, cost: { quantity: 0.1 } });
      }
      // numeric, not real. Migration 0003 exists because this once was not true.
      expect((await credits.creditBalance({ orgId, provider: "apollo" })).used).toBe(1);
    });
  });

  describe("releasing", () => {
    it("gives back a whole reservation for a call that never happened", async () => {
      await reserve(40);
      await credits.releaseCredits({ orgId, provider: "apollo", amount: 40 });
      expect((await credits.creditBalance({ orgId, provider: "apollo" })).used).toBe(0);
    });

    it("frees the cap again, so a refused run can retry", async () => {
      await cap(100, 0);
      await reserve(100);
      expect((await reserve(10)).ok).toBe(false);
      await credits.releaseCredits({ orgId, provider: "apollo", amount: 100 });
      expect((await reserve(10)).ok).toBe(true);
    });
  });

  describe("isolation", () => {
    it("never lets one org's spend touch another's budget", async () => {
      const other = await seedOrg(t.sql, { name: "Other" });
      await cap(100, 95);
      await credits.reserveCredits({ orgId: other, provider: "apollo", estimate: estimate(5_000) });
      // Org A is still at 95 of 100 and still refuses a 10.
      expect((await reserve(10)).ok).toBe(false);
      expect((await credits.creditBalance({ orgId, provider: "apollo" })).used).toBe(95);
    });

    it("keeps separate budgets per provider", async () => {
      await cap(100, 100);
      expect((await reserve(1)).ok).toBe(false);
      const other = await credits.reserveCredits({ orgId, provider: "clearbit", estimate: estimate(50) });
      expect(other.ok).toBe(true);
    });
  });
});
