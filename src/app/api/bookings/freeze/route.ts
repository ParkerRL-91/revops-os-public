import { NextRequest, NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { eq, and, desc } from "drizzle-orm";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import { getOrgConfigSection } from "@/lib/config/registry";
import { resolveBulkDeals } from "@/lib/forecast/resolver";
import { classifyDeal } from "@/lib/bookings/classify";
import type { ForecastDeal } from "@/lib/forecast/types";

/**
 * Bookings Period Freeze
 *
 * Admin-only. Freezes a period's ("YYYY-MM") closed-won bookings totals
 * (grouped by booking type × market segment, per orgConfig.bookingsConfig)
 * and the contributing deal IDs into an append-only, versioned
 * bookings_period_snapshots row. Once frozen, later CRM edits to those
 * deals never change the frozen totals — GET returns the latest frozen
 * version alongside a freshly-computed live total for the same period, so
 * a report can show the live-vs-frozen delta. Unfrozen periods have no
 * row here and every existing bookings surface (forecast engines) keeps
 * computing live exactly as before this table existed.
 *
 * Value basis mirrors bookingsConfig.measure (acv/tcv/arr) — "tcv" (the
 * default) uses dealAmountHomeCurrency, matching the forecast engines'
 * bookings computation (see src/lib/forecast/engines/contracted.ts).
 */

interface PeriodTotal {
  typeId: string;
  segment: string;
  total: number;
}

function bookingValue(deal: ForecastDeal, measure: "acv" | "tcv" | "arr"): number {
  if (measure === "acv" || measure === "arr") return deal.dealARR;
  return deal.dealAmountHomeCurrency || deal.dealARR;
}

async function computeLivePeriodBookings(
  orgId: string,
  period: string
): Promise<{ totals: PeriodTotal[]; dealIds: string[] }> {
  const stageClassification = await getOrgConfigSection(orgId, "stageClassification");
  const bookingsConfig = await getOrgConfigSection(orgId, "bookingsConfig");
  const deals = await resolveBulkDeals(orgId, stageClassification);

  const totalsByKey = new Map<string, PeriodTotal>();
  const dealIds: string[] = [];

  for (const deal of deals) {
    if (!deal.isClosedWon) continue;
    if (!deal.closeDate || !deal.closeDate.startsWith(period)) continue;

    const typeId = classifyDeal({ dealtype: deal.dealType }, bookingsConfig);
    const segment = deal.marketSegment || "default";
    const key = `${typeId}::${segment}`;
    const value = bookingValue(deal, bookingsConfig.measure);

    const existing = totalsByKey.get(key);
    if (existing) {
      existing.total += value;
    } else {
      totalsByKey.set(key, { typeId, segment, total: value });
    }
    dealIds.push(deal.hubspotId);
  }

  return { totals: Array.from(totalsByKey.values()), dealIds };
}

function isValidPeriod(period: unknown): period is string {
  return typeof period === "string" && /^\d{4}-\d{2}$/.test(period);
}

/**
 * GET /api/bookings/freeze?period=YYYY-MM
 *
 * Returns the latest frozen snapshot for the period (if any) plus the
 * live-computed totals for the same period, so the caller can render a
 * live-vs-frozen delta.
 */
export async function GET(request: NextRequest) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const period = request.nextUrl.searchParams.get("period");
  if (!isValidPeriod(period)) {
    return NextResponse.json({ error: "period must be in YYYY-MM format" }, { status: 400 });
  }

  const [latestFrozen] = await db
    .select()
    .from(schema.bookingsPeriodSnapshots)
    .where(
      and(
        eq(schema.bookingsPeriodSnapshots.orgId, ctx.orgId),
        eq(schema.bookingsPeriodSnapshots.period, period)
      )
    )
    .orderBy(desc(schema.bookingsPeriodSnapshots.version))
    .limit(1);

  const live = await computeLivePeriodBookings(ctx.orgId, period);

  return NextResponse.json({
    period,
    frozen: latestFrozen ?? null,
    live: { totals: live.totals, dealCount: live.dealIds.length },
  });
}

/**
 * POST /api/bookings/freeze
 * Body: { period: "YYYY-MM" }
 *
 * Admin-only. Computes live totals/deal IDs for the period and inserts a
 * new, higher-versioned snapshot row — never overwrites a prior freeze.
 * Audit-logged with the before (prior frozen version, if any) and after
 * (new snapshot) for accountability.
 */
export async function POST(request: NextRequest) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  if (ctx.role !== "admin") {
    return NextResponse.json({ error: "Admin access required" }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const period = (body as { period?: unknown } | null)?.period;
  if (!isValidPeriod(period)) {
    return NextResponse.json({ error: "period must be in YYYY-MM format" }, { status: 400 });
  }

  const [priorLatest] = await db
    .select()
    .from(schema.bookingsPeriodSnapshots)
    .where(
      and(
        eq(schema.bookingsPeriodSnapshots.orgId, ctx.orgId),
        eq(schema.bookingsPeriodSnapshots.period, period)
      )
    )
    .orderBy(desc(schema.bookingsPeriodSnapshots.version))
    .limit(1);

  const { totals, dealIds } = await computeLivePeriodBookings(ctx.orgId, period);
  const nextVersion = (priorLatest?.version ?? 0) + 1;

  const [snapshot] = await db
    .insert(schema.bookingsPeriodSnapshots)
    .values({
      orgId: ctx.orgId,
      period,
      version: nextVersion,
      totals,
      dealIds,
      frozenBy: ctx.userId.startsWith("api-key-") ? null : ctx.userId,
    })
    .returning();

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS.BOOKINGS_PERIOD_FREEZE,
    entityType: "bookings_period_snapshot",
    entityId: snapshot.id,
    changes: {
      totals: { before: priorLatest?.totals ?? null, after: totals },
      dealIds: { before: priorLatest?.dealIds ?? null, after: dealIds },
    },
    request,
  });

  return NextResponse.json(snapshot, { status: 201 });
}
