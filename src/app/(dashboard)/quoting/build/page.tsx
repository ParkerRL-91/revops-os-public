import { NextResponse } from "next/server";
import { redirect } from "next/navigation";
import { withTenant } from "@/lib/auth/with-tenant";
import { canViewDeal } from "@/lib/quoting/access";
import { loadQuotingCaller, isUuid } from "@/lib/quoting/route-support";
import { createQuote, listQuotes, loadAccessContext, locateQuote, toBoardRole } from "@/lib/quoting/service";
import { loadDealSummary } from "@/lib/quoting/ui-support";
import { ErrorState } from "@/components/error-state";
import { QuoteBuilder } from "@/components/quoting/quote-builder";
import { BuildDealSearch } from "@/components/quoting/build-deal-search";
import { DealQuotesPanel } from "@/components/quoting/deal-quotes-panel";

const card = "rounded-lg border border-border bg-surface p-8";

export default async function QuoteBuildPage({
  searchParams,
}: {
  searchParams: Promise<{ dealId?: string; templateId?: string; quoteId?: string }>;
}) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) redirect("/login");
  const { dealId, templateId, quoteId } = await searchParams;

  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) {
    return <ErrorState title="Quoting needs a signed-in user account" message="API keys cannot build quotes." />;
  }

  if (!dealId) {
    return (
      <div className={card}>
        <h1 className="text-lg font-semibold text-foreground">Find a deal to start building its quote.</h1>
        <p className="mt-1 text-sm text-foreground-secondary">
          The builder loads the deal and its line items from HubSpot, evaluates the section rules, and lets you review
          every edit before exporting the PDF.
        </p>
        <div className="mt-4">
          <BuildDealSearch />
        </div>
      </div>
    );
  }
  if (!/^\d+$/.test(dealId)) {
    return <ErrorState title="That is not a HubSpot deal id" message={`"${dealId}" is not a numeric deal id. Search for the deal by name instead.`} />;
  }

  const access = await loadAccessContext(ctx.orgId, caller);

  if (quoteId) {
    // The builder autosaves, so opening it needs edit access; a viewable but read-only quote returns to the deal's list.
    const found = isUuid(quoteId) ? await locateQuote(ctx.orgId, quoteId, access, "edit") : null;
    if (!found || found.status !== "ok" || found.row.dealId !== dealId) {
      redirect(`/quoting/build?dealId=${encodeURIComponent(dealId)}`);
    }
    return (
      <QuoteBuilder
        dealId={dealId}
        quoteId={found.row.id}
        quoteName={found.row.name}
        isPrimary={found.row.isPrimary}
        initialTemplateId={templateId}
        currentUserRole={toBoardRole(ctx.role)}
      />
    );
  }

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
  if (!canViewDeal(access, deal.ownerId)) {
    return (
      <div className={card}>
        <h1 className="text-lg font-semibold text-foreground">This deal isn&apos;t available to you.</h1>
        <p className="mt-1 text-sm text-foreground-secondary">
          The current access mode limits deals to their owner{access.mode === "TEAMS" ? " and their teammates" : ""}. Ask an
          admin to assign the deal to you in HubSpot or to link your account to your HubSpot user.
        </p>
      </div>
    );
  }

  const quotes = await listQuotes(ctx.orgId, dealId, access);
  if (quotes.length === 0) {
    const created = await createQuote({
      orgId: ctx.orgId,
      dealId,
      access,
      name: `${deal.name} — quote`,
      makePrimary: false,
      dealOwnerId: deal.ownerId,
    });
    // A new quote starts on the Line items step.
    redirect(`/quoting/build/lines?dealId=${encodeURIComponent(dealId)}&quoteId=${encodeURIComponent(created.id)}`);
  }
  return <DealQuotesPanel dealId={dealId} dealName={deal.name} initialQuotes={quotes} />;
}
