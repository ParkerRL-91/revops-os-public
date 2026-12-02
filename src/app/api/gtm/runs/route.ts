import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import { withModule } from "@/lib/modules/guards";

// GET /api/gtm/runs?playId= — every run in the org (or one play's), newest first, with what it
// found, removed and accepted, and its credits. "Settled" is the sum of the run's
// settle entries in the ledger, search pages and enrichment together, so it matches the ledger by
// construction; "Reserved" is what is held for enrichment and not yet settled.
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  const playId = new URL(request.url).searchParams.get("playId");
  if (playId !== null && !/^[0-9a-f-]{36}$/i.test(playId)) return NextResponse.json({ error: "playId must be a play id" }, { status: 400 });
  try {
    const rows = await client.unsafe(
      `SELECT r.id, r.play_id AS "playId", p.name AS "playName", r.run_number AS "runNumber", r.status,
              (r.started_at AT TIME ZONE 'UTC') AS "startedAt", (r.completed_at AT TIME ZONE 'UTC') AS "completedAt", r.error_message AS "errorMessage",
              coalesce((r.counts->>'discovered')::int, 0) AS found,
              coalesce((r.counts->>'suppressed')::int, 0) AS suppressed,
              (SELECT count(*)::int FROM gtm_run_accounts a WHERE a.run_id = r.id AND a.org_id = r.org_id AND a.human_decision = 'accepted') AS accepted,
              CASE WHEN r.status = 'enriching' THEN coalesce(r.confirmed_credits, 0)::float ELSE 0 END AS reserved,
              (SELECT coalesce(sum(l.actual), 0)::float FROM gtm_credit_ledger l
                 WHERE l.org_id = r.org_id AND l.entry_type = 'settle' AND l.scope_type = 'run' AND l.scope_id = r.id::text) AS settled
         FROM gtm_play_runs r
         JOIN gtm_plays p ON p.id = r.play_id AND p.org_id = r.org_id
        WHERE r.org_id = $1 AND ($2::uuid IS NULL OR r.play_id = $2::uuid)
        ORDER BY r.started_at DESC
        LIMIT 200`,
      [ctx.orgId, playId]
    );
    return NextResponse.json({ runs: rows });
  } catch (e) {
    console.error(`[gtm] Failed to list runs for org=${ctx.orgId}:`, e);
    return NextResponse.json({ error: "Failed to load runs" }, { status: 500 });
  }
}
