import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import { DEFAULT_ARR_CONFIG, type ArrConfig } from "@/lib/subscriptions/arr-config";

/**
 * GET /api/settings/arr-config
 *
 * Returns the current ARR config merged with defaults.
 * ARR config is tenant-scoped, stored in organizations.orgConfig.arrConfig.
 */
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const org = await db.query.organizations.findFirst({
    where: eq(schema.organizations.id, ctx.orgId),
  });

  const orgConfig = (org?.orgConfig as Record<string, unknown>) ?? {};
  const saved = (orgConfig.arrConfig as Partial<ArrConfig>) ?? {};
  const config: ArrConfig = { ...DEFAULT_ARR_CONFIG, ...saved };

  return NextResponse.json(config);
}

/**
 * PUT /api/settings/arr-config
 *
 * Admin-only. Validates and persists a full or partial ArrConfig, audit-logged.
 */
export async function PUT(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  if (ctx.role !== "admin") {
    return NextResponse.json({ error: "Admin access required" }, { status: 403 });
  }

  let body: Partial<ArrConfig>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  // Validate methodology
  if (
    body.methodology !== undefined &&
    !["hs_arr", "net_amount", "hybrid"].includes(body.methodology)
  ) {
    return NextResponse.json(
      { error: "Invalid methodology. Must be hs_arr, net_amount, or hybrid." },
      { status: 400 }
    );
  }

  // Validate effectiveStartBasis
  if (
    body.effectiveStartBasis !== undefined &&
    !["first_of_next_month", "close_date", "billing_start_date"].includes(
      body.effectiveStartBasis
    )
  ) {
    return NextResponse.json(
      {
        error:
          "Invalid effectiveStartBasis. Must be first_of_next_month, close_date, or billing_start_date.",
      },
      { status: 400 }
    );
  }

  // Validate numeric fields
  if (
    body.termInferenceThreshold !== undefined &&
    (typeof body.termInferenceThreshold !== "number" ||
      body.termInferenceThreshold < 0.1 ||
      body.termInferenceThreshold > 5)
  ) {
    return NextResponse.json(
      { error: "termInferenceThreshold must be a number between 0.1 and 5." },
      { status: 400 }
    );
  }

  if (
    body.termCapMonths !== undefined &&
    (typeof body.termCapMonths !== "number" ||
      body.termCapMonths < 12 ||
      body.termCapMonths > 120)
  ) {
    return NextResponse.json(
      { error: "termCapMonths must be a number between 12 and 120." },
      { status: 400 }
    );
  }

  if (
    body.defaultTermMonths !== undefined &&
    (typeof body.defaultTermMonths !== "number" || body.defaultTermMonths < 1)
  ) {
    return NextResponse.json(
      { error: "defaultTermMonths must be a positive number." },
      { status: 400 }
    );
  }

  if (
    body.renewingSoonDays !== undefined &&
    (typeof body.renewingSoonDays !== "number" ||
      body.renewingSoonDays < 1 ||
      body.renewingSoonDays > 365)
  ) {
    return NextResponse.json(
      { error: "renewingSoonDays must be a number between 1 and 365." },
      { status: 400 }
    );
  }

  // Validate arrays
  if (body.includedPipelines !== undefined && !Array.isArray(body.includedPipelines)) {
    return NextResponse.json(
      { error: "includedPipelines must be an array." },
      { status: 400 }
    );
  }

  if (body.includedDealTypes !== undefined && !Array.isArray(body.includedDealTypes)) {
    return NextResponse.json(
      { error: "includedDealTypes must be an array." },
      { status: 400 }
    );
  }

  // Merge with defaults and persist into organizations.orgConfig.arrConfig
  const org = await db.query.organizations.findFirst({
    where: eq(schema.organizations.id, ctx.orgId),
  });

  const orgConfig = (org?.orgConfig as Record<string, unknown>) ?? {};
  const currentConfig: ArrConfig = {
    ...DEFAULT_ARR_CONFIG,
    ...((orgConfig.arrConfig as Partial<ArrConfig>) ?? {}),
  };

  const merged: ArrConfig = { ...currentConfig, ...body };

  await db
    .update(schema.organizations)
    .set({
      orgConfig: { ...orgConfig, arrConfig: merged },
      updatedAt: new Date(),
    })
    .where(eq(schema.organizations.id, ctx.orgId));

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS.SETTINGS_UPDATE,
    entityType: "arr_config",
    entityId: ctx.orgId,
    changes: {
      arrConfig: { before: currentConfig, after: merged },
    },
    request,
  });

  return NextResponse.json(merged);
}
