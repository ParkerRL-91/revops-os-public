import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { logAuditEvent } from "@/lib/audit";
import { releaseClaim, STUCK_THRESHOLD_MINUTES } from "@/lib/quoting/claims";
import { errorResponse, findBuildById, isUuid, loadQuotingCaller, notFound } from "@/lib/quoting/route-support";

// POST /api/quoting/claims/[id]/release : marks a stuck PENDING claim FAILED so its build key can
// be retried (admins). HubSpot is never touched; a recorded HubSpot quote id is returned so the
// admin can verify and remove that draft by hand.

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: Ctx) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "release quote build claims");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  const { id } = await params;
  if (!isUuid(id)) return notFound("Build claim");
  try {
    const existing = await findBuildById(ctx.orgId, id);
    if (!existing) return notFound("Build claim");
    const { status } = await releaseClaim(ctx.orgId, id);
    if (status === "not_found") return notFound("Build claim");
    if (status === "not_stuck") {
      return NextResponse.json(
        { error: `Only a PENDING claim older than ${STUCK_THRESHOLD_MINUTES} minutes can be released. This one is ${existing.status}.` },
        { status: 409 }
      );
    }
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: caller.userId,
      action: "quoting.claim.release",
      entityType: "quoting_quote_build",
      entityId: id,
      changes: { status: { before: "PENDING", after: "FAILED" }, buildKey: { after: existing.buildKey }, dealId: { after: existing.dealId } },
      request,
    });
    return NextResponse.json({
      released: true,
      id,
      buildId: existing.buildKey,
      dealId: existing.dealId,
      status: "FAILED",
      quoteId: existing.quoteId,
      warning:
        existing.quoteId != null
          ? `A HubSpot quote (${existing.quoteId}) was recorded for this build before it stalled. Verify and delete that draft in HubSpot before the build is retried; it was not deleted automatically.`
          : null,
    });
  } catch (err) {
    return errorResponse(err, "release the build claim");
  }
}
