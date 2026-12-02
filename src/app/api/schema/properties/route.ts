import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import {
  getScopedFieldVisibility,
  hiddenFieldsForRole,
} from "@/lib/auth/apply-field-visibility";

/**
 * GET /api/schema/properties?objectType=deals
 *
 * Returns field definitions with types and enumeration options for a CRM object type.
 * Options are derived from actual data in the database (distinct values) for
 * enumeration-type fields like dealstage, pipeline, hs_forecast_category.
 *
 * Also includes pipeline stage labels when available from appConfig.
 */
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const url = new URL(request.url);
  const objectType = url.searchParams.get("objectType") || "deals";
  const field = url.searchParams.get("field");

  try {
    // Field-level RBAC: distinct-value lookups enumerate raw property values
    // across every record, so restricted fields return no options.
    const visibility = await getScopedFieldVisibility(ctx.orgId, objectType);
    const hiddenFields = hiddenFieldsForRole(visibility, ctx.role);

    // If a specific field is requested, return distinct values for it
    if (field) {
      const safeField = field.replace(/[^a-zA-Z0-9_]/g, "");
      if (hiddenFields.has(safeField)) {
        return NextResponse.json({ field, options: [], restricted: true });
      }
      const rows = await client.unsafe(
        `SELECT DISTINCT properties->>'${safeField}' AS val
         FROM crm_objects
         WHERE org_id = $1
           AND object_type = $2
           AND properties->>'${safeField}' IS NOT NULL
           AND properties->>'${safeField}' != ''
         ORDER BY val
         LIMIT 500`,
        [ctx.orgId, objectType]
      );

      const options = rows.map((r) => ({
        value: String(r.val),
        label: String(r.val),
      }));

      return NextResponse.json({ field, options });
    }

    // Return all known enum fields with their options
    const enumFields = [
      "dealstage",
      "pipeline",
      "hs_forecast_category",
      "hs_deal_type",
      "deal_currency_code",
      "hubspot_owner_id",
      "hs_is_closed_won",
      "hs_is_closed",
    ].filter((f) => !hiddenFields.has(f));

    const fieldOptions: Record<string, { value: string; label: string }[]> = {};

    for (const f of enumFields) {
      const rows = await client.unsafe(
        `SELECT DISTINCT properties->>'${f}' AS val
         FROM crm_objects
         WHERE org_id = $1
           AND object_type = $2
           AND properties->>'${f}' IS NOT NULL
           AND properties->>'${f}' != ''
         ORDER BY val
         LIMIT 200`,
        [ctx.orgId, objectType]
      );

      fieldOptions[f] = rows.map((r) => ({
        value: String(r.val),
        label: String(r.val),
      }));
    }

    // Enhance with pipeline stage labels if available
    try {
      const configRow = await client.unsafe(
        `SELECT value FROM app_config WHERE key = 'hubspot_pipelines'`
      );
      if (configRow.length > 0) {
        const pipelineData = JSON.parse(String(configRow[0].value));
        if (pipelineData.pipelines) {
          // Replace dealstage options with labeled versions
          const stageMap = new Map<string, string>();
          const pipelineMap = new Map<string, string>();
          for (const p of pipelineData.pipelines) {
            pipelineMap.set(p.id, p.label);
            for (const s of p.stages || []) {
              stageMap.set(s.id, s.label);
            }
          }

          if (fieldOptions.dealstage) {
            fieldOptions.dealstage = fieldOptions.dealstage.map((o) => ({
              value: o.value,
              label: stageMap.get(o.value) || o.label,
            }));
          }
          if (fieldOptions.pipeline) {
            fieldOptions.pipeline = fieldOptions.pipeline.map((o) => ({
              value: o.value,
              label: pipelineMap.get(o.value) || o.label,
            }));
          }
        }
      }
    } catch {
      // Pipeline labels not available — use raw values
    }

    // Enhance owner IDs with names
    try {
      const ownerRow = await client.unsafe(
        `SELECT value FROM app_config WHERE key = 'hubspot_owners'`
      );
      if (ownerRow.length > 0) {
        const ownerData = JSON.parse(String(ownerRow[0].value));
        if (ownerData.owners && fieldOptions.hubspot_owner_id) {
          const ownerNameMap = new Map<string, string>();
          for (const o of ownerData.owners) {
            const name = [o.firstName, o.lastName].filter(Boolean).join(" ");
            if (name) ownerNameMap.set(String(o.id), name);
          }
          fieldOptions.hubspot_owner_id = fieldOptions.hubspot_owner_id.map((o) => ({
            value: o.value,
            label: ownerNameMap.get(o.value) || o.label,
          }));
        }
      }
    } catch {
      // Owner names not available — use raw IDs
    }

    return NextResponse.json({ objectType, fieldOptions });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to fetch properties";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
