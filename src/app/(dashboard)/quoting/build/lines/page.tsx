import { NextResponse } from "next/server";
import { redirect } from "next/navigation";
import { withTenant } from "@/lib/auth/with-tenant";
import { getQuotingCapabilities } from "@/lib/quoting/capabilities";
import { isUuid, loadQuotingCaller } from "@/lib/quoting/route-support";
import { loadAccessContext, locateQuote } from "@/lib/quoting/service";
import { loadDealSummary } from "@/lib/quoting/ui-support";
import { ErrorState } from "@/components/error-state";
import { QuoteLinesStep } from "@/components/quoting/quote-lines-step";

// Step 1 of a quote: build and push the deal's line items on a full-width page, then
// continue to the quote document. Needs the same edit access as the builder.
export default async function QuoteLinesPage({ searchParams }: { searchParams: Promise<{ dealId?: string; quoteId?: string }> }) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) redirect("/login");
  const { dealId, quoteId } = await searchParams;

  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) {
    return <ErrorState title="Quoting needs a signed-in user account" message="API keys cannot build quotes." />;
  }
  if (!dealId || !/^\d+$/.test(dealId)) redirect("/quoting/build");
  if (!quoteId || !isUuid(quoteId)) redirect(`/quoting/build?dealId=${encodeURIComponent(dealId)}`);

  const access = await loadAccessContext(ctx.orgId, caller);
  const found = await locateQuote(ctx.orgId, quoteId, access, "edit");
  if (found.status !== "ok" || found.row.dealId !== dealId) redirect(`/quoting/build?dealId=${encodeURIComponent(dealId)}`);

  let deal: Awaited<ReturnType<typeof loadDealSummary>>;
  try {
    deal = await loadDealSummary(ctx.orgId, dealId);
  } catch (err) {
    return (
      <ErrorState
        title="The deal could not be read"
        message={err instanceof Error ? err.message : "HubSpot did not answer, and the deal is not synced yet."}
      />
    );
  }

  return (
    <QuoteLinesStep
      dealId={dealId}
      quoteId={found.row.id}
      quoteName={found.row.name}
      dealName={deal.name}
      currency={deal.currency}
      pricingEnabled={(await getQuotingCapabilities(ctx.orgId)).pricingEnabled}
    />
  );
}
