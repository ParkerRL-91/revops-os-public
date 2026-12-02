import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { hubspotFilterOptions } from "@/lib/gtm/lists/service";
import { listErrorResponse } from "@/lib/gtm/lists/http";
import { withModule } from "@/lib/modules/guards";

// GET /api/gtm/lists/options — the owners, industries and countries present in this org's mirror.
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  try {
    return NextResponse.json(await hubspotFilterOptions(ctx.orgId));
  } catch (e) {
    return listErrorResponse(e, "load filter options", ctx.orgId);
  }
}
