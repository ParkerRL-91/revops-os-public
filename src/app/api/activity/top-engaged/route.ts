import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import {
  COMPANY_FIELD_ALIASES,
  DEAL_FIELD_ALIASES,
  getScopedVisibilityMap,
  hiddenFieldsForRole,
  redactRecords,
} from "@/lib/auth/apply-field-visibility";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";

/**
 * GET /api/activity/top-engaged — top deals and accounts by activity count.
 *
 * Queries crm_associations to count activity associations per deal/company,
 * then joins back to crm_objects to get names and metadata.
 *
 * Query params:
 *   limit  - max results per section (default 10)
 *   owner  - optional hubspot_owner_id to filter deals/companies by owner
 *
 * Returns:
 *   topDeals:    [{ hubspotId, dealname, amount, ownerId, calls, meetings, notes, tasks, total }]
 *   topAccounts: [{ hubspotId, name, ownerId, calls, meetings, notes, tasks, total }]
 */
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const url = new URL(request.url);
  const limit = Math.min(parseInt(url.searchParams.get("limit") ?? "10", 10), 50);
  const owner = url.searchParams.get("owner");

  const orgId = ctx.orgId;

  // Owner filter applied to the deal/company object, not the activity
  const ownerCondition = owner ? `AND obj.properties->>'hubspot_owner_id' = $2` : "";
  const params = owner ? [orgId, owner] : [orgId];
  const limitParam = `$${params.length + 1}`;
  const allParams = [...params, limit];

  const [dealsResult, accountsResult] = await Promise.allSettled([
    // Top deals by activity count
    client.unsafe<{
      hubspot_id: string;
      dealname: string;
      amount: string | null;
      owner_id: string | null;
      calls: string;
      meetings: string;
      notes: string;
      tasks: string;
      total: string;
    }[]>(
      `SELECT
         obj.hubspot_id,
         obj.properties->>'dealname' AS dealname,
         (${dealAmountHomeCurrencySql("obj")})::text AS amount,
         obj.properties->>'hubspot_owner_id' AS owner_id,
         COALESCE(SUM(CASE WHEN a.to_object_type = 'calls' THEN 1 ELSE 0 END), 0) AS calls,
         COALESCE(SUM(CASE WHEN a.to_object_type = 'meetings' THEN 1 ELSE 0 END), 0) AS meetings,
         COALESCE(SUM(CASE WHEN a.to_object_type = 'notes' THEN 1 ELSE 0 END), 0) AS notes,
         COALESCE(SUM(CASE WHEN a.to_object_type = 'tasks' THEN 1 ELSE 0 END), 0) AS tasks,
         COUNT(a.id) AS total
       FROM crm_objects obj
       JOIN crm_associations a
         ON a.org_id = obj.org_id
         AND a.from_object_type = 'deals'
         AND a.from_object_id = obj.hubspot_id
         AND a.to_object_type IN ('calls','meetings','notes','tasks')
       WHERE obj.org_id = $1
         AND obj.object_type = 'deals'
         ${ownerCondition}
       GROUP BY obj.hubspot_id, obj.properties
       ORDER BY total DESC
       LIMIT ${limitParam}`,
      allParams,
    ),

    // Top accounts by activity count
    client.unsafe<{
      hubspot_id: string;
      name: string;
      owner_id: string | null;
      calls: string;
      meetings: string;
      notes: string;
      tasks: string;
      total: string;
    }[]>(
      `SELECT
         obj.hubspot_id,
         obj.properties->>'name' AS name,
         obj.properties->>'hubspot_owner_id' AS owner_id,
         COALESCE(SUM(CASE WHEN a.to_object_type = 'calls' THEN 1 ELSE 0 END), 0) AS calls,
         COALESCE(SUM(CASE WHEN a.to_object_type = 'meetings' THEN 1 ELSE 0 END), 0) AS meetings,
         COALESCE(SUM(CASE WHEN a.to_object_type = 'notes' THEN 1 ELSE 0 END), 0) AS notes,
         COALESCE(SUM(CASE WHEN a.to_object_type = 'tasks' THEN 1 ELSE 0 END), 0) AS tasks,
         COUNT(a.id) AS total
       FROM crm_objects obj
       JOIN crm_associations a
         ON a.org_id = obj.org_id
         AND a.from_object_type = 'companies'
         AND a.from_object_id = obj.hubspot_id
         AND a.to_object_type IN ('calls','meetings','notes','tasks')
       WHERE obj.org_id = $1
         AND obj.object_type = 'companies'
         ${ownerCondition}
       GROUP BY obj.hubspot_id, obj.properties
       ORDER BY total DESC
       LIMIT ${limitParam}`,
      allParams,
    ),
  ]);

  const topDeals =
    dealsResult.status === "fulfilled"
      ? dealsResult.value.map((r) => ({
          hubspotId: r.hubspot_id,
          dealname: r.dealname ?? "Unnamed Deal",
          amount: parseFloat(r.amount ?? "0") || 0,
          ownerId: r.owner_id ?? "",
          calls: parseInt(r.calls, 10),
          meetings: parseInt(r.meetings, 10),
          notes: parseInt(r.notes, 10),
          tasks: parseInt(r.tasks, 10),
          total: parseInt(r.total, 10),
        }))
      : [];

  const topAccounts =
    accountsResult.status === "fulfilled"
      ? accountsResult.value.map((r) => ({
          hubspotId: r.hubspot_id,
          name: r.name ?? "Unnamed Account",
          ownerId: r.owner_id ?? "",
          calls: parseInt(r.calls, 10),
          meetings: parseInt(r.meetings, 10),
          notes: parseInt(r.notes, 10),
          tasks: parseInt(r.tasks, 10),
          total: parseInt(r.total, 10),
        }))
      : [];

  // Field-level RBAC: deal rows follow deals.* rules, account rows follow
  // companies.* rules. Activity counts are aggregates and stay intact.
  const visibility = await getScopedVisibilityMap(ctx.orgId, ["deals", "companies"]);
  const hiddenDealFields = hiddenFieldsForRole(visibility.deals, ctx.role);
  const hiddenCompanyFields = hiddenFieldsForRole(visibility.companies, ctx.role);

  return NextResponse.json({
    topDeals: redactRecords(topDeals, hiddenDealFields, DEAL_FIELD_ALIASES),
    topAccounts: redactRecords(topAccounts, hiddenCompanyFields, COMPANY_FIELD_ALIASES),
  });
}
