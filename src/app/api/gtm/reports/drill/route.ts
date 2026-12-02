import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { reportCredits, reportSignals } from "@/lib/gtm/reports/service";
import { OWNER_METRICS, ownerResponseSignals, type OwnerMetric } from "@/lib/gtm/reports/owners";
import { withModule } from "@/lib/modules/guards";

// GET /api/gtm/reports/drill?week=YYYY-MM-DD&kind=signals|credits&type=&status= — the rows behind a report figure.
// GET /api/gtm/reports/drill?kind=owner&owner=<id|unassigned>&metric=received|actioned_in_time|overdue&weeks= — the rows behind an owner count.
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  const q = new URL(request.url).searchParams;
  try {
    if (q.get("kind") === "owner") {
      const owner = q.get("owner") ?? "";
      const metric = q.get("metric") ?? "";
      if (!owner || !(OWNER_METRICS as readonly string[]).includes(metric)) {
        return NextResponse.json({ error: "owner and metric (received, actioned_in_time or overdue) are required" }, { status: 400 });
      }
      const weeks = Math.min(Math.max(Number(q.get("weeks") ?? 12) || 12, 1), 52);
      return NextResponse.json({ signals: await ownerResponseSignals(ctx.orgId, owner, metric as OwnerMetric, weeks) });
    }
    const week = q.get("week") ?? "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(week)) return NextResponse.json({ error: "week must be YYYY-MM-DD" }, { status: 400 });
    if (q.get("kind") === "credits") return NextResponse.json({ credits: await reportCredits(ctx.orgId, week) });
    return NextResponse.json({ signals: await reportSignals(ctx.orgId, { weekStart: week, type: q.get("type"), status: q.get("status") }) });
  } catch (e) {
    console.error(`[gtm] report drill-down failed for org=${ctx.orgId}:`, e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Failed to load the rows" }, { status: 500 });
  }
}
