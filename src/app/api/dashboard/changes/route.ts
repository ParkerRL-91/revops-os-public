import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import {
  DEAL_FIELD_ALIASES,
  getScopedFieldVisibility,
  hiddenFieldsForRole,
  redactRecords,
} from "@/lib/auth/apply-field-visibility";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";

interface Change {
  type: "stage_change" | "amount_change" | "close_date_change" | "new_deal";
  dealName: string;
  hubspotId: string;
  description: string;
  value: number;
  timestamp: string;
}

export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const { searchParams } = new URL(request.url);
  const days = Math.min(Math.max(parseInt(searchParams.get("days") || "7", 10), 1), 90);

  const since = new Date();
  since.setDate(since.getDate() - days);
  const sinceISO = since.toISOString();

  const [stageChangesResult, propChangesResult, newDealsResult] = await Promise.allSettled([
    // Stage changes
    client.unsafe(
      `SELECT
         dsh.deal_hubspot_id AS hubspot_id,
         dsh.from_stage_label,
         dsh.to_stage_label,
         dsh.changed_at,
         co.properties->>'dealname' AS deal_name,
         ${dealAmountHomeCurrencySql("co")} AS amount
       FROM deal_stage_history dsh
       JOIN crm_objects co
         ON co.org_id = dsh.org_id AND co.object_type = 'deals' AND co.hubspot_id = dsh.deal_hubspot_id
       WHERE dsh.org_id = $1
         AND dsh.changed_at >= $2
       ORDER BY dsh.changed_at DESC`,
      [ctx.orgId, sinceISO]
    ),
    // Property changes (amount and closedate)
    client.unsafe(
      `SELECT
         pcl.hubspot_id,
         pcl.property_name,
         pcl.old_value,
         pcl.new_value,
         pcl.changed_at,
         co.properties->>'dealname' AS deal_name,
         ${dealAmountHomeCurrencySql("co")} AS amount
       FROM property_change_log pcl
       JOIN crm_objects co
         ON co.org_id = pcl.org_id AND co.object_type = 'deals' AND co.hubspot_id = pcl.hubspot_id
       WHERE pcl.org_id = $1
         AND pcl.object_type = 'deals'
         AND pcl.property_name IN ('amount', 'closedate')
         AND pcl.changed_at >= $2
       ORDER BY pcl.changed_at DESC`,
      [ctx.orgId, sinceISO]
    ),
    // New deals — use HubSpot's createdate property (not first_synced_at which is set on bulk import)
    client.unsafe(
      `SELECT
         hubspot_id,
         properties->>'dealname' AS deal_name,
         ${dealAmountHomeCurrencySql()} AS amount,
         COALESCE(properties->>'createdate', first_synced_at::text) AS created_at
       FROM crm_objects
       WHERE org_id = $1
         AND object_type = 'deals'
         AND (
           (properties->>'createdate')::timestamp >= $2::timestamp
           OR (properties->>'createdate' IS NULL AND first_synced_at >= $2::timestamp)
         )
       ORDER BY COALESCE((properties->>'createdate')::timestamp, first_synced_at) DESC`,
      [ctx.orgId, sinceISO]
    ),
  ]);

  if (stageChangesResult.status === "rejected") {
    console.error("[changes] stage_changes query failed:", stageChangesResult.reason);
  }
  if (propChangesResult.status === "rejected") {
    console.error("[changes] prop_changes query failed:", propChangesResult.reason);
  }
  if (newDealsResult.status === "rejected") {
    console.error("[changes] new_deals query failed:", newDealsResult.reason);
  }

  const stageChanges = stageChangesResult.status === "fulfilled" ? stageChangesResult.value : [];
  const propChanges = propChangesResult.status === "fulfilled" ? propChangesResult.value : [];
  const newDeals = newDealsResult.status === "fulfilled" ? newDealsResult.value : [];

  const changes: Change[] = [];

  for (const sc of stageChanges) {
    changes.push({
      type: "stage_change",
      dealName: sc.deal_name || "Unknown Deal",
      hubspotId: sc.hubspot_id,
      description: `Stage changed from ${sc.from_stage_label || "unknown"} to ${sc.to_stage_label}`,
      value: Number(sc.amount) || 0,
      timestamp: sc.changed_at,
    });
  }

  for (const pc of propChanges) {
    if (pc.property_name === "amount") {
      changes.push({
        type: "amount_change",
        dealName: pc.deal_name || "Unknown Deal",
        hubspotId: pc.hubspot_id,
        description: `Amount changed from ${pc.old_value || "0"} to ${pc.new_value || "0"}`,
        value: Number(pc.amount) || 0,
        timestamp: pc.changed_at,
      });
    } else {
      changes.push({
        type: "close_date_change",
        dealName: pc.deal_name || "Unknown Deal",
        hubspotId: pc.hubspot_id,
        description: `Close date changed from ${pc.old_value || "none"} to ${pc.new_value || "none"}`,
        value: Number(pc.amount) || 0,
        timestamp: pc.changed_at,
      });
    }
  }

  for (const nd of newDeals) {
    changes.push({
      type: "new_deal",
      dealName: nd.deal_name || "Unknown Deal",
      hubspotId: nd.hubspot_id,
      description: "New deal added to pipeline",
      value: Number(nd.amount) || 0,
      timestamp: nd.created_at ?? nd.first_synced_at,
    });
  }

  changes.sort(
    (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
  );

  // Field-level RBAC: each change row carries the deal name and amount, and
  // amount/close-date change descriptions quote old/new property values, so
  // genericize those descriptions when the underlying field is restricted.
  const dealVisibility = await getScopedFieldVisibility(ctx.orgId, "deals");
  const hiddenFields = hiddenFieldsForRole(dealVisibility, ctx.role);

  const sanitized = changes.map((c) => {
    if (c.type === "amount_change" && hiddenFields.has("amount")) {
      return { ...c, description: "Amount changed" };
    }
    if (c.type === "close_date_change" && hiddenFields.has("closedate")) {
      return { ...c, description: "Close date changed" };
    }
    return c;
  });

  return NextResponse.json({
    changes: redactRecords(sanitized, hiddenFields, {
      ...DEAL_FIELD_ALIASES,
      value: "amount",
    }),
  });
}
