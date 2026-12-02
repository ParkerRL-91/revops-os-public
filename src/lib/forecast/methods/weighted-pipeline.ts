import { client } from "@/lib/db";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";
import { resolveWindow } from "./window";
import type { MethodFn } from "./types";

/**
 * Weighted pipeline: SUM(amount * fx * normalized probability) for open
 * deals closing within the window. Reproduces the pre-registry
 * /api/forecast/multi-method route's inline SQL exactly (see git history)
 * this file only extracts it into the registry, it does not change the
 * query.
 */
export const weightedPipelineMethod: MethodFn = async ({ orgId, window }) => {
  const { start, end } = resolveWindow(window);

  const rows = await client`
    SELECT
      COALESCE(SUM(
        ${client.unsafe(dealAmountHomeCurrencySql())} *
        CASE
          WHEN COALESCE(NULLIF(properties->>'hs_deal_stage_probability', '')::numeric, 0) > 1
          THEN NULLIF(properties->>'hs_deal_stage_probability', '')::numeric / 100
          ELSE COALESCE(NULLIF(properties->>'hs_deal_stage_probability', '')::numeric, 0)
        END
      ), 0) AS weighted_value,
      COUNT(*) AS deal_count
    FROM crm_objects
    WHERE org_id = ${orgId}
      AND object_type = 'deals'
      AND (properties->>'hs_is_closed' IS NULL OR properties->>'hs_is_closed' != 'true')
      AND (properties->>'closedate')::timestamp >= ${start.toISOString()}
      AND (properties->>'closedate')::timestamp <= ${end.toISOString()}
  `;

  return {
    name: "Weighted Pipeline",
    value: Number(rows[0]?.weighted_value ?? 0),
    dealCount: Number(rows[0]?.deal_count ?? 0),
  };
};
