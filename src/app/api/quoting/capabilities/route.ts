import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { getQuotingCapabilities } from "@/lib/quoting/capabilities";
import { errorResponse } from "@/lib/quoting/route-support";

// GET /api/quoting/capabilities : which Quoting sub-capabilities are live for this org.

export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "viewer", "use Quoting");
  if (denied) return denied;
  try {
    return NextResponse.json(await getQuotingCapabilities(ctx.orgId));
  } catch (err) {
    return errorResponse(err, "load the quoting capabilities");
  }
}
