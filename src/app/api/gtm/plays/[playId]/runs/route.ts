import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { AUDIT_ACTIONS, logAuditEvent } from "@/lib/audit";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { gtmPlays } from "@/lib/db/gtm-schema";
import { creditBalance } from "@/lib/gtm/credits";
import { parsePlayConfig } from "@/lib/gtm/plays/config";
import { ActiveRunError, resolveRunSize, RunStartError, SearchCostNotConfirmedError, searchCreditCeiling, startPlayRun } from "@/lib/gtm/runs/driver";
import { withModule } from "@/lib/modules/guards";

type Params = { params: Promise<{ playId: string }> };

function parseMaxAccounts(raw: unknown): number | undefined | null {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 ? n : null;
}

// GET /api/gtm/plays/[playId]/runs?maxAccounts=N — what starting a run of N accounts would cost in
// search credits, and what is left this month. Spends nothing.
export async function GET(request: Request, { params }: Params) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  const { playId } = await params;
  const requested = parseMaxAccounts(new URL(request.url).searchParams.get("maxAccounts"));
  if (requested === null) return NextResponse.json({ error: "maxAccounts must be a whole number of at least 1" }, { status: 400 });
  const [play] = await db.select({ config: gtmPlays.config, provider: gtmPlays.provider }).from(gtmPlays).where(and(eq(gtmPlays.id, playId), eq(gtmPlays.orgId, ctx.orgId))).limit(1);
  if (!play) return NextResponse.json({ error: "No such play" }, { status: 404 });
  const maxAccounts = resolveRunSize(requested, parsePlayConfig(play.config).output.maxAccounts);
  const balance = await creditBalance({ orgId: ctx.orgId, provider: play.provider });
  return NextResponse.json({ maxAccounts, searchCreditCeiling: searchCreditCeiling(maxAccounts), cap: balance.cap, remaining: balance.remaining });
}

// POST /api/gtm/plays/[playId]/runs { maxAccounts?, confirmedSearchCredits } — start a run and
// discover accounts. Bills at most the confirmed search credits; admin and manager
// only, audited.
export async function POST(request: Request, { params }: Params) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  if (ctx.role === "viewer") return NextResponse.json({ error: "Only an admin or manager can run a play" }, { status: 403 });
  const { playId } = await params;
  const body = (await request.json().catch(() => ({}))) as { maxAccounts?: unknown; confirmedSearchCredits?: unknown };
  const maxAccounts = parseMaxAccounts(body.maxAccounts);
  if (maxAccounts === null) {
    return NextResponse.json({ error: "maxAccounts must be a whole number of at least 1" }, { status: 400 });
  }
  const confirmed = body.confirmedSearchCredits === undefined ? undefined : Number(body.confirmedSearchCredits);
  try {
    const result = await startPlayRun(ctx.orgId, playId, { maxAccounts, confirmedSearchCredits: Number.isFinite(confirmed) ? confirmed : undefined });
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.GTM_RUN_START,
      entityType: "gtm_run",
      entityId: result.runId,
      changes: { run: { before: null, after: { playId, discovered: result.discovered, included: result.included, suppressed: result.suppressed } } },
      request,
    });
    return NextResponse.json(result, { status: 201 });
  } catch (e) {
    if (e instanceof SearchCostNotConfirmedError) {
      return NextResponse.json({ error: e.message, maxAccounts: e.maxAccounts, searchCreditCeiling: e.searchCreditCeiling }, { status: 409 });
    }
    if (e instanceof ActiveRunError) return NextResponse.json({ error: e.message, activeRunId: e.activeRunId }, { status: 409 });
    if (e instanceof RunStartError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error(`[gtm] run start failed for org=${ctx.orgId}:`, e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Failed to start the run" }, { status: 500 });
  }
}
