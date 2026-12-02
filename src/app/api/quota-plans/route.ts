import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { getErrorMessage } from "@/lib/utils";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import { resolveImplicitDefaultPlan, resolveQuotaPlan } from "@/lib/team/quota-resolver";
import { getOrgConfigSection } from "@/lib/config/registry";
import { readJson } from "@/lib/api/read-json";

const METRIC_TYPES = ["revenue", "arr", "units", "logos", "activity"] as const;
const CADENCES = ["yearly", "quarterly", "monthly"] as const;
const ATTAINMENT_BASES = ["closed_won", "recognized_revenue"] as const;
const ROLL_UP_MODES = ["rep_to_team", "none"] as const;

/**
 * GET /api/quota-plans
 *
 * Returns every materialized `quota_plans` row for the org, plus the
 * synthesized implicit Default plan (never persisted — see
 * src/lib/team/quota-resolver.ts) so a caller always has at least one plan
 * to attach quotas to, even for an org that has never created one.
 */
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const [orgSettings, quotaConfig] = await Promise.all([
    getOrgConfigSection(ctx.orgId, "orgSettings"),
    getOrgConfigSection(ctx.orgId, "quotaConfig"),
  ]);

  const rows = await db.query.quotaPlans.findMany({
    where: eq(schema.quotaPlans.orgId, ctx.orgId),
    orderBy: (p, { asc }) => [asc(p.createdAt)],
  });

  const plans = rows.map((row) => resolveQuotaPlan(row, orgSettings, quotaConfig));
  const implicitDefault = resolveImplicitDefaultPlan(orgSettings, quotaConfig);

  return NextResponse.json({ plans: [implicitDefault, ...plans] });
}

function validateBody(body: Record<string, unknown>): string | null {
  if (!body.name || typeof body.name !== "string") return "name is required";
  if (body.metricType !== undefined && !METRIC_TYPES.includes(body.metricType as (typeof METRIC_TYPES)[number])) {
    return `metricType must be one of ${METRIC_TYPES.join(", ")}`;
  }
  if (body.cadence !== undefined && !CADENCES.includes(body.cadence as (typeof CADENCES)[number])) {
    return `cadence must be one of ${CADENCES.join(", ")}`;
  }
  if (
    body.attainmentBasis !== undefined &&
    body.attainmentBasis !== null &&
    !ATTAINMENT_BASES.includes(body.attainmentBasis as (typeof ATTAINMENT_BASES)[number])
  ) {
    return `attainmentBasis must be one of ${ATTAINMENT_BASES.join(", ")}`;
  }
  if (body.rollUpMode !== undefined && !ROLL_UP_MODES.includes(body.rollUpMode as (typeof ROLL_UP_MODES)[number])) {
    return `rollUpMode must be one of ${ROLL_UP_MODES.join(", ")}`;
  }
  if (
    body.fiscalYearStartMonth !== undefined &&
    body.fiscalYearStartMonth !== null &&
    (typeof body.fiscalYearStartMonth !== "number" ||
      body.fiscalYearStartMonth < 1 ||
      body.fiscalYearStartMonth > 12)
  ) {
    return "fiscalYearStartMonth must be an integer 1-12";
  }
  return null;
}

/**
 * POST /api/quota-plans — create a new quota plan.
 *
 * Role-gated like every other admin config write (viewer is 403'd). Creating
 * a plan never touches or reinterprets existing `quotas` rows — it only
 * becomes usable once a `quotas` row is written with this plan's id.
 */
export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  if (ctx.role === "viewer") {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const error = validateBody(body);
  if (error) return NextResponse.json({ error }, { status: 400 });

  try {
    const [plan] = await db
      .insert(schema.quotaPlans)
      .values({
        orgId: ctx.orgId,
        name: body.name,
        metricType: body.metricType ?? "revenue",
        metricUnit: body.metricUnit ?? null,
        attainmentBasis: body.attainmentBasis ?? null,
        cadence: body.cadence ?? "quarterly",
        fiscalYearStartMonth: body.fiscalYearStartMonth ?? null,
        rampSchedule: body.rampSchedule ?? null,
        prorationEnabled: body.prorationEnabled ?? false,
        rollUpMode: body.rollUpMode ?? "rep_to_team",
      })
      .returning();

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.QUOTA_PLAN_CREATE,
      entityType: "quota_plan",
      entityId: plan.id,
      changes: { plan: { before: null, after: plan } },
      request,
    });

    const [orgSettings, quotaConfig] = await Promise.all([
      getOrgConfigSection(ctx.orgId, "orgSettings"),
      getOrgConfigSection(ctx.orgId, "quotaConfig"),
    ]);

    return NextResponse.json({ plan: resolveQuotaPlan(plan, orgSettings, quotaConfig), created: true });
  } catch (e) {
    console.error("Failed to create quota plan:", getErrorMessage(e));
    return NextResponse.json({ error: "Failed to create quota plan" }, { status: 500 });
  }
}
