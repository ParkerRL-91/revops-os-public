import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { prepareQuoteContent } from "@/lib/quoting/assembly";
import { getBrandingDataUri } from "@/lib/quoting/branding";
import { getSettings } from "@/lib/quoting/content";
import { buildQuoteDocumentHtml } from "@/lib/quoting/pdf/document";
import { hubspotExportClient } from "@/lib/quoting/pdf/export";
import { assertPdfBytes, getPdfRenderer } from "@/lib/quoting/pdf/renderer";
import { defaultStyle } from "@/lib/quoting/style";
import { loadAccessContext, locateQuote } from "@/lib/quoting/service";
import { errorResponse, hubspotFor, isUuid, loadQuotingCaller, notFound, readJsonObject } from "@/lib/quoting/route-support";

// audit-exempt: renders a PDF for the caller and writes nothing (no build, version, file or audit row)
// POST /api/quoting/export/preview { quoteId } : the saved quote rendered as it would export now.

export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "viewer", "use Quoting");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  const body = await readJsonObject(request);
  if (body instanceof NextResponse) return body;
  const quoteId = typeof body.quoteId === "string" ? body.quoteId.trim() : "";
  if (!quoteId) return NextResponse.json({ error: "quoteId is required" }, { status: 400 });
  if (!isUuid(quoteId)) return notFound("Quote");

  try {
    const access = await loadAccessContext(ctx.orgId, caller);
    const found = await locateQuote(ctx.orgId, quoteId, access, "view");
    if (found.status !== "ok") return notFound("Quote");
    const settings = await getSettings(ctx.orgId);
    const prepared = await prepareQuoteContent({
      orgId: ctx.orgId,
      reader: hubspotExportClient(await hubspotFor(ctx.orgId)),
      quote: found.row,
      access,
      lockStyle: settings.styleLocked && caller.role !== "admin",
    });
    if (!prepared.ok) {
      return NextResponse.json({ error: prepared.error.error, ...(prepared.error.fieldErrors ? { fieldErrors: prepared.error.fieldErrors } : {}) }, { status: prepared.error.status });
    }
    const { content, assembled } = prepared.value;
    const { deal, company, lineItems } = assembled.dealContext;
    const html = buildQuoteDocumentHtml({
      title: content.title,
      columnConfig: content.columnConfig,
      headerConfig: content.headerConfig,
      lineItems,
      header: {
        deal,
        company,
        currency: deal.deal_currency_code || "USD",
        validUntil: content.validUntil,
        quoteDate: content.quoteDate,
        repName: content.repName,
      },
      sections: content.sections,
      style: content.style ?? defaultStyle(),
      logoDataUri: await getBrandingDataUri(ctx.orgId),
    });
    const bytes = assertPdfBytes(
      await getPdfRenderer().render(html, { footerTitle: content.title })
    );
    return new NextResponse(new Uint8Array(bytes), {
      headers: { "content-type": "application/pdf", "content-disposition": 'inline; filename="quote-preview.pdf"', "cache-control": "no-store" },
    });
  } catch (err) {
    return errorResponse(err, "render the quote preview");
  }
}
