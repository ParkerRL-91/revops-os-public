import { NextResponse, type NextRequest } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { eq, and } from "drizzle-orm";
import { getErrorMessage } from "@/lib/utils";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import { resolveQuotaPlan } from "@/lib/team/quota-resolver";
import { getOrgConfigSection } from "@/lib/config/registry";
import { readJson } from "@/lib/api/read-json";

const METRIC_TYPES = ["revenue", "arr", "units", "logos", "activity"] as const;
const CADENCES = ["yearly", "quarterly", "monthly"] as const;
const ATTAINMENT_BASES = ["closed_won", "recognized_revenue"] as const;
const ROLL_UP_MODES = ["rep_to_team", "none"] as const;

async function findOwnedPlan(orgId: string, id: string) {
  return db.query.quotaPlans.findFirst({
    where: and(eq(schema.quotaPlans.id, id), eq(schema.quotaPlans.orgId, orgId)),
  });
}

// GET /api/quota-plans/:id
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const { id } = await params;

  const plan = await findOwnedPlan(ctx.orgId, id);
  if (!plan) return NextResponse.json({ error: "Quota plan not found" }, { status: 404 });

  const [orgSettings, quotaConfig] = await Promise.all([
    getOrgConfigSection(ctx.orgId, "orgSettings"),
    getOrgConfigSection(ctx.orgId, "quotaConfig"),
  ]);

  return NextResponse.json({ plan: resolveQuotaPlan(plan, orgSettings, quotaConfig) });
}

function validatePatch(body: Record<string, unknown>): string | null {
  if (body.name !== undefined && (typeof body.name !== "string" || !body.name)) return "name must be a non-empty string";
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
  if (body.status !== undefined && !["active", "archived"].includes(body.status as string)) {
    return "status must be active or archived";
  }
  return null;
}

// PUT /api/quota-plans/:id — update plan fields (cadence is versioned via
// the plan row itself, not retroactively reinterpreted for existing quota
// rows — changing it only affects how NEW quotas rows against this plan are
// read going forward; see's immutability guarantee).
export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  if (ctx.role === "viewer") {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }
  const { id } = await params;

  const existing = await findOwnedPlan(ctx.orgId, id);
  if (!existing) return NextResponse.json({ error: "Quota plan not found" }, { status: 404 });

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const error = validatePatch(body);
  if (error) return NextResponse.json({ error }, { status: 400 });

  const updates: Record<string, unknown> = { updatedAt: new Date() };
  for (const field of [
    "name",
    "metricType",
    "metricUnit",
    "attainmentBasis",
    "cadence",
    "fiscalYearStartMonth",
    "rampSchedule",
    "prorationEnabled",
    "rollUpMode",
    "status",
  ] as const) {
    if (body[field] !== undefined) updates[field] = body[field];
  }

  try {
    const [updated] = await db
      .update(schema.quotaPlans)
      .set(updates)
      .where(eq(schema.quotaPlans.id, id))
      .returning();

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.QUOTA_PLAN_UPDATE,
      entityType: "quota_plan",
      entityId: id,
      changes: { plan: { before: existing, after: updated } },
      request,
    });

    const [orgSettings, quotaConfig] = await Promise.all([
      getOrgConfigSection(ctx.orgId, "orgSettings"),
      getOrgConfigSection(ctx.orgId, "quotaConfig"),
    ]);

    return NextResponse.json({ plan: resolveQuotaPlan(updated, orgSettings, quotaConfig) });
  } catch (e) {
    console.error("Failed to update quota plan:", getErrorMessage(e));
    return NextResponse.json({ error: "Failed to update quota plan" }, { status: 500 });
  }
}

// DELETE /api/quota-plans/:id — soft archive (never-delete rule). Existing
// `quotas` rows referencing this plan are untouched; the plan simply stops
// being offered as an active option going forward.
export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  if (ctx.role === "viewer") {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }
  const { id } = await params;

  const existing = await findOwnedPlan(ctx.orgId, id);
  if (!existing) return NextResponse.json({ error: "Quota plan not found" }, { status: 404 });

  const [archived] = await db
    .update(schema.quotaPlans)
    .set({ status: "archived", updatedAt: new Date() })
    .where(eq(schema.quotaPlans.id, id))
    .returning();

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS.QUOTA_PLAN_ARCHIVE,
    entityType: "quota_plan",
    entityId: id,
    changes: { status: { before: existing.status, after: archived.status } },
    request: _request,
  });

  return NextResponse.json({ archived: true });
}
