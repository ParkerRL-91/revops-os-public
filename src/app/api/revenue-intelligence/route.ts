import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { composeRevenueIntelligence } from "@/lib/revenue-intelligence/composer";
import { cache, cacheKey, TTL } from "@/lib/cache";
import type { RevenueIntelligenceFilters } from "@/lib/revenue-intelligence/types";
import type { RevenueIntelligence } from "@/lib/revenue-intelligence/types";
import {
  DEAL_FIELD_ALIASES,
  getScopedFieldVisibility,
  hiddenFieldsForRole,
  redactRecords,
} from "@/lib/auth/apply-field-visibility";

/**
 * GET /api/revenue-intelligence
 *
 * Returns unified revenue intelligence data: pipeline summary, rev-rec projection,
 * renewal calendar, and cash projection — the full pipeline-to-cash view.
 *
 * Query params:
 *   - startDate: ISO date filter for deal close date
 *   - endDate: ISO date filter for deal close date
 *   - pipeline: pipeline ID filter
 *   - stage: deal stage filter
 *   - owner: HubSpot owner ID filter
 *   - includeProjected: "true" (default) or "false" — include weighted pipeline deals
 */
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  try {
    const { searchParams } = new URL(request.url);

    const filters: RevenueIntelligenceFilters = {
      startDate: searchParams.get("startDate") ?? undefined,
      endDate: searchParams.get("endDate") ?? undefined,
      pipeline: searchParams.get("pipeline") ?? undefined,
      stage: searchParams.get("stage") ?? undefined,
      owner: searchParams.get("owner") ?? undefined,
      includeProjected: searchParams.get("includeProjected") !== "false",
    };

    // Check cache (skip if Cache-Control: no-cache)
    const noCache = request.headers.get("Cache-Control") === "no-cache";
    const key = cacheKey(ctx.orgId, "revenue-intelligence", {
      ...filters,
      includeProjected: filters.includeProjected ? "true" : "false",
    });

    // Field-level RBAC is applied per-request AFTER the cache, so the same
    // (unfiltered) cache entry stays safe to share across roles — matches
    // the pattern in /api/crm/query.
    const dealVisibility = await getScopedFieldVisibility(ctx.orgId, "deals");
    const hiddenFields = hiddenFieldsForRole(dealVisibility, ctx.role);
    const redactForRole = (data: RevenueIntelligence): RevenueIntelligence => ({
      ...data,
      pipeline: {
        ...data.pipeline,
        deals: redactRecords(data.pipeline.deals, hiddenFields, DEAL_FIELD_ALIASES),
      },
      renewals: {
        ...data.renewals,
        upcomingRenewals: redactRecords(
          data.renewals.upcomingRenewals,
          hiddenFields,
          DEAL_FIELD_ALIASES
        ),
      },
    });

    if (!noCache) {
      const cached = await cache.get<RevenueIntelligence>(key);
      if (cached) {
        return NextResponse.json(redactForRole(cached));
      }
    }

    const data = await composeRevenueIntelligence(ctx.orgId, filters);

    // Store in cache (unfiltered — redaction happens per-request above)
    await cache.set(key, data, TTL.REVENUE_INTELLIGENCE);

    return NextResponse.json(redactForRole(data));
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Failed to compose revenue intelligence";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
