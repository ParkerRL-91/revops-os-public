import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { withTenant } from "@/lib/auth/with-tenant";
import { db } from "@/lib/db";
import { AUDIT_ACTIONS, logAuditEvent } from "@/lib/audit";
import { gtmPlayRuns } from "@/lib/db/gtm-schema";
import { creditBalance } from "@/lib/gtm/credits";
import { estimateApollo } from "@/lib/gtm/providers/apollo/costs";
import { confirmRun, RunStateError, SpendRefusedError } from "@/lib/gtm/runner";
import { withModule } from "@/lib/modules/guards";

// ---------------------------------------------------------------------------
// POST /api/gtm/runs/[runId]/confirm — the spend gate, as an HTTP endpoint.
//
// This is the one request in the GTM workspace that authorizes money to be
// spent, so it is admin-and-manager only and it records who made it. A viewer
// can read every run and every suppression decision; they cannot buy anything.
//
// The route does not enrich. It accepts rows and reserves credits, leaving the
// run in `enriching` for the runner to work through — so a refusal by the cap
// happens here, in front of the person who asked, having spent nothing.
// ---------------------------------------------------------------------------

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export async function POST(request: Request, { params }: { params: Promise<{ runId: string }> }) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  if (ctx.role === "viewer") {
    return NextResponse.json({ error: "Only an admin or manager can authorize spend" }, { status: 403 });
  }
  const { runId } = await params;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Expected a JSON body" }, { status: 400 });
  }
  if (!isObject(body) || !Array.isArray(body.acceptedAccountIds)) {
    return NextResponse.json({ error: "Expected acceptedAccountIds to be an array" }, { status: 400 });
  }
  const acceptedAccountIds = body.acceptedAccountIds.filter((id): id is string => typeof id === "string");

  try {
    const [run] = await db
      .select({ id: gtmPlayRuns.id, status: gtmPlayRuns.status, playId: gtmPlayRuns.playId })
      .from(gtmPlayRuns)
      .where(and(eq(gtmPlayRuns.id, runId), eq(gtmPlayRuns.orgId, ctx.orgId)))
      .limit(1);
    if (!run) return NextResponse.json({ error: "No such run" }, { status: 404 });
    if (run.status !== "awaiting_enrichment") {
      // A run already past this point has either been authorized or has failed; re-confirming
      // would be a second authorization nobody asked for.
      return NextResponse.json(
        { error: `This run is ${run.status} and is not waiting to be confirmed.` },
        { status: 409 }
      );
    }

    // No credential is loaded here, and none is needed: confirmRun only calls estimate(), which
    // is pure and local by contract. The credential belongs to the runner, which does the
    // enriching after this returns.
    const result = await confirmRun({ provider: { estimate: estimateApollo } }, runId, {
      userId: ctx.userId,
      acceptedAccountIds,
      provider: "apollo",
    });
    // The spend authorization is the most consequential write in the GTM hub: record who
    // approved how many accounts and credits.
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.GTM_RUN_CONFIRM,
      entityType: "gtm_run",
      entityId: runId,
      changes: { confirmation: { before: null, after: { acceptedAccounts: acceptedAccountIds.length, ...result } } },
      request,
    });
    const balance = await creditBalance({ orgId: ctx.orgId, provider: "apollo" });
    return NextResponse.json({ runId, ...result, balance });
  } catch (e) {
    if (e instanceof SpendRefusedError) {
      // Refused by the cap, having spent nothing. 402 because this is about money, not input.
      return NextResponse.json(
        { error: e.message, needed: e.needed, remaining: e.remaining },
        { status: 402 }
      );
    }
    if (e instanceof RunStateError) {
      return NextResponse.json({ error: e.message }, { status: 409 });
    }
    if (e instanceof Error && /may be enriched/.test(e.message)) {
      // Every accepted row was suppressed or belongs to another run.
      return NextResponse.json({ error: e.message }, { status: 400 });
    }
    console.error(`[gtm] Failed to confirm run=${runId} for org=${ctx.orgId}:`, e);
    return NextResponse.json({ error: "Failed to confirm the run" }, { status: 500 });
  }
}
