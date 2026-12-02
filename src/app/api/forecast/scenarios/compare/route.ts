import { NextResponse, type NextRequest } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db } from "@/lib/db";
import {
  forecastScenarios,
  forecastOutputs,
  forecastAssumptions,
  forecastPerformanceTargets,
  forecastStaffingPlans,
} from "@/lib/db/forecast-schema";
import { appConfig } from "@/lib/db/schema";
import { eq, and, inArray } from "drizzle-orm";
import { resolveBulkDeals } from "@/lib/forecast/resolver";
import { decomposeScenarioDelta } from "@/lib/forecast/engines/decomposition";
import { buildAssumptionDiffVsBaseline, type AssumptionDiffVsBaseline } from "@/lib/forecast/snapshot-compare";
import type { ScenarioAssumptions, PerformanceTarget, StaffingPlan } from "@/lib/forecast/types";

// GET /api/forecast/scenarios/compare?ids=a,b,c
export async function GET(request: NextRequest) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const ids = request.nextUrl.searchParams.get("ids")?.split(",").filter(Boolean) || [];

  if (ids.length < 2 || ids.length > 3) {
    return NextResponse.json({ error: "Provide 2-3 scenario IDs" }, { status: 400 });
  }

  // Verify all scenarios belong to org
  const scenarios = await db
    .select()
    .from(forecastScenarios)
    .where(
      and(
        inArray(forecastScenarios.id, ids),
        eq(forecastScenarios.orgId, ctx.orgId)
      )
    );

  if (scenarios.length !== ids.length) {
    return NextResponse.json({ error: "One or more scenarios not found" }, { status: 404 });
  }

  // Fetch outputs and assumptions for all scenarios
  const [outputsResult, assumptionsResult] = await Promise.allSettled([
    db
      .select()
      .from(forecastOutputs)
      .where(inArray(forecastOutputs.scenarioId, ids))
      .orderBy(forecastOutputs.periodMonth),
    db
      .select()
      .from(forecastAssumptions)
      .where(inArray(forecastAssumptions.scenarioId, ids)),
  ]);

  if (outputsResult.status === "rejected") {
    console.error("[scenarios/compare] outputs query failed:", outputsResult.reason);
  }
  if (assumptionsResult.status === "rejected") {
    console.error("[scenarios/compare] assumptions query failed:", assumptionsResult.reason);
  }

  const allOutputs = outputsResult.status === "fulfilled" ? outputsResult.value : [];
  const allAssumptions = assumptionsResult.status === "fulfilled" ? assumptionsResult.value : [];

  // Group by scenario
  const comparison: Record<string, {
    scenario: typeof scenarios[0];
    outputs: typeof allOutputs;
    assumptions: typeof allAssumptions;
  }> = {};

  for (const s of scenarios) {
    comparison[s.id] = {
      scenario: s,
      outputs: allOutputs.filter((o) => o.scenarioId === s.id),
      assumptions: allAssumptions.filter((a) => a.scenarioId === s.id),
    };
  }

  // Driver decomposition is only well-defined for a single A→B bridge
  // skip it for 3-way compares.
  let decomposition = null;
  if (ids.length === 2) {
    decomposition = await buildDecomposition(ctx.orgId, ids[0], ids[1], allAssumptions);
  }

  // Assumption diff vs. baseline — a Runway-style
  // driver-by-driver, segment-by-segment overlay of each compared scenario
  // against the org's baseline scenario. Purely additive/presentation: no
  // storage change, and existing compare consumers that don't read
  // `assumptionDiff` are unaffected. `null` when the org has no baseline
  // scenario (nothing to diff against) or the baseline is itself one of the
  // scenarios being compared (nothing to diff — it IS the baseline).
  const assumptionDiff = await buildAssumptionDiffForCompare(ctx.orgId, ids, allAssumptions);

  return NextResponse.json({ comparison, scenarioIds: ids, decomposition, assumptionDiff });
}

async function buildAssumptionDiffForCompare(
  orgId: string,
  ids: string[],
  allAssumptions: (typeof forecastAssumptions.$inferSelect)[]
): Promise<Record<string, AssumptionDiffVsBaseline> | null> {
  const baseline = await db.query.forecastScenarios.findFirst({
    where: and(eq(forecastScenarios.orgId, orgId), eq(forecastScenarios.isBaseline, true)),
  });
  if (!baseline) return null;

  const baselineAssumptions =
    baseline.id && ids.includes(baseline.id)
      ? allAssumptions.filter((a) => a.scenarioId === baseline.id)
      : await db.select().from(forecastAssumptions).where(eq(forecastAssumptions.scenarioId, baseline.id));

  const result: Record<string, AssumptionDiffVsBaseline> = {};
  for (const id of ids) {
    if (id === baseline.id) continue;
    const scenarioAssumptions = allAssumptions.filter((a) => a.scenarioId === id);
    result[id] = buildAssumptionDiffVsBaseline(baseline.id, id, baselineAssumptions, scenarioAssumptions);
  }
  return Object.keys(result).length > 0 ? result : null;
}

async function buildDecomposition(
  orgId: string,
  scenarioIdA: string,
  scenarioIdB: string,
  allAssumptions: (typeof forecastAssumptions.$inferSelect)[]
) {
  const toAssumptions = (rows: typeof allAssumptions): ScenarioAssumptions[] =>
    rows.map((a) => ({
      segmentKey: a.segmentKey,
      winRate: a.winRate,
      avgDealSize: a.avgDealSize,
      avgARR: a.avgARR,
      avgServiceRevenue: a.avgServiceRevenue,
      timeToClose: a.timeToClose,
      timeToCloseAdjusted: a.timeToCloseAdjusted,
      nrr: a.nrr,
    }));

  const assumptionsA = toAssumptions(allAssumptions.filter((a) => a.scenarioId === scenarioIdA));
  const assumptionsB = toAssumptions(allAssumptions.filter((a) => a.scenarioId === scenarioIdB));

  if (assumptionsA.length === 0 || assumptionsB.length === 0) return null;

  // Staffing/performance-target inputs are held constant at scenario A's
  // values — this decomposition attributes the delta to assumption drivers
  // only, not headcount-plan differences.
  const [perfTargetsRows, staffingRows, nrrRow, deals] = await Promise.all([
    db
      .select()
      .from(forecastPerformanceTargets)
      .where(eq(forecastPerformanceTargets.scenarioId, scenarioIdA)),
    db
      .select()
      .from(forecastStaffingPlans)
      .where(eq(forecastStaffingPlans.scenarioId, scenarioIdA)),
    db.query.appConfig.findFirst({ where: eq(appConfig.key, "contracted_nrr") }),
    resolveBulkDeals(orgId),
  ]);

  const performanceTargets: PerformanceTarget[] = perfTargetsRows.map((t) => ({
    roleKey: t.roleKey,
    segmentKey: t.segmentKey,
    dealsPerMonth: t.dealsPerMonth,
    customersManaged: t.customersManaged,
  }));

  const staffingPlans: StaffingPlan[] = staffingRows.map((s) => ({
    roleKey: s.roleKey,
    segmentKey: s.segmentKey,
    headcountByMonth: (s.headcountByMonth || {}) as Record<string, number>,
  }));

  const contractedNrr = nrrRow?.value ? parseFloat(nrrRow.value) : 1.0;

  const now = new Date();
  const startMonth = `${now.getFullYear() - 1}-01`;
  const endMonth = `${now.getFullYear() + 4}-12`;

  return decomposeScenarioDelta({
    deals,
    assumptionsA,
    assumptionsB,
    performanceTargets,
    staffingPlans,
    startMonth,
    endMonth,
    contractedNrr,
  });
}
