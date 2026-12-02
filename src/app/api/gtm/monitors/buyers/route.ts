import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { AUDIT_ACTIONS, logAuditEvent } from "@/lib/audit";
import { createBuyerMonitor, DEFAULT_SENIORITY_KEYWORDS, previewBuyers, type BuyerFilter } from "@/lib/gtm/monitors/buyers";
import { MonitorError } from "@/lib/gtm/monitors/engine";
import { ListError } from "@/lib/gtm/lists/service";
import { withModule } from "@/lib/modules/guards";

function filterFrom(get: (k: string) => unknown): BuyerFilter {
  const years = Number(get("wonWithinYears"));
  const raw = get("titleKeywords");
  const keywords = Array.isArray(raw) ? raw.map(String) : typeof raw === "string" ? raw.split(",") : DEFAULT_SENIORITY_KEYWORDS;
  return { wonWithinYears: Number.isFinite(years) && years > 0 ? years : null, titleKeywords: keywords.map((k) => k.trim()).filter(Boolean) };
}

// GET /api/gtm/monitors/buyers?wonWithinYears=&titleKeywords=&cadence= — who "Monitor our
// buyers" would cover and what it would cost, before anything is created.
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  const url = new URL(request.url);
  try {
    const preview = await previewBuyers(ctx.orgId, filterFrom((k) => url.searchParams.get(k) ?? undefined), url.searchParams.get("cadence") ?? "monthly");
    return NextResponse.json({ ...preview, defaultKeywords: DEFAULT_SENIORITY_KEYWORDS });
  } catch (e) {
    console.error(`[gtm] Failed to preview buyers for org=${ctx.orgId}:`, e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Failed to preview the buyer list" }, { status: 500 });
  }
}

// POST /api/gtm/monitors/buyers — create the buyer list and its paid job-change monitor.
// Admin only (it sets a credit budget), audited.
export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  if (ctx.role !== "admin") return NextResponse.json({ error: "Only an admin can create a monitor that spends credits" }, { status: 403 });
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Expected a JSON body" }, { status: 400 });
  }
  const budget = Number(body.monthlyBudget);
  if (body.monthlyBudget === undefined || body.monthlyBudget === "" || !Number.isFinite(budget) || budget < 0) {
    return NextResponse.json({ error: "Set a monthly credit budget for the buyer monitor" }, { status: 400 });
  }
  try {
    const filter = filterFrom((k) => body[k]);
    const result = await createBuyerMonitor({ orgId: ctx.orgId, userId: ctx.userId, filter, cadence: typeof body.cadence === "string" ? body.cadence : "monthly", monthlyBudget: budget });
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.GTM_MONITOR_CREATE,
      entityType: "gtm_monitor",
      entityId: result.monitorId,
      changes: { monitor: { before: null, after: { preset: "buyers", ...filter, members: result.members, monthlyBudget: budget } } },
      request,
    });
    return NextResponse.json(result, { status: 201 });
  } catch (e) {
    if (e instanceof MonitorError || e instanceof ListError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error(`[gtm] Failed to create the buyer monitor for org=${ctx.orgId}:`, e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Failed to create the buyer monitor" }, { status: 500 });
  }
}
