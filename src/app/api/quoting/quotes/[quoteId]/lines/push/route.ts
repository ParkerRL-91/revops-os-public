import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { logAuditEvent } from "@/lib/audit";
import { HubSpotAuthError } from "@/lib/hubspot/client";
import { LinePushFailedError, pushStagedLines } from "@/lib/quoting/line-push";
import { hubspotPushClient } from "@/lib/quoting/pricing-support";
import { loadAccessContext, locateQuote } from "@/lib/quoting/service";
import { errorResponse, hubspotFor, isUuid, loadQuotingCaller, notFound } from "@/lib/quoting/route-support";

// POST /api/quoting/quotes/[quoteId]/lines/push : write the quote's saved staged lines and their
// final prices to the HubSpot deal. The builder saves the draft first; the server reads
// the lines from the saved quote, never from this request.

export async function POST(request: Request, { params }: { params: Promise<{ quoteId: string }> }) {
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
  let dealId: string | null = null;
  try {
    const access = await loadAccessContext(tenant.orgId, caller);
    const found = await locateQuote(tenant.orgId, quoteId, access, "edit");
    if (found.status === "not_found") return notFound("Quote");
    if (found.status === "forbidden") {
      return NextResponse.json({ error: "This quote belongs to another user and can't be edited under the current access mode." }, { status: 403 });
    }
    dealId = found.row.dealId;
    const outcome = await pushStagedLines({
      orgId: tenant.orgId,
      caller,
      quote: { id: found.row.id, dealId: found.row.dealId, createdByUserId: found.row.createdByUserId, payload: found.row.payload },
      client: hubspotPushClient(await hubspotFor(tenant.orgId)),
    });

    switch (outcome.status) {
      case "nothing_staged":
        return NextResponse.json({ error: "There are no staged lines to push. Open the Line items tab first.", code: "nothing_staged" }, { status: 409 });
      case "forbidden":
        return NextResponse.json({ error: outcome.reason, code: "push_forbidden" }, { status: 403 });
      case "blocked_by_approval":
        return NextResponse.json(
          { error: "A quote on this deal is awaiting approval or approved, so its lines cannot change until that approval is withdrawn.", code: "blocked_by_approval", quotes: outcome.quotes },
          { status: 409 }
        );
      case "conflict":
        return NextResponse.json(
          { error: "The deal's line items changed in HubSpot since these lines were staged. Reload the lines from HubSpot and stage the changes again.", code: "hubspot_changed", conflicts: outcome.conflicts },
          { status: 409 }
        );
      case "invalid":
        return NextResponse.json({ error: "Some staged lines cannot be priced.", code: "invalid_lines", problems: outcome.problems }, { status: 422 });
    }

    await logAuditEvent({
      orgId: tenant.orgId,
      userId: caller.userId,
      action: outcome.status === "pushed" ? "quoting.lines.push" : "quoting.lines.push_unverified",
      entityType: "quoting_deal",
      entityId: outcome.dealId,
      changes: {
        quoteId: { after: quoteId },
        created: { after: outcome.created.length },
        updated: { after: outcome.updated },
        archived: { after: outcome.archived },
        pricingRunId: { after: outcome.runId },
        createdLines: { after: outcome.created.map((c) => ({ name: c.name, listPrice: c.listPrice, uplift: c.uplift })) },
        mismatches: { after: outcome.mismatches.length },
        shapeChanges: { after: outcome.shapeChanges },
        termCheck: { after: outcome.termCheck?.status ?? null },
      },
      request,
    });
    // HubSpot's own TCV / ACV disagree with the quote's. Recorded, never blocking.
    if (outcome.termCheck?.status === "mismatch") {
      await logAuditEvent({
        orgId: tenant.orgId,
        userId: caller.userId,
        action: "quoting.lines.term_mismatch",
        entityType: "quoting_deal",
        entityId: outcome.dealId,
        changes: {
          quoteId: { after: quoteId },
          quoteTcv: { after: outcome.termCheck.quote.tcv },
          hubspotTcv: { after: outcome.termCheck.hubspot.tcv },
          quoteAcv: { after: outcome.termCheck.quote.acv },
          hubspotAcv: { after: outcome.termCheck.hubspot.acv },
          source: { after: outcome.termCheck.hubspot.source },
          lines: { after: outcome.termCheck.lines },
        },
        request,
      });
    }
    if (outcome.status === "verify_failed") {
      return NextResponse.json(
        { ...outcome, error: "HubSpot did not take every change. The lines listed below differ from what was pushed.", code: "push_not_verified" },
        { status: 502 }
      );
    }
    return NextResponse.json(outcome);
  } catch (err) {
    if (err instanceof LinePushFailedError) {
      await logAuditEvent({
        orgId: tenant.orgId,
        userId: caller.userId,
        action: "quoting.lines.push_failed",
        entityType: "quoting_deal",
        entityId: dealId ?? quoteId,
        changes: { quoteId: { after: quoteId }, completed: { after: err.completed } },
        request,
      });
      console.error("[quoting] push the lines failed", err.cause);
      const { created, createTotal, updated, archived, repriced } = err.completed;
      return NextResponse.json(
        {
          error:
            err.cause instanceof HubSpotAuthError
              ? "HubSpot rejected the stored credentials partway through the push. Reconnect HubSpot in Settings, then push again."
              : "HubSpot returned an error partway through the push. Lines already created are saved to the draft, so pushing again will not create them twice.",
          code: "push_failed",
          completed: { created, createTotal, updated, archived, repriced },
        },
        { status: 502 }
      );
    }
    return errorResponse(err, "push the lines");
  }
}
