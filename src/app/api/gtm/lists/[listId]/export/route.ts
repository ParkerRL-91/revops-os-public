import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { exportListCsv } from "@/lib/gtm/lists/service";
import { listErrorResponse } from "@/lib/gtm/lists/http";
import { withModule } from "@/lib/modules/guards";

// GET /api/gtm/lists/[listId]/export — the whole list as CSV.
export async function GET(_request: Request, { params }: { params: Promise<{ listId: string }> }) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  const { listId } = await params;
  try {
    const { filename, csv } = await exportListCsv(ctx.orgId, listId);
    return new NextResponse(csv, {
      headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${filename}"` },
    });
  } catch (e) {
    return listErrorResponse(e, "export the list", ctx.orgId);
  }
}
