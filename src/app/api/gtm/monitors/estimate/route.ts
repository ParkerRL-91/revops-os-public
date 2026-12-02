import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { getList, ListError } from "@/lib/gtm/lists/service";
import { monitorEstimate } from "@/lib/gtm/monitors/engine";
import { withModule } from "@/lib/modules/guards";

// GET /api/gtm/monitors/estimate?listId=&kind=&cadence= — what a monitor would cost per check and
// per month, shown before it can be created.
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  const url = new URL(request.url);
  const listId = url.searchParams.get("listId") ?? "";
  try {
    await getList(ctx.orgId, listId);
    return NextResponse.json(await monitorEstimate(ctx.orgId, listId, url.searchParams.get("kind") ?? "", url.searchParams.get("cadence") ?? "monthly"));
  } catch (e) {
    if (e instanceof ListError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error(`[gtm] Failed to estimate a monitor for org=${ctx.orgId}:`, e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Failed to estimate the monitor" }, { status: 500 });
  }
}
