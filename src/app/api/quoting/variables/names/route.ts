import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { listVariables } from "@/lib/quoting/content";
import { RESERVED_NAMES } from "@/lib/quoting/variables";
import { errorResponse } from "@/lib/quoting/route-support";

// GET /api/quoting/variables/names : the variable names a rep can insert in the builder. Names and
// descriptions only; values stay admin-only on /variables.

export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "viewer", "use Quoting");
  if (denied) return denied;
  try {
    const rows = await listVariables(ctx.orgId);
    return NextResponse.json({ computed: RESERVED_NAMES, variables: rows.filter((r) => r.active).map((r) => ({ name: r.name, description: r.description })) });
  } catch (err) {
    return errorResponse(err, "load the variable names");
  }
}
