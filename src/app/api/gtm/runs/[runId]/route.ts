import { NextResponse } from "next/server";
import { and, asc, eq, sql } from "drizzle-orm";
import { withTenant } from "@/lib/auth/with-tenant";
import { db } from "@/lib/db";
import { crmObjects, organizations } from "@/lib/db/schema";
import { gtmAccountMatches, gtmAccounts, gtmCreditBudgets, gtmPlayRuns, gtmRunAccounts, gtmSources } from "@/lib/db/gtm-schema";
import { creditBalance } from "@/lib/gtm/credits";
import { withModule } from "@/lib/modules/guards";

// ---------------------------------------------------------------------------
// GET /api/gtm/runs/[runId] — a run and everything it decided (every role).
//
// Returns suppressed and review rows alongside the included ones, deliberately.
// Seeing WHY 97 of 100 candidates vanished is what makes the number believable;
// a list that silently shows 3 is indistinguishable from a broken one.
// ---------------------------------------------------------------------------

export async function GET(_request: Request, { params }: { params: Promise<{ runId: string }> }) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  const { runId } = await params;

  try {
    const [run] = await db
      .select()
      .from(gtmPlayRuns)
      // Scoped by org as well as id: an id from another tenant must read as absent, not as data.
      .where(and(eq(gtmPlayRuns.id, runId), eq(gtmPlayRuns.orgId, ctx.orgId)))
      .limit(1);
    if (!run) return NextResponse.json({ error: "No such run" }, { status: 404 });

    const accounts = await db
      .select({
        id: gtmRunAccounts.id,
        accountId: gtmRunAccounts.accountId,
        decision: gtmRunAccounts.decision,
        suppressionReason: gtmRunAccounts.suppressionReason,
        suppressionEvidence: gtmRunAccounts.suppressionEvidence,
        humanDecision: gtmRunAccounts.humanDecision,
        enrichedAt: gtmRunAccounts.enrichedAt,
        name: gtmAccounts.name,
        domain: gtmAccounts.domain,
        country: sql<string | null>`coalesce(${gtmAccounts.country}, ${gtmAccounts.countryCode})`,
        industry: gtmAccounts.industry,
        employeeCount: gtmAccounts.employeeCount,
        matchStatus: gtmAccountMatches.matchStatus,
        hubspotCompanyId: gtmAccountMatches.hubspotCompanyId,
        // The HubSpot record behind a suppression, read now. Null with a company id means the
        // record has left the mirror since the run decided.
        hubspotCompanyName: sql<string | null>`${crmObjects.properties}->>'name'`,
        hubspotCompanyStillSynced: sql<boolean>`${crmObjects.id} IS NOT NULL`,
      })
      .from(gtmRunAccounts)
      .innerJoin(gtmAccounts, eq(gtmAccounts.id, gtmRunAccounts.accountId))
      .leftJoin(gtmAccountMatches, eq(gtmAccountMatches.accountId, gtmRunAccounts.accountId))
      .leftJoin(
        crmObjects,
        and(
          eq(crmObjects.orgId, ctx.orgId),
          eq(crmObjects.objectType, "companies"),
          eq(crmObjects.hubspotId, gtmAccountMatches.hubspotCompanyId)
        )
      )
      .where(and(eq(gtmRunAccounts.runId, runId), eq(gtmRunAccounts.orgId, ctx.orgId)))
      .orderBy(asc(gtmAccounts.name));

    // What the enrichment confirmation and the "Waiting for Apollo" label need.
    const [[source], [budget], [org], balance] = await Promise.all([
      db.select({ status: gtmSources.status }).from(gtmSources).where(and(eq(gtmSources.orgId, ctx.orgId), eq(gtmSources.provider, "apollo"))).limit(1),
      db
        .select({ monthlyBudget: gtmCreditBudgets.monthlyBudget })
        .from(gtmCreditBudgets)
        .where(and(eq(gtmCreditBudgets.orgId, ctx.orgId), eq(gtmCreditBudgets.provider, "apollo"), eq(gtmCreditBudgets.scopeType, "run"), eq(gtmCreditBudgets.scopeId, runId)))
        .limit(1),
      db.select({ hubId: organizations.hubId }).from(organizations).where(eq(organizations.id, ctx.orgId)).limit(1),
      creditBalance({ orgId: ctx.orgId, provider: "apollo" }),
    ]);

    return NextResponse.json({
      run,
      accounts,
      sourceReady: source?.status === "ok",
      credits: { cap: balance.cap, remaining: balance.remaining, runBudget: budget ? Number(budget.monthlyBudget) : null },
      hubId: org?.hubId ?? null,
    });
  } catch (e) {
    console.error(`[gtm] Failed to load run=${runId} for org=${ctx.orgId}:`, e);
    return NextResponse.json({ error: "Failed to load the run" }, { status: 500 });
  }
}
