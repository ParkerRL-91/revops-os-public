import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { requireRole } from "@/lib/auth/permissions";
import { db, schema } from "@/lib/db";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import { getEffectiveMetrics, computeMetric, metricDefinitionErrors, BUILTIN_METRICS, type MetricDefinitionBody, type MetricFormat } from "@/lib/metrics/registry";
import { getErrorMessage } from "@/lib/utils";
import { readJson } from "@/lib/api/read-json";

const VALID_FORMATS: MetricFormat[] = ["number", "currency", "percent"];
const VALID_AGG_FUNCTIONS = ["SUM", "COUNT", "COUNT_DISTINCT", "AVG", "MIN", "MAX", "MEDIAN", "STDDEV", "PERCENTILE_90"];
const KEY_PATTERN = /^[a-z0-9_]+$/;

function validateDefinition(body: Record<string, unknown>): string | null {
  if (!body.key || typeof body.key !== "string" || !KEY_PATTERN.test(body.key)) {
    return "key is required and must match [a-z0-9_]+";
  }
  if (!body.name || typeof body.name !== "string") return "name is required";
  if (body.format !== undefined && !VALID_FORMATS.includes(body.format as MetricFormat)) {
    return `format must be one of ${VALID_FORMATS.join(", ")}`;
  }
  const definition = body.definition as Partial<MetricDefinitionBody> | undefined;
  if (!definition || typeof definition !== "object") return "definition is required";
  if (!definition.objectType || typeof definition.objectType !== "string") return "definition.objectType is required";
  if (!definition.aggregation || typeof definition.aggregation !== "object") return "definition.aggregation is required";
  if (!definition.aggregation.field || typeof definition.aggregation.field !== "string") return "definition.aggregation.field is required";
  if (!VALID_AGG_FUNCTIONS.includes(definition.aggregation.function)) {
    return `definition.aggregation.function must be one of ${VALID_AGG_FUNCTIONS.join(", ")}`;
  }
  if (definition.ratioOf) {
    if (!definition.ratioOf.aggregation?.field || !VALID_AGG_FUNCTIONS.includes(definition.ratioOf.aggregation.function)) {
      return "definition.ratioOf.aggregation must have a valid field and function";
    }
  }
  // Fields, filters and operators are checked by parsing the recipe config the
  // definition executes as.
  const parseErrors = metricDefinitionErrors(definition);
  if (parseErrors.length > 0) return parseErrors.join("; ");
  return null;
}

/**
 * GET /api/metrics — the org's effective metric registry (built-ins merged
 * with org-defined `metric_definitions` rows). Pass `?compute=true` to also
 * resolve each metric's current value (used by the settings preview panel);
 * omitted, this is a cheap definitions-only list.
 */
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const { searchParams } = new URL(request.url);
  const shouldCompute = searchParams.get("compute") === "true";

  try {
    const effective = await getEffectiveMetrics(ctx.orgId);
    const metrics = Object.values(effective).filter((m) => m.status === "active");

    if (!shouldCompute) {
      return NextResponse.json({ metrics });
    }

    const withValues = await Promise.all(
      metrics.map(async (metric) => ({
        ...metric,
        value: await computeMetric(ctx.orgId, metric),
      }))
    );
    return NextResponse.json({ metrics: withValues });
  } catch (e) {
    console.error("Metrics list error:", getErrorMessage(e));
    return NextResponse.json({ error: "Failed to list metrics" }, { status: 500 });
  }
}

/**
 * POST /api/metrics — create (or override a built-in with) an org-defined
 * metric. Role-gated like every other admin config write.
 */
export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const denied = requireRole(ctx, "manager", "define metrics");
  if (denied) return denied;

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const error = validateDefinition(body);
  if (error) return NextResponse.json({ error }, { status: 400 });

  try {
    const [row] = await db
      .insert(schema.metricDefinitions)
      .values({
        orgId: ctx.orgId,
        key: body.key,
        name: body.name,
        description: body.description ?? null,
        format: body.format ?? "number",
        objectType: body.definition.objectType,
        definition: body.definition,
        status: "active",
        createdBy: ctx.userId,
      })
      .onConflictDoUpdate({
        target: [schema.metricDefinitions.orgId, schema.metricDefinitions.key],
        set: {
          name: body.name,
          description: body.description ?? null,
          format: body.format ?? "number",
          objectType: body.definition.objectType,
          definition: body.definition,
          updatedAt: new Date(),
        },
      })
      .returning();

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.METRIC_DEFINITION_CREATE,
      entityType: "metric_definition",
      entityId: row.id,
      changes: { metric: { before: BUILTIN_METRICS[body.key] ?? null, after: row } },
      request,
    });

    return NextResponse.json({ metric: row }, { status: 201 });
  } catch (e) {
    console.error("Metric create error:", getErrorMessage(e));
    return NextResponse.json({ error: "Failed to create metric" }, { status: 500 });
  }
}
