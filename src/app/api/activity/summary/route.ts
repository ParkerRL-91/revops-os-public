import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";

/**
 * GET /api/activity/summary — aggregated activity stats for the Activity page.
 *
 * Query params:
 *   from     - optional ISO date string (filters hs_timestamp >= from)
 *   to       - optional ISO date string (filters hs_timestamp <= to)
 *   owner    - optional hubspot_owner_id to filter by
 *
 * Returns:
 *   counts    - { calls, meetings, notes, tasks }
 *   byOwner   - [{ ownerId, calls, meetings, notes, tasks }]
 *   byWeek    - [{ week, calls, meetings, notes, tasks }]
 */
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const url = new URL(request.url);
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  const owner = url.searchParams.get("owner");

  // Build WHERE clauses
  const conditions = [
    `org_id = $1`,
    `object_type IN ('calls','meetings','notes','tasks')`,
  ];
  const params: (string | Date)[] = [ctx.orgId];
  let paramIdx = 2;

  if (from) {
    conditions.push(`(properties->>'hs_timestamp')::timestamptz >= $${paramIdx}`);
    params.push(from);
    paramIdx++;
  }
  if (to) {
    conditions.push(`(properties->>'hs_timestamp')::timestamptz <= $${paramIdx}`);
    params.push(to);
    paramIdx++;
  }
  if (owner) {
    conditions.push(`properties->>'hubspot_owner_id' = $${paramIdx}`);
    params.push(owner);
    paramIdx++;
  }

  const where = conditions.join(" AND ");

  try {
    // Run all three queries in parallel
    const [countRows, ownerRows, weekRows] = await Promise.allSettled([
      // 1. Total counts by type
      client.unsafe(
        `SELECT object_type, COUNT(*)::int AS cnt
         FROM crm_objects
         WHERE ${where}
         GROUP BY object_type`,
        params
      ),
      // 2. Counts by owner × type
      client.unsafe(
        `SELECT properties->>'hubspot_owner_id' AS owner_id,
                object_type,
                COUNT(*)::int AS cnt
         FROM crm_objects
         WHERE ${where}
         GROUP BY properties->>'hubspot_owner_id', object_type
         ORDER BY SUM(COUNT(*)) OVER (PARTITION BY properties->>'hubspot_owner_id') DESC`,
        params
      ),
      // 3. Weekly time series
      client.unsafe(
        `SELECT date_trunc('week', (properties->>'hs_timestamp')::timestamptz)::date AS week,
                object_type,
                COUNT(*)::int AS cnt
         FROM crm_objects
         WHERE ${where}
           AND properties->>'hs_timestamp' IS NOT NULL
         GROUP BY week, object_type
         ORDER BY week ASC`,
        params
      ),
    ]);

    // Process counts
    const counts = { calls: 0, meetings: 0, notes: 0, tasks: 0 };
    if (countRows.status === "fulfilled") {
      for (const r of countRows.value) {
        const t = r.object_type as keyof typeof counts;
        if (t in counts) counts[t] = r.cnt;
      }
    }

    // Process by-owner pivot
    const ownerMap = new Map<string, { ownerId: string; calls: number; meetings: number; notes: number; tasks: number }>();
    if (ownerRows.status === "fulfilled") {
      for (const r of ownerRows.value) {
        const oid = String(r.owner_id || "unassigned");
        if (!ownerMap.has(oid)) {
          ownerMap.set(oid, { ownerId: oid, calls: 0, meetings: 0, notes: 0, tasks: 0 });
        }
        const entry = ownerMap.get(oid)!;
        const t = r.object_type as keyof typeof counts;
        if (t in counts) entry[t] = r.cnt;
      }
    }

    // Process weekly pivot
    const weekMap = new Map<string, { week: string; calls: number; meetings: number; notes: number; tasks: number }>();
    if (weekRows.status === "fulfilled") {
      for (const r of weekRows.value) {
        const w = String(r.week);
        if (!weekMap.has(w)) {
          weekMap.set(w, { week: w, calls: 0, meetings: 0, notes: 0, tasks: 0 });
        }
        const entry = weekMap.get(w)!;
        const t = r.object_type as keyof typeof counts;
        if (t in counts) entry[t] = r.cnt;
      }
    }

    return NextResponse.json({
      counts,
      byOwner: Array.from(ownerMap.values()),
      byWeek: Array.from(weekMap.values()),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[activity/summary] Failed:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
