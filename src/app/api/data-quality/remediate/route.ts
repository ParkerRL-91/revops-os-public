import { NextRequest, NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { getRemediationById } from "@/lib/data-quality/remediations";
import { batchUpdateHubSpot, type BatchUpdateRecord } from "@/lib/hubspot/batch-update";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";

/**
 * POST /api/data-quality/remediate
 *
 * Preview or apply a remediation action.
 * Body: { remediationId, mode: 'preview' | 'apply', records?: RemediationRecord[], syncToHubSpot?: boolean }
 */
export async function POST(request: NextRequest) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  if (ctx.role === "viewer") {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }

  try {
    const body = await request.json();
    const { remediationId, mode, records, syncToHubSpot } = body as {
      remediationId: string;
      mode: "preview" | "apply";
      records?: { hubspotId: string; name: string; objectType: string; field: string; currentValue: string | null; proposedValue: string }[];
      syncToHubSpot?: boolean;
    };

    const remediation = getRemediationById(remediationId);
    if (!remediation) {
      return NextResponse.json({ error: "Remediation not found" }, { status: 404 });
    }

    if (mode === "preview") {
      const preview = await remediation.previewFn(ctx.orgId);
      return NextResponse.json(preview);
    }

    if (mode === "apply") {
      if (!records || records.length === 0) {
        return NextResponse.json({ error: "No records to apply" }, { status: 400 });
      }

      // Apply to local DB first
      const result = await remediation.applyFn(ctx.orgId, records);

      // Sync to HubSpot if requested
      let hubspotSync = null;
      if (syncToHubSpot && result.updated > 0) {
        try {
          const updates: BatchUpdateRecord[] = records.map((r) => ({
            id: r.hubspotId,
            properties: { [r.field]: r.proposedValue },
          }));

          const objectType = records[0]?.objectType ?? "deals";
          hubspotSync = await batchUpdateHubSpot(ctx.orgId, objectType, updates);
        } catch (e) {
          hubspotSync = {
            total: result.updated,
            updated: 0,
            failed: result.updated,
            errors: [{ id: "batch", message: e instanceof Error ? e.message : "HubSpot sync failed" }],
          };
        }
      }

      await logAuditEvent({
        orgId: ctx.orgId,
        userId: ctx.userId,
        action: AUDIT_ACTIONS.DQ_REMEDIATE,
        entityType: "data_quality_remediation",
        entityId: remediationId,
        changes: {
          records: {
            before: records.map((r) => ({ hubspotId: r.hubspotId, field: r.field, value: r.currentValue })),
            after: records.map((r) => ({ hubspotId: r.hubspotId, field: r.field, value: r.proposedValue })),
          },
        },
        request,
      });

      return NextResponse.json({ ...result, hubspotSync });
    }

    return NextResponse.json({ error: "Invalid mode — use 'preview' or 'apply'" }, { status: 400 });
  } catch (e) {
    console.error("Remediation failed:", e);
    return NextResponse.json({ error: "Remediation failed" }, { status: 500 });
  }
}
