import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { gtmReport, reportCsv } from "@/lib/gtm/reports/service";
import { withModule } from "@/lib/modules/guards";

// GET /api/gtm/reports/export?weeks= — the report as CSV (every role; it holds counts and credits, no people).
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  const weeks = Math.min(Math.max(Number(new URL(request.url).searchParams.get("weeks") ?? 12) || 12, 1), 52);
  try {
    const csv = reportCsv(await gtmReport(ctx.orgId, weeks));
    return new NextResponse(csv, {
      headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="gtm-monitoring-report.csv"` },
    });
  } catch (e) {
    console.error(`[gtm] report export failed for org=${ctx.orgId}:`, e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Failed to export the report" }, { status: 500 });
  }
}
