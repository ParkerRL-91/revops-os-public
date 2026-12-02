import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { AUDIT_ACTIONS, logAuditEvent } from "@/lib/audit";
import { cancelPlayRun, RunStartError } from "@/lib/gtm/runs/driver";
import { withModule } from "@/lib/modules/guards";

// POST /api/gtm/runs/[runId]/cancel — stop a run that is waiting or enriching and release every
// credit reserved but not billed. Admin and manager only, audited.
export async function POST(request: Request, { params }: { params: Promise<{ runId: string }> }) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  if (ctx.role === "viewer") return NextResponse.json({ error: "Only an admin or manager can cancel a run" }, { status: 403 });
  const { runId } = await params;
  try {
    const result = await cancelPlayRun(ctx.orgId, runId);
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.GTM_RUN_CANCEL,
      entityType: "gtm_run",
      entityId: runId,
      changes: { run: { before: null, after: { status: "cancelled", settledNow: result.settledNow } } },
      request,
    });
    return NextResponse.json(result);
  } catch (e) {
    if (e instanceof RunStartError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error(`[gtm] cancel failed for run=${runId} org=${ctx.orgId}:`, e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Failed to cancel the run" }, { status: 500 });
  }
}
