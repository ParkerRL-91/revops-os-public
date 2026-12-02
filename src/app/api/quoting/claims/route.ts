import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { listClaims, type ClaimBuildStatus } from "@/lib/quoting/claims";
import { errorResponse } from "@/lib/quoting/route-support";

// GET /api/quoting/claims : this org's quote-build claims with age and a stuck flag (admins),
// filterable by ?status= and ?olderThanMinutes=. Release lives at claims/[id]/release.

const CLAIM_STATUSES: ClaimBuildStatus[] = ["PENDING", "CREATED", "FAILED"];

export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "manage quote build claims");
  if (denied) return denied;
  const params = new URL(request.url).searchParams;
  const statusParam = params.get("status");
  const status = statusParam && (CLAIM_STATUSES as string[]).includes(statusParam) ? (statusParam as ClaimBuildStatus) : null;
  const older = Number.parseInt(params.get("olderThanMinutes") ?? "", 10);
  try {
    return NextResponse.json(
      await listClaims(ctx.orgId, { status, olderThanMinutes: Number.isFinite(older) && older >= 0 ? older : null })
    );
  } catch (err) {
    return errorResponse(err, "load the build claims");
  }
}
