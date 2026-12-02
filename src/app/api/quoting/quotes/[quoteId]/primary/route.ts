import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { logAuditEvent } from "@/lib/audit";
import { loadAccessContext, setPrimary } from "@/lib/quoting/service";
import { errorResponse, isUuid, loadQuotingCaller, notFound } from "@/lib/quoting/route-support";

// POST /api/quoting/quotes/[quoteId]/primary : make this the deal's one primary quote.

export async function POST(request: Request, { params }: { params: Promise<{ quoteId: string }> }) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "viewer", "use Quoting");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  const { quoteId } = await params;
  if (!isUuid(quoteId)) return notFound("Quote");
  try {
    const access = await loadAccessContext(ctx.orgId, caller);
    const result = await setPrimary(ctx.orgId, quoteId, access);
    if (result.status === "not_found") return notFound("Quote");
    if (result.status === "forbidden") {
      return NextResponse.json({ error: "This quote belongs to another user and can't be edited under the current access mode." }, { status: 403 });
    }
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: caller.userId,
      action: "quoting_quote.set_primary",
      entityType: "quoting_quote",
      entityId: quoteId,
      request,
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return errorResponse(err, "set the primary quote");
  }
}
