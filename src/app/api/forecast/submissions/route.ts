import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import {
  validateSubmission,
  validateOverride,
  upsertSubmission,
  applyOverride,
  getSubmissionsByPeriod,
} from "@/lib/forecast/submissions";
import { getOrgConfigSection } from "@/lib/config/registry";
import { readJson } from "@/lib/api/read-json";

/**
 * GET /api/forecast/submissions
 * Query params: scenarioId (required), period (optional), userId (optional)
 */
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const url = new URL(request.url);
  const scenarioId = url.searchParams.get("scenarioId");
  const period = url.searchParams.get("period");
  const userId = url.searchParams.get("userId");

  if (!scenarioId) {
    return NextResponse.json({ error: "scenarioId is required" }, { status: 400 });
  }
  if (!period) {
    return NextResponse.json({ error: "period is required" }, { status: 400 });
  }

  const submissions = await getSubmissionsByPeriod(
    scenarioId,
    period,
    userId || undefined
  );

  return NextResponse.json({ submissions });
}

/**
 * POST /api/forecast/submissions
 * Body: { scenarioId, period, forecastCategory, submittedAmount }
 */
export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const forecastCategories = await getOrgConfigSection(ctx.orgId, "forecastCategories");
  const validCategoryIds = forecastCategories.categories
    .filter((c) => !c.archived)
    .map((c) => c.id);
  const validation = validateSubmission(body, validCategoryIds);
  if (!validation.valid) {
    return NextResponse.json({ errors: validation.errors }, { status: 400 });
  }

  const submission = await upsertSubmission(ctx.orgId, ctx.userId, {
    scenarioId: body.scenarioId,
    period: body.period,
    forecastCategory: body.forecastCategory,
    submittedAmount: body.submittedAmount,
  });

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS.FORECAST_SUBMIT,
    entityType: "forecast_submission",
    entityId: submission?.id ?? null,
    changes: {
      submission: {
        before: null,
        after: {
          period: body.period,
          forecastCategory: body.forecastCategory,
          submittedAmount: body.submittedAmount,
        },
      },
    },
    request,
  });

  return NextResponse.json({ submission }, { status: 201 });
}

/**
 * PATCH /api/forecast/submissions
 * Admin-only. Body: { submissionId, overrideAmount, overrideReason }
 */
export async function PATCH(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  if (ctx.role !== "admin") {
    return NextResponse.json({ error: "Admin access required" }, { status: 403 });
  }

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const validation = validateOverride(body);
  if (!validation.valid) {
    return NextResponse.json({ errors: validation.errors }, { status: 400 });
  }

  const updated = await applyOverride(ctx.orgId, ctx.userId, {
    submissionId: body.submissionId,
    overrideAmount: body.overrideAmount,
    overrideReason: body.overrideReason,
  }, request);

  if (!updated) {
    return NextResponse.json({ error: "Submission not found" }, { status: 404 });
  }

  return NextResponse.json({ submission: updated });
}
