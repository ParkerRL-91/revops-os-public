import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { AUDIT_ACTIONS, logAuditEvent } from "@/lib/audit";
import { deleteList, listMembersPage } from "@/lib/gtm/lists/service";
import { canEditLists, listErrorResponse } from "@/lib/gtm/lists/http";
import { withModule } from "@/lib/modules/guards";

type Params = { params: Promise<{ listId: string }> };

// GET /api/gtm/lists/[listId]?offset=&q= — one page of members with HubSpot status (every role).
export async function GET(request: Request, { params }: Params) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  const { listId } = await params;
  const url = new URL(request.url);
  try {
    const page = await listMembersPage(ctx.orgId, listId, {
      offset: Number(url.searchParams.get("offset") ?? 0) || 0,
      q: url.searchParams.get("q") ?? undefined,
    });
    return NextResponse.json(page);
  } catch (e) {
    return listErrorResponse(e, "load the list", ctx.orgId);
  }
}

// DELETE /api/gtm/lists/[listId] — delete a list and its members (admin and manager, audited).
export async function DELETE(request: Request, { params }: Params) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  if (!canEditLists(ctx.role)) return NextResponse.json({ error: "Only an admin or manager can delete a list" }, { status: 403 });
  const { listId } = await params;
  try {
    const { name } = await deleteList(ctx.orgId, listId);
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.GTM_LIST_DELETE,
      entityType: "gtm_list",
      entityId: listId,
      changes: { list: { before: { name }, after: null } },
      request,
    });
    return NextResponse.json({ deleted: true });
  } catch (e) {
    return listErrorResponse(e, "delete the list", ctx.orgId);
  }
}
