import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db } from "@/lib/db";
import { forecastFieldMappings } from "@/lib/db/forecast-schema";
import { eq, and } from "drizzle-orm";
import { MODEL_FIELDS, REQUIRED_MODEL_FIELDS, type ModelFieldKey } from "@/lib/forecast/types";
import { clearMappingCache, getEffectiveFieldMappings } from "@/lib/forecast/resolver";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import { readJson } from "@/lib/api/read-json";

// GET /api/forecast/field-mappings — return current mappings + validation
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const mappings = await db
    .select()
    .from(forecastFieldMappings)
    .where(eq(forecastFieldMappings.orgId, ctx.orgId));

  // Validation reflects the *effective* mapping (explicit rows + MODEL_FIELDS
  // defaults) — a fresh org with zero explicit rows is still "complete" for
  // the 5 required fields because they all resolve via defaultProperty.
  const effective = getEffectiveFieldMappings(mappings);
  const mappedFields = new Set(effective.map((m) => m.modelField));
  const missingRequired = REQUIRED_MODEL_FIELDS.filter((f) => !mappedFields.has(f));
  const isComplete = missingRequired.length === 0;

  return NextResponse.json({
    mappings,
    effectiveMappings: effective,
    validation: {
      isComplete,
      missingRequired,
      totalMapped: effective.length,
      totalRequired: REQUIRED_MODEL_FIELDS.length,
    },
  });
}

// PUT /api/forecast/field-mappings — bulk upsert mappings
export async function PUT(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  if (ctx.role === "viewer") {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const { mappings } = body as {
    mappings: Array<{
      modelField: string;
      crmObjectType: string;
      crmPropertyName: string;
      transformExpression?: string;
    }>;
  };

  if (!Array.isArray(mappings)) {
    return NextResponse.json({ error: "mappings must be an array" }, { status: 400 });
  }

  // Validate model fields
  for (const m of mappings) {
    if (!(m.modelField in MODEL_FIELDS)) {
      return NextResponse.json(
        { error: `Invalid model field: ${m.modelField}` },
        { status: 400 }
      );
    }
    if (!m.crmObjectType || !m.crmPropertyName) {
      return NextResponse.json(
        { error: `crmObjectType and crmPropertyName required for ${m.modelField}` },
        { status: 400 }
      );
    }
  }

  try {
    // Atomic delete + insert in a transaction to prevent data loss on failure
    await db.transaction(async (tx) => {
      await tx.delete(forecastFieldMappings).where(eq(forecastFieldMappings.orgId, ctx.orgId));

      if (mappings.length > 0) {
        await tx.insert(forecastFieldMappings).values(
          mappings.map((m) => ({
            orgId: ctx.orgId,
            modelField: m.modelField,
            crmObjectType: m.crmObjectType,
            crmPropertyName: m.crmPropertyName,
            transformExpression: m.transformExpression || null,
            isRequired: REQUIRED_MODEL_FIELDS.includes(m.modelField as ModelFieldKey),
          }))
        );
      }
    });

    // Invalidate the field mapping cache so next engine run picks up new mappings immediately
    clearMappingCache();

    // Return updated mappings
    const updated = await db
      .select()
      .from(forecastFieldMappings)
      .where(eq(forecastFieldMappings.orgId, ctx.orgId));

    const effective = getEffectiveFieldMappings(updated);
    const mappedFields = new Set(effective.map((m) => m.modelField));
    const missingRequired = REQUIRED_MODEL_FIELDS.filter((f) => !mappedFields.has(f));

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.FORECAST_FIELD_MAPPINGS_UPDATE,
      entityType: "forecast_field_mapping",
      changes: { mappings: { before: undefined, after: updated } },
      request,
    });

    return NextResponse.json({
      mappings: updated,
      effectiveMappings: effective,
      validation: {
        isComplete: missingRequired.length === 0,
        missingRequired,
        totalMapped: effective.length,
        totalRequired: REQUIRED_MODEL_FIELDS.length,
      },
    });
  } catch (e) {
    console.error("Failed to save field mappings:", e);
    return NextResponse.json({ error: "Failed to save field mappings" }, { status: 500 });
  }
}
