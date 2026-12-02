import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { AUDIT_ACTIONS, logAuditEvent } from "@/lib/audit";
import { addSignalToList, dismissSignal } from "@/lib/gtm/signals/service";
import { reassignSignal } from "@/lib/gtm/signals/assign";
import { signalErrorResponse } from "@/lib/gtm/signals/http";
import { canEditLists } from "@/lib/gtm/lists/http";
import { withModule } from "@/lib/modules/guards";

type Params = { params: Promise<{ signalId: string }> };

// PATCH /api/gtm/signals/[signalId] — { action: "dismiss", reason } or { action: "add_to_list", listId } (admin and manager, audited).
export async function PATCH(request: Request, { params }: Params) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  if (!canEditLists(ctx.role)) return NextResponse.json({ error: "Only an admin or manager can act on a signal" }, { status: 403 });
  const { signalId } = await params;
  const body = (await request.json().catch(() => null)) as { action?: string; reason?: string; listId?: string; ownerId?: string } | null;
  try {
    if (body?.action === "dismiss") {
      await dismissSignal(ctx.orgId, signalId, ctx.userId, String(body.reason ?? ""));
      await logAuditEvent({ orgId: ctx.orgId, userId: ctx.userId, action: AUDIT_ACTIONS.GTM_SIGNAL_DISMISS, entityType: "gtm_signal", entityId: signalId, changes: { status: { before: "new", after: "dismissed" }, reason: { before: null, after: body.reason } }, request });
      return NextResponse.json({ ok: true });
    }
    if (body?.action === "add_to_list" && body.listId) {
      const r = await addSignalToList(ctx.orgId, signalId, ctx.userId, body.listId);
      await logAuditEvent({ orgId: ctx.orgId, userId: ctx.userId, action: AUDIT_ACTIONS.GTM_SIGNAL_LIST_ADD, entityType: "gtm_signal", entityId: signalId, changes: { list: { before: null, after: body.listId } }, request });
      return NextResponse.json(r);
    }
    if (body?.action === "reassign" && body.ownerId) {
      const r = await reassignSignal(ctx.orgId, signalId, String(body.ownerId));
      await logAuditEvent({ orgId: ctx.orgId, userId: ctx.userId, action: AUDIT_ACTIONS.GTM_SIGNAL_REASSIGN, entityType: "gtm_signal", entityId: signalId, changes: { assignedOwnerId: { before: r.from, after: r.to } }, request });
      return NextResponse.json(r);
    }
    return NextResponse.json({ error: "Say what to do: dismiss with a reason, add to a list, or reassign to an owner" }, { status: 400 });
  } catch (e) {
    return signalErrorResponse(e, "update the signal", ctx.orgId);
  }
}
