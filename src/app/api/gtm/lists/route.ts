import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { AUDIT_ACTIONS, logAuditEvent } from "@/lib/audit";
import { createList, listLists } from "@/lib/gtm/lists/service";
import { canEditLists, listErrorResponse } from "@/lib/gtm/lists/http";
import { withModule } from "@/lib/modules/guards";

// GET /api/gtm/lists — this org's lists with member counts (every role).
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  try {
    return NextResponse.json({ lists: await listLists(ctx.orgId) });
  } catch (e) {
    return listErrorResponse(e, "load lists", ctx.orgId);
  }
}

// POST /api/gtm/lists — create an account or people list (admin and manager).
export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  if (!canEditLists(ctx.role)) return NextResponse.json({ error: "Only an admin or manager can create a list" }, { status: 403 });
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Expected a JSON body" }, { status: 400 });
  }
  try {
    const { id } = await createList({
      orgId: ctx.orgId,
      userId: ctx.userId,
      kind: String(body.kind ?? ""),
      name: String(body.name ?? ""),
      description: typeof body.description === "string" ? body.description : null,
    });
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.GTM_LIST_CREATE,
      entityType: "gtm_list",
      entityId: id,
      changes: { list: { before: null, after: { kind: body.kind, name: body.name } } },
      request,
    });
    return NextResponse.json({ id }, { status: 201 });
  } catch (e) {
    return listErrorResponse(e, "create the list", ctx.orgId);
  }
}
