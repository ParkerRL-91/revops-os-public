import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { AUDIT_ACTIONS, logAuditEvent } from "@/lib/audit";
import { addFromHubSpot, addManual, addRunAccounts } from "@/lib/gtm/lists/service";
import { canEditLists, listErrorResponse } from "@/lib/gtm/lists/http";
import { withModule } from "@/lib/modules/guards";

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

// POST /api/gtm/lists/[listId]/members — add from HubSpot ({ source: "hubspot", filter }), by
// hand ({ source: "manual", name, domain, email }) or from a run ({ source: "run", runId }).
// Never spends credits.
export async function POST(request: Request, { params }: { params: Promise<{ listId: string }> }) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  if (!canEditLists(ctx.role)) return NextResponse.json({ error: "Only an admin or manager can change a list" }, { status: 403 });
  const { listId } = await params;
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Expected a JSON body" }, { status: 400 });
  }
  try {
    let result: { added: number; skipped: number; matched?: number };
    if (body.source === "hubspot") {
      const f = (typeof body.filter === "object" && body.filter ? body.filter : {}) as Record<string, unknown>;
      result = await addFromHubSpot(ctx.orgId, listId, ctx.userId, {
        ownerId: str(f.ownerId),
        industry: str(f.industry),
        country: str(f.country),
        dealStatus: str(f.dealStatus),
      });
    } else if (body.source === "manual") {
      result = await addManual(ctx.orgId, listId, ctx.userId, { name: str(body.name) ?? undefined, domain: str(body.domain) ?? undefined, email: str(body.email) ?? undefined });
    } else if (body.source === "run" && str(body.runId)) {
      result = await addRunAccounts(ctx.orgId, listId, ctx.userId, str(body.runId)!);
    } else {
      return NextResponse.json({ error: "Expected source hubspot, manual or run" }, { status: 400 });
    }
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.GTM_LIST_MEMBERS_ADD,
      entityType: "gtm_list",
      entityId: listId,
      changes: { members: { before: null, after: { source: body.source, added: result.added } } },
      request,
    });
    return NextResponse.json(result);
  } catch (e) {
    return listErrorResponse(e, "add to the list", ctx.orgId);
  }
}
