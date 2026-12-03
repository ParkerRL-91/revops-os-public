import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { readJson } from "@/lib/api/read-json";
import { GuidedMetricError, previewGuidedMetric, sanitizeAnswers } from "@/lib/guided-metrics/server";

/**
 * POST /api/guided-metrics/preview
 *
 * Body: { templateId, answers }. Rebuilds the recipe config on the server from
 * the template and answers (never from a client config), checks readiness,
 * and runs it row-limited through parseRecipeConfig and executeRecipeQuery.
 * A metric that is not ready answers 422 with the reasons or the pending
 * questions; a query failure answers 500 with a readable error, never an
 * empty result.
 */
// role-exempt: a preview is a row-limited, read-only query for every role, like running a report; it writes nothing
// audit-exempt: read-only preview; no record is created or changed
export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const body = await readJson<{ templateId?: unknown; answers?: unknown }>(request);
  if (body instanceof NextResponse) return body;
  if (typeof body?.templateId !== "string") {
    return NextResponse.json({ error: "templateId is required" }, { status: 400 });
  }
  try {
    const result = await previewGuidedMetric(ctx.orgId, ctx.role, body.templateId, sanitizeAnswers(body.answers));
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof GuidedMetricError) {
      return NextResponse.json({ error: error.message, ...error.details }, { status: error.status });
    }
    console.error("guided-metrics preview failed:", error);
    return NextResponse.json({ error: "The preview failed. Try again." }, { status: 500 });
  }
}
