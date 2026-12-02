import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { AUDIT_ACTIONS, logAuditEvent } from "@/lib/audit";
import { apolloProviderFor } from "@/lib/gtm/monitors/engine";
import { revealEstimate, revealSignal } from "@/lib/gtm/signals/service";
import { signalErrorResponse } from "@/lib/gtm/signals/http";
import { canEditLists } from "@/lib/gtm/lists/http";
import { withModule } from "@/lib/modules/guards";

type Params = { params: Promise<{ signalId: string }> };

// GET — what a reveal would cost, before anything is spent.
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  return NextResponse.json({ estimate: revealEstimate() });
}

// POST { confirm: true } — paid: reveal a new person's work email (admin and manager, audited).
export async function POST(request: Request, { params }: Params) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  if (!canEditLists(ctx.role)) return NextResponse.json({ error: "Only an admin or manager can spend credits on a reveal" }, { status: 403 });
  const body = (await request.json().catch(() => null)) as { confirm?: boolean } | null;
  if (body?.confirm !== true) return NextResponse.json({ error: "Confirm the cost before revealing", estimate: revealEstimate() }, { status: 400 });
  const { signalId } = await params;
  try {
    const r = await revealSignal(ctx.orgId, signalId, ctx.userId, await apolloProviderFor(ctx.orgId));
    await logAuditEvent({ orgId: ctx.orgId, userId: ctx.userId, action: AUDIT_ACTIONS.GTM_SIGNAL_REVEAL, entityType: "gtm_signal", entityId: signalId, changes: { credits: { before: null, after: r.credits } }, request });
    return NextResponse.json(r);
  } catch (e) {
    return signalErrorResponse(e, "reveal the email", ctx.orgId);
  }
}
