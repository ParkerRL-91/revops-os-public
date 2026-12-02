import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { logAuditEvent } from "@/lib/audit";
import { canEditQuote } from "@/lib/quoting/access";
import { draftWarnings } from "@/lib/quoting/assembly";
import { MAX_PAYLOAD_BYTES, normalizePayload } from "@/lib/quoting/draft-payload";
import { deleteQuote, ExportedQuoteError, LastQuoteError, loadAccessContext, locateQuote, saveQuote } from "@/lib/quoting/service";
import { errorResponse, isUuid, loadQuotingCaller, notFound, readJsonObject } from "@/lib/quoting/route-support";

type Ctx = { params: Promise<{ quoteId: string }> };

const FORBIDDEN = () =>
  NextResponse.json({ error: "This quote belongs to another user and can't be edited under the current access mode." }, { status: 403 });

export async function GET(_request: Request, { params }: Ctx) {
  const tenant = await withTenant();
  if (tenant instanceof NextResponse) return tenant;
  const off = await withModule(tenant, "quoting");
  if (off) return off;
  const denied = requireRole(tenant, "viewer", "use Quoting");
  if (denied) return denied;
  const caller = await loadQuotingCaller(tenant);
  if (caller instanceof NextResponse) return caller;

  const { quoteId } = await params;
  if (!isUuid(quoteId)) return notFound("Quote");
  try {
    const access = await loadAccessContext(tenant.orgId, caller);
    const found = await locateQuote(tenant.orgId, quoteId, access, "view");
    if (found.status !== "ok") return notFound("Quote");
    const row = found.row;
    return NextResponse.json({
      quote: {
        id: row.id,
        dealId: row.dealId,
        name: row.name,
        isPrimary: row.isPrimary,
        payload: row.payload,
        contextLoadedAt: row.contextLoadedAt?.toISOString() ?? null,
        updatedAt: row.updatedAt.toISOString(),
        createdByUserId: row.createdByUserId,
        ownerName: row.ownerName,
        canEdit: canEditQuote(access, row),
      },
    });
  } catch (err) {
    return errorResponse(err, "load the quote");
  }
}

export async function PUT(request: Request, { params }: Ctx) {
  const tenant = await withTenant();
  if (tenant instanceof NextResponse) return tenant;
  const off = await withModule(tenant, "quoting");
  if (off) return off;
  const denied = requireRole(tenant, "viewer", "use Quoting");
  if (denied) return denied;
  const caller = await loadQuotingCaller(tenant);
  if (caller instanceof NextResponse) return caller;

  const { quoteId } = await params;
  if (!isUuid(quoteId)) return notFound("Quote");
  const body = await readJsonObject(request);
  if (body instanceof NextResponse) return body;

  const payload = normalizePayload(body.payload);
  const serialized = JSON.stringify(payload);
  if (Buffer.byteLength(serialized, "utf8") > MAX_PAYLOAD_BYTES) {
    return NextResponse.json({ error: "This quote is too large to save. Remove some content and try again." }, { status: 413 });
  }
  const parsed = typeof body.contextLoadedAt === "string" ? new Date(body.contextLoadedAt) : new Date();
  try {
    const access = await loadAccessContext(tenant.orgId, caller);
    const saved = await saveQuote({
      orgId: tenant.orgId,
      quoteId,
      access,
      name: typeof body.name === "string" ? body.name : undefined,
      payload: JSON.parse(serialized),
      contextLoadedAt: Number.isNaN(parsed.getTime()) ? new Date() : parsed,
    });
    if (saved.status === "not_found") return notFound("Quote");
    if (saved.status === "forbidden") return FORBIDDEN();
    await logAuditEvent({
      orgId: tenant.orgId,
      userId: caller.userId,
      action: "quoting_quote.update",
      entityType: "quoting_quote",
      entityId: quoteId,
      changes: { contentHash: { after: saved.quote?.contentHash ?? null } },
      request,
    });
    // Saving a draft is never refused for content (drafts are saved as-is); what preview and submit would refuse is returned as warnings.
    return NextResponse.json({ quote: saved.quote, warnings: await draftWarnings(tenant.orgId, payload) });
  } catch (err) {
    return errorResponse(err, "save the quote");
  }
}

export async function DELETE(_request: Request, { params }: Ctx) {
  const tenant = await withTenant();
  if (tenant instanceof NextResponse) return tenant;
  const off = await withModule(tenant, "quoting");
  if (off) return off;
  const denied = requireRole(tenant, "viewer", "use Quoting");
  if (denied) return denied;
  const caller = await loadQuotingCaller(tenant);
  if (caller instanceof NextResponse) return caller;

  const { quoteId } = await params;
  if (!isUuid(quoteId)) return notFound("Quote");
  try {
    const access = await loadAccessContext(tenant.orgId, caller);
    // deleteQuote records quoting_quote.delete, including what the cascade removed.
    const result = await deleteQuote(tenant.orgId, quoteId, access);
    if (result.status === "not_found") return notFound("Quote");
    if (result.status === "forbidden") return FORBIDDEN();
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof LastQuoteError || err instanceof ExportedQuoteError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    return errorResponse(err, "delete the quote");
  }
}
