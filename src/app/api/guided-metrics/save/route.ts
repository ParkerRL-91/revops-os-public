import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { requireRole } from "@/lib/auth/permissions";
import { readJson } from "@/lib/api/read-json";
import { GuidedMetricError, saveGuidedMetric, sanitizeAnswers } from "@/lib/guided-metrics/server";

/**
 * POST /api/guided-metrics/save
 *
 * Body: { templateId, answers, name?, createReport?, reportId? }.
 * Creates (or, with reportId, updates) the recipe the guided metric runs as,
 * and a report with sourceType "guided_metric" that keeps the answers so it
 * can be re-opened. Runs the recipe once so a dataset exists for dashboard
 * widgets. Manager or admin, like creating recipes and reports.
 */
// audit-exempt: delegates to saveGuidedMetric (src/lib/guided-metrics/server.ts), which calls logAuditEvent with the request for every recipe and report it creates or updates
export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const denied = requireRole(ctx, "manager", "save guided metrics");
  if (denied) return denied;

  const body = await readJson<{ templateId?: unknown; answers?: unknown; name?: unknown; createReport?: unknown; reportId?: unknown }>(request);
  if (body instanceof NextResponse) return body;
  if (typeof body?.templateId !== "string") {
    return NextResponse.json({ error: "templateId is required" }, { status: 400 });
  }
  try {
    const result = await saveGuidedMetric({
      orgId: ctx.orgId,
      userId: ctx.userId,
      role: ctx.role,
      templateId: body.templateId,
      answers: sanitizeAnswers(body.answers),
      name: typeof body.name === "string" ? body.name : undefined,
      createReport: body.createReport !== false,
      reportId: typeof body.reportId === "string" ? body.reportId : undefined,
      request,
    });
    return NextResponse.json(result, { status: body.reportId ? 200 : 201 });
  } catch (error) {
    if (error instanceof GuidedMetricError) {
      return NextResponse.json({ error: error.message, ...error.details }, { status: error.status });
    }
    console.error("guided-metrics save failed:", error);
    return NextResponse.json({ error: "Saving failed. Try again." }, { status: 500 });
  }
}
