import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { gtmReport } from "@/lib/gtm/reports/service";
import { ownerResponseReport } from "@/lib/gtm/reports/owners";
import { withModule } from "@/lib/modules/guards";

// GET /api/gtm/reports?weeks= — signals by week and type, with paid spend per actioned signal, and response by owner (every role).
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  const weeks = Math.min(Math.max(Number(new URL(request.url).searchParams.get("weeks") ?? 12) || 12, 1), 52);
  try {
    const [report, owners] = await Promise.all([gtmReport(ctx.orgId, weeks), ownerResponseReport(ctx.orgId, weeks)]);
    return NextResponse.json({ ...report, owners });
  } catch (e) {
    console.error(`[gtm] report failed for org=${ctx.orgId}:`, e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Failed to load the report" }, { status: 500 });
  }
}
