import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { AUDIT_ACTIONS, logAuditEvent } from "@/lib/audit";
import { MonitorError, updateMonitor } from "@/lib/gtm/monitors/engine";
import { withModule } from "@/lib/modules/guards";

// PATCH /api/gtm/monitors/[monitorId] — enable/disable, cadence, titles (admin or manager) and
// monthly budget (admin only). Audited with before and after.
export async function PATCH(request: Request, { params }: { params: Promise<{ monitorId: string }> }) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  const { monitorId } = await params;
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Expected a JSON body" }, { status: 400 });
  }
  const changesBudget = body.monthlyBudget !== undefined && body.monthlyBudget !== null;
  if (ctx.role === "viewer" || (changesBudget && ctx.role !== "admin")) {
    return NextResponse.json({ error: changesBudget ? "Only an admin can change a credit budget" : "Only an admin or manager can change a monitor" }, { status: 403 });
  }
  const budget = changesBudget ? Number(body.monthlyBudget) : undefined;
  if (changesBudget && (!Number.isFinite(budget) || budget! < 0)) return NextResponse.json({ error: "A budget must be zero or more credits" }, { status: 400 });
  try {
    const { before, after } = await updateMonitor({
      orgId: ctx.orgId,
      monitorId,
      enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
      cadence: typeof body.cadence === "string" ? body.cadence : undefined,
      titles: body.titles,
      monthlyBudget: budget,
    });
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.GTM_MONITOR_UPDATE,
      entityType: "gtm_monitor",
      entityId: monitorId,
      changes: { monitor: { before, after } },
      request,
    });
    return NextResponse.json({ updated: true });
  } catch (e) {
    if (e instanceof MonitorError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error(`[gtm] Failed to update monitor ${monitorId} for org=${ctx.orgId}:`, e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Failed to update the monitor" }, { status: 500 });
  }
}
