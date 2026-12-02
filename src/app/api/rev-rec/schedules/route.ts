import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import {
  getScopedFieldVisibility,
  hiddenFieldsForRole,
  redactRecords,
  DEAL_FIELD_ALIASES,
} from "@/lib/auth/apply-field-visibility";
import { regionHintFromDealName } from "@/lib/rev-rec/deal-name-region";

/**
 * GET /api/rev-rec/schedules
 *
 * Returns rev-rec schedules for the current org.
 * Query params:
 *   mode: "closed" (active only), "projected" (projected only), "all" (both)
 *   limit: max rows (default 1000)
 *   revenueType: "subscription" | "one_time" | "all" (default "all")
 *   products: comma-separated product names to include
 *   country: comma-separated region codes (matched against deal names; see regionHintFromDealName)
 *   from / to: ISO dates (YYYY-MM-DD) scoping the stats aggregate to a
 *     recognition-month range. Recognition is monthly, so both are truncated
 *     to their month. Only affects `stats`; row-level results are unchanged.
 */
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const url = new URL(request.url);
  const mode = url.searchParams.get("mode") || "closed";
  const limit = Math.min(Number(url.searchParams.get("limit") || 1000), 5000);
  const revenueType = url.searchParams.get("revenueType") || "all";
  const productsParam = url.searchParams.get("products");
  const countryParam = url.searchParams.get("country");
  const fromParam = url.searchParams.get("from");
  const toParam = url.searchParams.get("to");
  const monthOf = (s: string | null) =>
    s && /^\d{4}-\d{2}/.test(s) ? s.slice(0, 7) : null;
  const fromMonth = monthOf(fromParam);
  const toMonth = monthOf(toParam);

  try {
    // Build status filter
    let statusFilter: string;
    if (mode === "all") {
      statusFilter = `status IN ('active', 'projected')`;
    } else if (mode === "projected") {
      statusFilter = `status = 'projected'`;
    } else {
      statusFilter = `status = 'active'`;
    }

    // Revenue type filter (subscription = duration > 1, one_time = duration <= 1)
    let revenueFilter = "";
    if (revenueType === "subscription") {
      revenueFilter = ` AND duration_months > 1`;
    } else if (revenueType === "one_time") {
      revenueFilter = ` AND (duration_months IS NULL OR duration_months <= 1)`;
    }

    // Product name filter and country filter placeholders are built relative
    // to a base offset so the same filter fragments can be reused unchanged
    // across the row-level query (which also binds `limit`) and the stats
    // query (which does not).
    function buildProductAndCountryFilters(baseOffset: number) {
      let productFilter = "";
      const productParams: string[] = [];
      if (productsParam) {
        const products = productsParam.split(",").map((p) => p.trim()).filter(Boolean);
        if (products.length > 0) {
          const placeholders = products
            .map((_, i) => `$${baseOffset + i}`)
            .join(",");
          productFilter = ` AND line_item_name IN (${placeholders})`;
          productParams.push(...products);
        }
      }

      let countryFilter = "";
      const countryParams: string[] = [];
      if (countryParam) {
        const countries = countryParam.split(",").map((c) => c.trim()).filter(Boolean);
        if (countries.length > 0) {
          const conditions = countries.map((_, i) => {
            const idx = baseOffset + productParams.length + i;
            return `deal_name ILIKE '%' || $${idx} || '%'`;
          });
          countryFilter = ` AND (${conditions.join(" OR ")})`;
          countryParams.push(...countries);
        }
      }

      return { productFilter, productParams, countryFilter, countryParams };
    }

    const {
      productFilter: rowsProductFilter,
      productParams: rowsProductParams,
      countryFilter: rowsCountryFilter,
      countryParams: rowsCountryParams,
    } = buildProductAndCountryFilters(3);

    const schedules = await client.unsafe(
      `SELECT id, deal_hubspot_id, deal_name, line_item_hubspot_id,
              line_item_name, owner, company, total_amount, currency,
              start_date, end_date, duration_months, recognition_method,
              monthly_schedule, status, created_at, updated_at
       FROM rev_rec_schedules
       WHERE org_id = $1 AND ${statusFilter}${revenueFilter}${rowsProductFilter}${rowsCountryFilter}
       ORDER BY status ASC, start_date DESC
       LIMIT $2`,
      [ctx.orgId, limit, ...rowsProductParams, ...rowsCountryParams]
    );

    // Aggregate stats must cover every matching row, not just the LIMIT-ed
    // page returned above — otherwise orgs with more schedules than the
    // default/cap limit get silently understated headline totals. Scoped by
    // the same WHERE filters but with no LIMIT.
    //
    // Recognized/deferred come from a LATERAL aggregate over each schedule's
    // monthly_schedule allocations. The aggregate subquery collapses to one
    // row per schedule, so SUM(rrs.total_amount) is not multiplied by the
    // allocation count (a plain LATERAL jsonb_array_elements join inflated
    // booked by ~12x for annual schedules).
    //
    // When a from/to month range is given, recognized/deferred sum only
    // allocations inside the range, and booked counts a schedule's full
    // amount only when its first allocation month falls inside the range
    // matching aggregateSchedules() newBookings semantics in the engine.
    const dateParams: string[] = [];
    const allocConds: string[] = [];
    const bookedConds: string[] = [];
    let nextPlaceholder = 2;
    if (fromMonth) {
      allocConds.push(`a->>'month' >= $${nextPlaceholder}`);
      bookedConds.push(`rrs.monthly_schedule->0->>'month' >= $${nextPlaceholder}`);
      dateParams.push(fromMonth);
      nextPlaceholder++;
    }
    if (toMonth) {
      allocConds.push(`a->>'month' <= $${nextPlaceholder}`);
      bookedConds.push(`rrs.monthly_schedule->0->>'month' <= $${nextPlaceholder}`);
      dateParams.push(toMonth);
      nextPlaceholder++;
    }
    const allocRangeWhere = allocConds.length
      ? ` WHERE ${allocConds.join(" AND ")}`
      : "";
    const bookedExpr = bookedConds.length
      ? `SUM(CASE WHEN ${bookedConds.join(" AND ")} THEN rrs.total_amount ELSE 0 END)`
      : `SUM(rrs.total_amount)`;

    const {
      productFilter: statsProductFilter,
      productParams: statsProductParams,
      countryFilter: statsCountryFilter,
      countryParams: statsCountryParams,
    } = buildProductAndCountryFilters(nextPlaceholder);

    const statsRows = await client.unsafe(
      `SELECT
         rrs.status,
         ${bookedExpr} AS booked,
         COALESCE(SUM(alloc.recognized_amount), 0) AS recognized,
         COALESCE(SUM(alloc.deferred_amount), 0) AS deferred
       FROM rev_rec_schedules rrs
       CROSS JOIN LATERAL (
         SELECT
           COALESCE(SUM((a->>'amount')::numeric) FILTER (WHERE (a->>'recognized')::boolean), 0) AS recognized_amount,
           COALESCE(SUM((a->>'amount')::numeric) FILTER (WHERE NOT (a->>'recognized')::boolean), 0) AS deferred_amount
         FROM jsonb_array_elements(rrs.monthly_schedule) AS a${allocRangeWhere}
       ) alloc
       WHERE rrs.org_id = $1 AND ${statusFilter}${revenueFilter}${statsProductFilter}${statsCountryFilter}
       GROUP BY rrs.status`,
      [ctx.orgId, ...dateParams, ...statsProductParams, ...statsCountryParams]
    );

    let closedBooked = 0, closedRecognized = 0, closedDeferred = 0;
    let projectedBooked = 0, projectedRecognized = 0, projectedDeferred = 0;
    for (const row of statsRows) {
      const isProjected = row.status === "projected";
      const booked = Number(row.booked) || 0;
      const recognized = Number(row.recognized) || 0;
      const deferred = Number(row.deferred) || 0;
      if (isProjected) {
        projectedBooked += booked;
        projectedRecognized += recognized;
        projectedDeferred += deferred;
      } else {
        closedBooked += booked;
        closedRecognized += recognized;
        closedDeferred += deferred;
      }
    }

    // Row-level table/drill-down data still comes from the LIMIT-ed page.
    const dealSet = new Set<string>();
    for (const row of schedules) {
      dealSet.add(String(row.deal_hubspot_id));
    }

    // Build distinct product list and country list for filter UI
    const productNames = new Set<string>();
    const countryPatterns = new Set<string>();
    for (const row of schedules) {
      if (row.line_item_name) productNames.add(String(row.line_item_name));
      // Region hint from a deal-name code prefix (e.g. "EMEA - DE - Acme" -> "DE"); see regionHintFromDealName.
      const hint = regionHintFromDealName(String(row.deal_name || ""));
      if (hint) countryPatterns.add(hint);
    }

    const round = (n: number) => Math.round(n * 100) / 100;

    // Field-level RBAC: schedules are per-deal rows; total_amount is a direct
    // transform of the restricted deals.amount, so it follows the deals.amount
    // rule (same treatment as /api/rev-rec/leakage). Aggregate stats below are
    // intentionally not redacted per the documented aggregate-route scoping.
    const dealVisibility = await getScopedFieldVisibility(ctx.orgId, "deals");
    const hiddenFields = hiddenFieldsForRole(dealVisibility, ctx.role);
    const redactedSchedules = redactRecords(
      schedules as unknown as Record<string, unknown>[],
      hiddenFields,
      {
        ...DEAL_FIELD_ALIASES,
        total_amount: "amount",
        monthly_schedule: "amount",
        owner: "hubspot_owner_id",
      }
    );

    return NextResponse.json({
      schedules: redactedSchedules,
      count: schedules.length,
      dealCount: dealSet.size,
      mode,
      filters: {
        products: Array.from(productNames).sort(),
        countries: Array.from(countryPatterns).sort(),
      },
      stats: {
        closed: {
          totalBooked: round(closedBooked),
          totalRecognized: round(closedRecognized),
          totalDeferred: round(closedDeferred),
        },
        projected: {
          totalBooked: round(projectedBooked),
          totalRecognized: round(projectedRecognized),
          totalDeferred: round(projectedDeferred),
        },
        combined: {
          totalBooked: round(closedBooked + projectedBooked),
          totalRecognized: round(closedRecognized + projectedRecognized),
          totalDeferred: round(closedDeferred + projectedDeferred),
        },
      },
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to fetch schedules";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
