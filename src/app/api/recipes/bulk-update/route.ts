import { NextRequest, NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { requireRole } from "@/lib/auth/permissions";
import { previewBulkUpdate, applyBulkUpdate, type BulkUpdateMapping } from "@/lib/recipes/bulk-updater";
import { batchUpdateHubSpot, type BatchUpdateRecord } from "@/lib/hubspot/batch-update";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";

/**
 * POST /api/recipes/bulk-update
 *
 * Preview or apply a bulk field update from recipe result data.
 * Body: { mode: 'preview' | 'apply', data: Record[], mapping: BulkUpdateMapping, syncToHubSpot?: boolean, snapshotAt?: string }
 *
 * `snapshotAt` is the timestamp returned by a prior `mode: 'preview'` call. On apply, it guards
 * against overwriting records that were modified (e.g. re-synced from a newer HubSpot edit) after
 * the data being applied was captured.
 */
export async function POST(request: NextRequest) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const denied = requireRole(ctx, "manager", "preview bulk updates");
  if (denied) return denied;

  try {
    const body = await request.json();
    const { mode, data, mapping, syncToHubSpot, snapshotAt } = body as {
      mode: "preview" | "apply";
      data: Record<string, unknown>[];
      mapping: BulkUpdateMapping;
      syncToHubSpot?: boolean;
      snapshotAt?: string;
    };

    // Applying rewrites CRM records (and can push them to HubSpot): admin only.
    if (mode === "apply") {
      const applyDenied = requireRole(ctx, "admin", "apply bulk updates");
      if (applyDenied) return applyDenied;
    }

    if (!data || !Array.isArray(data) || data.length === 0) {
      return NextResponse.json({ error: "No data provided" }, { status: 400 });
    }

    if (!mapping?.identifierColumn || !mapping?.targetField || !mapping?.fieldColumn) {
      return NextResponse.json({ error: "Invalid mapping — identifierColumn, fieldColumn, and targetField are required" }, { status: 400 });
    }

    if (mode === "preview") {
      const preview = await previewBulkUpdate(ctx.orgId, data, mapping);
      return NextResponse.json(preview);
    }

    if (mode === "apply") {
      // Apply to local DB first — snapshotAt (from the preceding preview) guards against
      // overwriting records modified since the data being applied was captured.
      const result = await applyBulkUpdate(ctx.orgId, data, mapping, snapshotAt ? new Date(snapshotAt) : undefined);

      // Sync to HubSpot if requested
      let hubspotSync = null;
      if (syncToHubSpot && result.updated > 0) {
        try {
          // Only the rows written locally: a row the staleness check rejected
          // must not reach HubSpot either.
          const updates: BatchUpdateRecord[] = result.applied.map((r) => ({
            id: r.id,
            properties: { [mapping.targetField]: r.value },
          }));

          hubspotSync = await batchUpdateHubSpot(ctx.orgId, mapping.objectType, updates);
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
        action: AUDIT_ACTIONS.RECIPE_BULK_UPDATE,
        entityType: mapping.objectType,
        changes: {
          bulkUpdate: {
            before: null,
            after: {
              targetField: mapping.targetField,
              updated: result.updated,
              failed: result.failed,
              staleSkipped: result.staleSkipped,
              // A rolled-back apply must not read as a bare "updated: 0"; a committed
              // apply whose rows were all stale-skipped is not a rollback.
              ...(result.failed > 0 ? { rollbackReason: result.errors[0] } : {}),
              ...(result.staleSkipped > 0 ? { staleMessages: result.errors } : {}),
              syncedToHubSpot: syncToHubSpot ?? false,
              hubspotSyncResult: hubspotSync,
            },
          },
        },
        request,
      });

      return NextResponse.json({ ...result, hubspotSync });
    }

    return NextResponse.json({ error: "Invalid mode — use 'preview' or 'apply'" }, { status: 400 });
  } catch (e) {
    console.error("Bulk update failed:", e);
    return NextResponse.json({ error: "Bulk update failed" }, { status: 500 });
  }
}
