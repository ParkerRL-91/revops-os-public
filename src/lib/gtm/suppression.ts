/**
 * Suppression: deciding which discovered accounts never reach a human, and recording why.
 *
 * Pure. Takes a match against the HubSpot mirror plus that company's state, returns a disposition.
 * Nothing here calls a provider or a database — which matters, because suppression runs BEFORE any
 * paid call. Prospecting an existing customer is the worst outcome this feature can produce, and
 * paying a provider to discover an account we already own is the second worst.
 *
 * Every decision carries frozen evidence. The mirror re-syncs, companies get deleted in HubSpot,
 * the matcher gets rewritten — a run still has to be able to explain itself a year later.
 */

export type SuppressionReason =
  | "manual_exclusion"
  | "customer"
  | "open_deal"
  | "recent_loss"
  | "existing_company"
  | "owned_by_other_rep"
  | "recently_surfaced"
  | "ambiguous_match"
  | "review_required";

export type Disposition = "included" | "suppressed" | "review";

/** Order is fixed and first hit wins, so the reason shown for an account is stable across runs. */
export const REASON_ORDER: readonly SuppressionReason[] = [
  "manual_exclusion",
  "review_required",
  "customer",
  "open_deal",
  "recent_loss",
  "existing_company",
  "owned_by_other_rep",
  "recently_surfaced",
  "ambiguous_match",
];

export const REASON_LABELS: Record<SuppressionReason, string> = {
  manual_exclusion: "On your do-not-contact list",
  customer: "Already a customer",
  open_deal: "Has an open deal",
  recent_loss: "Closed lost recently",
  existing_company: "Already in HubSpot",
  owned_by_other_rep: "Owned by another rep",
  recently_surfaced: "Surfaced by a recent run",
  ambiguous_match: "Matches more than one HubSpot company",
  review_required: "Identity could not be established",
};

export interface SuppressionPolicy {
  suppressCustomers: boolean;
  suppressOpenDeals: boolean;
  /** 0 disables. A deal lost within this many days suppresses the account. */
  suppressRecentLossDays: number;
  /** The strict setting: anything already in HubSpot, whatever its state. */
  suppressAnyExistingCompany: boolean;
  suppressOtherOwnerAccounts: boolean;
  /** 0 disables. Stops two plays double-touching the same account. */
  suppressRecentlySurfacedDays: number;
  ambiguousMatchPolicy: "review" | "suppress" | "include";
}

/**
 * The default is deliberately narrow: customers and open deals only.
 * Suppressing everything already in HubSpot would hide ~3,800 accounts on a portal where most are
 * stale unassigned records that are fair game.
 */
export const DEFAULT_SUPPRESSION_POLICY: SuppressionPolicy = {
  suppressCustomers: true,
  suppressOpenDeals: true,
  suppressRecentLossDays: 0,
  suppressAnyExistingCompany: false,
  suppressOtherOwnerAccounts: false,
  suppressRecentlySurfacedDays: 90,
  ambiguousMatchPolicy: "review",
};

/** What the matcher found in the mirror, and the state of the company it found. */
export interface MatchState {
  matchStatus: "matched" | "no_match" | "ambiguous" | "review_required";
  hubspotCompanyId: string | null;
  matchMethod: string | null;
  confidence: "high" | "medium" | "low" | null;
  /** Candidate ids when ambiguous — a human needs to see what it could not choose between. */
  candidateIds: string[];
  isCustomer: boolean;
  hasOpenDeal: boolean;
  openDealIds: string[];
  lastClosedLostAt: string | null;
  ownerHubspotId: string | null;
  comparedDomain: string | null;
  comparedName: string | null;
}

export interface SuppressionContext {
  policy: SuppressionPolicy;
  now: Date;
  matcherVersion: string;
  /** How fresh the mirror was when this ran. An honest caveat, not decoration. */
  dataSyncedAt: string | null;
  /** This org's own do-not-contact register. */
  manuallyExcluded?: boolean;
  /** Days since a previous run of any play surfaced this account; null if never. */
  daysSinceLastSurfaced?: number | null;
  /** The HubSpot owner the current user maps to, for suppressOtherOwnerAccounts. */
  currentOwnerHubspotId?: string | null;
}

export interface SuppressionDecision {
  decision: Disposition;
  reason: SuppressionReason | null;
  /** Frozen onto gtm_run_accounts. The run explains itself without re-reading anything. */
  evidence: {
    matchedHubspotCompanyId: string | null;
    matchMethod: string | null;
    confidence: string | null;
    candidateIds?: string[];
    openDealIds?: string[];
    lastClosedLostAt?: string | null;
    ownerHubspotId?: string | null;
    comparedDomain: string | null;
    comparedName: string | null;
    matcherVersion: string;
    dataSyncedAt: string | null;
  };
}

const DAY_MS = 86_400_000;

function daysBetween(from: string | null, to: Date): number | null {
  if (!from) return null;
  const at = new Date(from);
  if (Number.isNaN(at.getTime())) return null;
  return (to.getTime() - at.getTime()) / DAY_MS;
}

/**
 * Applies the policy to one matched account.
 *
 * `review` is not a soft `suppressed`: it means a human must look, because the alternative is
 * either silently hiding real pipeline or silently cold-mailing an existing customer. On a run of
 * 100 accounts this is normally two or three rows.
 */
export function decideSuppression(match: MatchState, ctx: SuppressionContext): SuppressionDecision {
  const { policy } = ctx;
  const evidence: SuppressionDecision["evidence"] = {
    matchedHubspotCompanyId: match.hubspotCompanyId,
    matchMethod: match.matchMethod,
    confidence: match.confidence,
    comparedDomain: match.comparedDomain,
    comparedName: match.comparedName,
    matcherVersion: ctx.matcherVersion,
    dataSyncedAt: ctx.dataSyncedAt,
  };

  const suppressed = (reason: SuppressionReason, extra: Partial<SuppressionDecision["evidence"]> = {}) =>
    ({ decision: "suppressed" as const, reason, evidence: { ...evidence, ...extra } });

  if (ctx.manuallyExcluded) return suppressed("manual_exclusion");

  // Identity could not be established at all: never judged by name, always shown to a human.
  if (match.matchStatus === "review_required") {
    return { decision: "review", reason: "review_required", evidence };
  }

  if (match.matchStatus === "matched") {
    if (policy.suppressCustomers && match.isCustomer) return suppressed("customer");
    if (policy.suppressOpenDeals && match.hasOpenDeal) {
      return suppressed("open_deal", { openDealIds: match.openDealIds });
    }
    if (policy.suppressRecentLossDays > 0) {
      const days = daysBetween(match.lastClosedLostAt, ctx.now);
      if (days !== null && days <= policy.suppressRecentLossDays) {
        return suppressed("recent_loss", { lastClosedLostAt: match.lastClosedLostAt });
      }
    }
    if (policy.suppressAnyExistingCompany) return suppressed("existing_company");
    if (
      policy.suppressOtherOwnerAccounts &&
      match.ownerHubspotId &&
      match.ownerHubspotId !== ctx.currentOwnerHubspotId
    ) {
      return suppressed("owned_by_other_rep", { ownerHubspotId: match.ownerHubspotId });
    }
  }

  if (match.matchStatus === "ambiguous") {
    const withCandidates = { candidateIds: match.candidateIds };
    if (policy.ambiguousMatchPolicy === "suppress") return suppressed("ambiguous_match", withCandidates);
    if (policy.ambiguousMatchPolicy === "review") {
      return { decision: "review", reason: "ambiguous_match", evidence: { ...evidence, ...withCandidates } };
    }
  }

  if (
    policy.suppressRecentlySurfacedDays > 0 &&
    ctx.daysSinceLastSurfaced !== null &&
    ctx.daysSinceLastSurfaced !== undefined &&
    ctx.daysSinceLastSurfaced <= policy.suppressRecentlySurfacedDays
  ) {
    return suppressed("recently_surfaced");
  }

  return { decision: "included", reason: null, evidence };
}

/** Per-reason counts for the run page. Every reason appears, so "0 removed" is visible too. */
export function summariseSuppression(
  decisions: readonly Pick<SuppressionDecision, "decision" | "reason">[]
): { included: number; suppressed: number; review: number; byReason: Record<SuppressionReason, number> } {
  const byReason = Object.fromEntries(REASON_ORDER.map((r) => [r, 0])) as Record<SuppressionReason, number>;
  let included = 0;
  let suppressed = 0;
  let review = 0;
  for (const d of decisions) {
    if (d.decision === "included") included++;
    else if (d.decision === "review") review++;
    else suppressed++;
    if (d.reason) byReason[d.reason] += 1;
  }
  return { included, suppressed, review, byReason };
}
