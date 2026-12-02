import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { AUDIT_ACTIONS, logAuditEvent } from "@/lib/audit";
import { createMonitor, listMonitors, MonitorError } from "@/lib/gtm/monitors/engine";
import { withModule } from "@/lib/modules/guards";

function failure(e: unknown, what: string, orgId: string) {
  if (e instanceof MonitorError) return NextResponse.json({ error: e.message }, { status: e.status });
  console.error(`[gtm] ${what} failed for org=${orgId}:`, e instanceof Error ? e.message : e);
  return NextResponse.json({ error: `Failed to ${what}` }, { status: 500 });
}

// GET /api/gtm/monitors?listId= — monitors with status, last check and budget (every role).
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  const listId = new URL(request.url).searchParams.get("listId") || undefined;
  try {
    return NextResponse.json({ monitors: await listMonitors(ctx.orgId, listId) });
  } catch (e) {
    return failure(e, "load monitors", ctx.orgId);
  }
}

// POST /api/gtm/monitors — create a monitor. Free monitors: admin or manager. Paid (job-change)
// monitors set a credit budget, which is admin-only.
export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Expected a JSON body" }, { status: 400 });
  }
  const paid = body.kind === "job_changes";
  if (paid ? ctx.role !== "admin" : ctx.role === "viewer") {
    return NextResponse.json({ error: paid ? "Only an admin can create a monitor that spends credits" : "Only an admin or manager can create a monitor" }, { status: 403 });
  }
  try {
    const { id } = await createMonitor({
      orgId: ctx.orgId,
      userId: ctx.userId,
      listId: String(body.listId ?? ""),
      name: typeof body.name === "string" ? body.name : "",
      kind: String(body.kind ?? ""),
      titles: body.titles,
      cadence: typeof body.cadence === "string" ? body.cadence : undefined,
      monthlyBudget: body.monthlyBudget === undefined || body.monthlyBudget === null || body.monthlyBudget === "" ? null : Number(body.monthlyBudget),
    });
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.GTM_MONITOR_CREATE,
      entityType: "gtm_monitor",
      entityId: id,
      changes: { monitor: { before: null, after: { listId: body.listId, kind: body.kind, cadence: body.cadence, monthlyBudget: body.monthlyBudget ?? null } } },
      request,
    });
    return NextResponse.json({ id }, { status: 201 });
  } catch (e) {
    return failure(e, "create the monitor", ctx.orgId);
  }
}
