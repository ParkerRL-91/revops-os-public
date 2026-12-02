import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { listExportVersions } from "@/lib/quoting/pdf/export";
import { listQuotes, loadAccessContext, locateQuote } from "@/lib/quoting/service";
import { errorResponse, isUuid, loadQuotingCaller, notFound } from "@/lib/quoting/route-support";

// GET /api/quoting/export/versions?quoteId= | ?dealId= : exported PDF versions the caller may see.

export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "viewer", "use Quoting");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  const params = new URL(request.url).searchParams;
  const quoteId = params.get("quoteId")?.trim();
  const dealId = params.get("dealId")?.trim();
  if (!quoteId && !dealId) return NextResponse.json({ error: "quoteId or dealId is required" }, { status: 400 });

  try {
    const access = await loadAccessContext(ctx.orgId, caller);
    if (quoteId) {
      if (!isUuid(quoteId)) return notFound("Quote");
      if ((await locateQuote(ctx.orgId, quoteId, access, "view")).status !== "ok") return notFound("Quote");
      return NextResponse.json({ versions: await listExportVersions(ctx.orgId, { quoteId }) });
    }
    const visible = new Set((await listQuotes(ctx.orgId, dealId!, access)).map((q) => q.id));
    const versions = (await listExportVersions(ctx.orgId, { dealId })).filter((v) => v.quoteId !== null && visible.has(v.quoteId));
    return NextResponse.json({ versions });
  } catch (err) {
    return errorResponse(err, "load the quote versions");
  }
}
