import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { decidePriceOverride } from "@/lib/quoting/overrides";
import { errorResponse, isUuid, loadQuotingCaller, notFound, readJsonObject } from "@/lib/quoting/route-support";

// POST /api/quoting/pricing/overrides/[id]/decide { decision } : approve or reject a pending override.
// audit-exempt: decidePriceOverride records quoting.price_override.approve|reject inside the lib call

const STATUS_BY_REASON = { not_found: 404, not_pending: 409, not_an_approver: 403, self_approval_not_allowed: 403 } as const;
const MESSAGE_BY_REASON = {
  not_found: "Price override not found",
  not_pending: "This override is not pending.",
  not_an_approver: "You are not an approver for this organization.",
  self_approval_not_allowed: "You cannot approve a price you set yourself.",
} as const;

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "manager", "decide a price override");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  const { id } = await params;
  if (!isUuid(id)) return notFound("Price override");
  const body = await readJsonObject(request);
  if (body instanceof NextResponse) return body;
  const decision = body.decision;
  if (decision !== "approve" && decision !== "reject") {
    return NextResponse.json({ error: "decision must be 'approve' or 'reject'." }, { status: 400 });
  }
  try {
    const result = await decidePriceOverride({ orgId: ctx.orgId, overrideId: id, actorUserId: caller.userId, actorRole: caller.role, decision });
    if (!result.ok) return NextResponse.json({ error: MESSAGE_BY_REASON[result.reason], code: result.reason }, { status: STATUS_BY_REASON[result.reason] });
    return NextResponse.json(result.override);
  } catch (err) {
    return errorResponse(err, "decide the price override");
  }
}
