import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { getExportPdf } from "@/lib/quoting/pdf/export";
import { loadAccessContext, locateQuote } from "@/lib/quoting/service";
import { errorResponse, findVersionQuoteId, isUuid, loadQuotingCaller, notFound } from "@/lib/quoting/route-support";

// GET /api/quoting/export/[versionId]/pdf : the stored PDF of one exported version.

export async function GET(_request: Request, { params }: { params: Promise<{ versionId: string }> }) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "viewer", "use Quoting");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  const { versionId } = await params;
  if (!isUuid(versionId)) return notFound("Exported PDF");
  try {
    const quoteId = await findVersionQuoteId(ctx.orgId, versionId);
    const access = await loadAccessContext(ctx.orgId, caller);
    if (!quoteId || (await locateQuote(ctx.orgId, quoteId, access, "view")).status !== "ok") return notFound("Exported PDF");
    const pdf = await getExportPdf(ctx.orgId, versionId);
    if (!pdf) return notFound("Exported PDF");
    if ("purged" in pdf) {
      return NextResponse.json(
        { error: "This version's stored copy was removed by retention. Download it from the deal in HubSpot.", code: "pdf_purged" },
        { status: 410 }
      );
    }
    return new NextResponse(new Uint8Array(pdf.bytes), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${pdf.fileName.replace(/[^a-zA-Z0-9 ._-]/g, "_")}"`,
        "Content-Length": String(pdf.bytes.length),
        ETag: `"${pdf.sha256}"`,
      },
    });
  } catch (err) {
    return errorResponse(err, "load the exported PDF");
  }
}
