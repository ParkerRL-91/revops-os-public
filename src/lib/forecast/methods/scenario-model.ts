import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { resolveWindow } from "./window";
import type { MethodFn } from "./types";

/**
 * Scenario model: sum of `revenueTotal` from the org's first scenario's
 * `forecast_outputs` (segment "_total") over the window's months.
 * Reproduces the pre-registry route's inline query exactly — this file only
 * extracts it into the registry, it does not change scenario selection or
 * the aggregation.
 */
export const scenarioModelMethod: MethodFn = async ({ orgId, window }) => {
  const { months } = resolveWindow(window);

  const baselineScenario = await db.query.forecastScenarios.findFirst({
    where: eq(schema.forecastScenarios.orgId, orgId),
  });

  let value = 0;
  if (baselineScenario) {
    const outputs = await db
      .select()
      .from(schema.forecastOutputs)
      .where(eq(schema.forecastOutputs.scenarioId, baselineScenario.id));

    value = outputs
      .filter((o) => months.includes(o.periodMonth) && o.segmentKey === "_total")
      .reduce((sum, o) => sum + (o.revenueTotal ?? 0), 0);
  }

  return { name: "Scenario Model", value };
};
