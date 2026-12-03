// @vitest-environment node
/**
 * Guided metrics on real Postgres. A
 * representative set of generated recipes runs against a seeded org and must
 * equal values computed by hand from seed.test-helper.ts; a second org's rows
 * must never leak in; the readiness context is loaded from the same data.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/lib/guided-metrics/guided-metrics.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, hasTestDb, type TestDatabase } from "@/test/test-db";
import { buildRecipeQuery } from "@/lib/recipes/engine";
import { executeRecipeQuery } from "@/lib/recipes/execute";
import { parseRecipeConfig } from "@/lib/recipes/config-schema";
import { METRIC_TEMPLATES, getTemplate } from "./catalog";
import { buildGuidedMetric } from "./build";
import { checkReadiness } from "./readiness";
import { loadReadinessContext } from "./load-context";
import { seedGuidedOrg, seedNoiseOrg } from "./seed.test-helper";
import type { Answers, ReadinessContext } from "./types";

describe.skipIf(!hasTestDb)("guided metrics on a seeded org", () => {
  let t: TestDatabase;
  let orgId: string;
  let ctx: ReadinessContext;

  beforeAll(async () => {
    t = await createTestDatabase("revops_guided");
    orgId = await seedGuidedOrg(t.sql);
    await seedNoiseOrg(t.sql);
    // Admin answers saved through the settings and field-mapping APIs land here.
    await t.sql`INSERT INTO quotas (org_id, period, total_quota, owner_id) VALUES (${orgId}, ${currentQuarterLabel()}, 10000, 'team')`;
    ctx = await loadReadinessContext(t.sql, orgId);
  }, 120_000);

  afterAll(async () => {
    await t?.drop();
  });

  function currentQuarterLabel(now = new Date()) {
    return `Q${Math.floor(now.getUTCMonth() / 3) + 1}-${now.getUTCFullYear()}`;
  }

  async function run(templateId: string, answers: Answers = {}) {
    const template = getTemplate(templateId)!;
    const readiness = checkReadiness(template, ctx, answers);
    expect({ templateId, status: readiness.status, reasons: readiness.reasons, pending: readiness.pendingParams }).toMatchObject({ status: "ready" });
    const metric = buildGuidedMetric(template, answers, ctx);
    const parsed = parseRecipeConfig(metric.config);
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const rows = await executeRecipeQuery(t.sql, buildRecipeQuery(parsed.config, orgId), orgId);
    return { metric, rows: rows as Record<string, unknown>[] };
  }

  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

  describe("readiness context from real data", () => {
    it("counts objects and populated properties, and reads pipelines, currencies and the quota", () => {
      expect(ctx.objectCounts).toMatchObject({ deals: 9, calls: 5, contacts: 5 });
      expect(ctx.populated.deals?.days_to_close).toBe(4);
      expect(ctx.populated.deals?.amount).toBe(8);
      expect(ctx.pipelines[0].stages.map((s) => s.id)).toEqual(["s1", "s2", "s3", "closedwon", "closedlost"]);
      expect(ctx.dealCurrencies.sort()).toEqual(["EUR", "USD"]);
      expect(ctx.quotaTargets.this_quarter).toBe(10000);
      expect(ctx.values["deals.hs_deal_type"]).toEqual(["existingbusiness", "expansion", "newbusiness"]);
    });

    it("marks metrics unavailable from real gaps (no meetings synced; ARR in two currencies)", () => {
      expect(checkReadiness(getTemplate("meetings_logged")!, ctx).status).toBe("unavailable");
      const arr = checkReadiness(getTemplate("arr_won")!, ctx);
      expect(arr.status).toBe("unavailable");
      expect(arr.reasons.join(" ")).toMatch(/2 currencies/);
    });
  });

  describe("hand-computed results", () => {
    it("win rate: 4 won of 6 closed = 66.7%; by rep A 3/4 = 75%, B 1/2 = 50%", async () => {
      const overall = await run("win_rate", { window: "all_time" });
      expect(overall.rows).toHaveLength(1);
      expect(num(overall.rows[0].win_rate)).toBe(66.7);
      expect([num(overall.rows[0].won_deals), num(overall.rows[0].closed_deals)]).toEqual([4, 6]);
      const byRep = await run("win_rate", { window: "all_time", breakdown: "rep" });
      expect(byRep.rows.map((r) => [r.hubspot_owner_id, num(r.win_rate)])).toEqual([
        ["A", 75],
        ["B", 50],
      ]);
    });

    it("pipeline coverage this quarter: 4000 open closing this quarter / 10000 quota = 0.4x", async () => {
      const { rows, metric } = await run("pipeline_coverage", { window: "this_quarter" });
      expect(metric.answers.target).toBe("10000");
      expect(num(rows[0].open_pipeline)).toBe(4000);
      expect(num(rows[0].coverage)).toBe(0.4);
    });

    it("NRR: (3000 renewal won + 500 expansion won) / (3000 + 1000 renewal closed) = 87.5%; GRR 75%", async () => {
      const answers: Answers = { window: "all_time", renewalValues: "existingbusiness", expansionValues: "expansion" };
      const nrr = await run("nrr", answers);
      expect(num(nrr.rows[0].nrr)).toBe(87.5);
      expect(num(nrr.rows[0].renewal_base)).toBe(4000);
      expect(num(nrr.rows[0].churned)).toBe(1000);
      const grr = await run("grr", answers);
      expect(num(grr.rows[0].grr)).toBe(75);
    });

    it("stage conversion: reached 9, 7, 5, 4; conversion 77.8%, 71.4%, 80% (skipped stages count)", async () => {
      const { rows, metric } = await run("stage_conversion", { window: "last_365_days", pipeline: "default" });
      const r = rows[0];
      expect([1, 2, 3, 4].map((i) => num(r[`reached_${i}`]))).toEqual([9, 7, 5, 4]);
      expect([num(r.conversion_1_to_2), num(r.conversion_2_to_3), num(r.conversion_3_to_4)]).toEqual([77.8, 71.4, 80]);
      expect(metric.columns.map((c) => c.label)).toContain("Proposal to Closed won");
    });

    it("activity per rep: calls in the last 30 days, A 3 and B 1", async () => {
      const { rows } = await run("calls_logged", { window: "last_30_days", breakdown: "rep" });
      expect(rows.map((r) => [r.hubspot_owner_id, num(r.activities)])).toEqual([
        ["A", 3],
        ["B", 1],
      ]);
    });

    it("missing close dates: 1 open deal (d8, 6000, rep B)", async () => {
      const { rows } = await run("missing_close_date");
      expect([num(rows[0].deals_missing_close_date), num(rows[0].their_value)]).toEqual([1, 6000]);
      const byRep = await run("missing_close_date", { breakdown: "rep" });
      expect(byRep.rows.map((r) => [r.hubspot_owner_id, num(r.deals_missing_close_date)])).toEqual([["B", 1]]);
    });

    it("bookings convert to home currency: 1000 + 2700 + 3000 + 500 = 7200, and rep rows add up to it", async () => {
      const overall = await run("bookings", { window: "all_time" });
      expect(num(overall.rows[0].won_value)).toBe(7200);
      const byRep = await run("bookings", { window: "all_time", breakdown: "rep" });
      expect(byRep.rows.reduce((s, r) => s + Number(r.won_value), 0)).toBe(7200);
      expect(byRep.metric.additive).toBe(true);
      const byMonth = await run("bookings", { window: "all_time", breakdown: "month" });
      expect(byMonth.rows.reduce((s, r) => s + Number(r.won_value), 0)).toBe(7200);
      const bySize = await run("bookings", { window: "all_time", breakdown: "size_band" });
      expect(bySize.rows.map((r) => [r.size_band, num(r.won_deals)])).toEqual([["Under 10K", 4]]);
    });

    it("win rate by value, sales cycle, open pipeline, overdue deals and completeness", async () => {
      expect(num((await run("win_rate_value", { window: "all_time" })).rows[0].value_win_rate)).toBe(82.8); // 7200 / 8700
      expect(num((await run("sales_cycle", { window: "all_time" })).rows[0].avg_days_to_close)).toBe(35); // (30+50+40+20)/4
      const open = (await run("open_pipeline")).rows[0];
      expect([num(open.open_pipeline), num(open.open_deals)]).toEqual([10000, 3]);
      expect(num((await run("overdue_close_dates")).rows[0].overdue_deals)).toBe(1); // d9
      expect(num((await run("deal_field_completeness", { dealField: "amount" })).rows[0].completeness)).toBe(66.7); // d7, d8 of 3
      expect(num((await run("contact_field_completeness", { contactField: "email" })).rows[0].completeness)).toBe(60); // 3 of 5
    });

    it("lead conversion: of 4 contacts created in 90 days, 2 reached Opportunity or later = 50%", async () => {
      const { rows } = await run("lifecycle_conversion", { window: "last_90_days", convertedStage: "opportunity" });
      expect([num(rows[0].converted), num(rows[0].new_contacts), num(rows[0].conversion_rate)]).toEqual([2, 4, 50]);
    });

    it("bookings mix splits won value into new, expansion and renewal", async () => {
      const { rows } = await run("bookings_mix", { window: "all_time", newValues: "newbusiness", renewalValues: "existingbusiness", expansionValues: "expansion" });
      expect([num(rows[0].new_value), num(rows[0].expansion_value), num(rows[0].renewal_value), num(rows[0].total_won)]).toEqual([3700, 500, 3000, 7200]);
    });
  });

  it("runs every ready template and breakdown on the seeded org without a SQL error", async () => {
    let ran = 0;
    for (const template of METRIC_TEMPLATES) {
      const readiness = checkReadiness(template, ctx);
      if (readiness.status !== "ready") continue;
      for (const breakdown of template.breakdowns) {
        if (!readiness.breakdowns[breakdown]?.available) continue;
        const metric = buildGuidedMetric(template, { breakdown }, ctx);
        const parsed = parseRecipeConfig(metric.config);
        expect(parsed.ok, `${template.id} ${breakdown}`).toBe(true);
        if (!parsed.ok) continue;
        await expect(executeRecipeQuery(t.sql, buildRecipeQuery(parsed.config, orgId), orgId), `${template.id} ${breakdown}`).resolves.toBeDefined();
        ran++;
      }
    }
    expect(ran).toBeGreaterThan(40);
  });
});
