/**
 * Suppression decides what never reaches a human, so the tests are written around the outcomes
 * that matter: never cold-prospect a customer, never silently hide an account we might want, and
 * always be able to explain a decision after the fact.
 */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_SUPPRESSION_POLICY,
  REASON_ORDER,
  decideSuppression,
  summariseSuppression,
  type MatchState,
  type SuppressionContext,
} from "./suppression";

const NOW = new Date("2026-11-04T12:00:00.000Z");

const match = (over: Partial<MatchState> = {}): MatchState => ({
  matchStatus: "matched",
  hubspotCompanyId: "hs-1",
  matchMethod: "domain",
  confidence: "high",
  candidateIds: [],
  isCustomer: false,
  hasOpenDeal: false,
  openDealIds: [],
  lastClosedLostAt: null,
  ownerHubspotId: null,
  comparedDomain: "umbrella.co.uk",
  comparedName: "umbrella",
  ...over,
});

const ctx = (over: Partial<SuppressionContext> = {}): SuppressionContext => ({
  policy: DEFAULT_SUPPRESSION_POLICY,
  now: NOW,
  matcherVersion: "1",
  dataSyncedAt: "2026-11-04T06:00:00.000Z",
  ...over,
});

describe("the default policy", () => {
  it("is narrow on purpose: customers and open deals, not everything in HubSpot", () => {
    expect(DEFAULT_SUPPRESSION_POLICY).toMatchObject({
      suppressCustomers: true,
      suppressOpenDeals: true,
      suppressAnyExistingCompany: false,
      suppressRecentLossDays: 0,
    });
  });

  it("suppresses a customer — the worst outcome this feature could produce", () => {
    const d = decideSuppression(match({ isCustomer: true }), ctx());
    expect(d).toMatchObject({ decision: "suppressed", reason: "customer" });
  });

  it("suppresses an account with an open deal, and records which deals", () => {
    const d = decideSuppression(match({ hasOpenDeal: true, openDealIds: ["d1", "d2"] }), ctx());
    expect(d).toMatchObject({ decision: "suppressed", reason: "open_deal" });
    expect(d.evidence.openDealIds).toEqual(["d1", "d2"]);
  });

  it("includes an ordinary company that merely exists in HubSpot", () => {
    // 1,739 leads and 1,783 unassigned companies are fair game; hiding them would gut the feature.
    expect(decideSuppression(match(), ctx()).decision).toBe("included");
  });

  it("includes an account with no match at all", () => {
    expect(decideSuppression(match({ matchStatus: "no_match", hubspotCompanyId: null }), ctx()).decision).toBe(
      "included"
    );
  });
});

describe("optional rules", () => {
  it("suppresses a recent loss only when the window is switched on", () => {
    const lost = match({ lastClosedLostAt: "2026-09-01T00:00:00.000Z" });
    expect(decideSuppression(lost, ctx()).decision).toBe("included");

    const withWindow = ctx({ policy: { ...DEFAULT_SUPPRESSION_POLICY, suppressRecentLossDays: 180 } });
    expect(decideSuppression(lost, withWindow)).toMatchObject({ decision: "suppressed", reason: "recent_loss" });
  });

  it("does not suppress a loss older than the window", () => {
    const old = match({ lastClosedLostAt: "2023-01-01T00:00:00.000Z" });
    const policy = { ...DEFAULT_SUPPRESSION_POLICY, suppressRecentLossDays: 180 };
    expect(decideSuppression(old, ctx({ policy })).decision).toBe("included");
  });

  it("suppresses everything already in HubSpot under the strict setting", () => {
    const policy = { ...DEFAULT_SUPPRESSION_POLICY, suppressAnyExistingCompany: true };
    expect(decideSuppression(match(), ctx({ policy }))).toMatchObject({
      decision: "suppressed",
      reason: "existing_company",
    });
  });

  it("suppresses another rep's account only when asked, and never your own", () => {
    const policy = { ...DEFAULT_SUPPRESSION_POLICY, suppressOtherOwnerAccounts: true };
    const theirs = match({ ownerHubspotId: "owner-2" });
    expect(decideSuppression(theirs, ctx({ policy, currentOwnerHubspotId: "owner-1" }))).toMatchObject({
      decision: "suppressed",
      reason: "owned_by_other_rep",
    });
    expect(decideSuppression(theirs, ctx({ policy, currentOwnerHubspotId: "owner-2" })).decision).toBe("included");
  });

  it("stops two plays double-touching the same account", () => {
    expect(decideSuppression(match(), ctx({ daysSinceLastSurfaced: 10 }))).toMatchObject({
      decision: "suppressed",
      reason: "recently_surfaced",
    });
    expect(decideSuppression(match(), ctx({ daysSinceLastSurfaced: 200 })).decision).toBe("included");
    expect(decideSuppression(match(), ctx({ daysSinceLastSurfaced: null })).decision).toBe("included");
  });
});

describe("the cases a human must see", () => {
  it("sends an ambiguous match to review rather than guessing, and shows the candidates", () => {
    const ambiguous = match({ matchStatus: "ambiguous", hubspotCompanyId: null, candidateIds: ["hs-1", "hs-2"] });
    const d = decideSuppression(ambiguous, ctx());
    expect(d).toMatchObject({ decision: "review", reason: "ambiguous_match" });
    expect(d.evidence.candidateIds).toEqual(["hs-1", "hs-2"]);
  });

  it("honors an explicit choice to suppress or include ambiguous matches instead", () => {
    const ambiguous = match({ matchStatus: "ambiguous", candidateIds: ["hs-1", "hs-2"] });
    for (const [policyValue, expected] of [
      ["suppress", "suppressed"],
      ["include", "included"],
    ] as const) {
      const policy = { ...DEFAULT_SUPPRESSION_POLICY, ambiguousMatchPolicy: policyValue };
      expect(decideSuppression(ambiguous, ctx({ policy })).decision, policyValue).toBe(expected);
    }
  });

  it("never judges an unidentifiable account by name", () => {
    const d = decideSuppression(match({ matchStatus: "review_required" }), ctx());
    expect(d).toMatchObject({ decision: "review", reason: "review_required" });
  });

  it("puts the do-not-contact list above every other rule", () => {
    const d = decideSuppression(match({ isCustomer: true }), ctx({ manuallyExcluded: true }));
    expect(d.reason).toBe("manual_exclusion");
  });
});

describe("evidence", () => {
  it("freezes what was compared, by whom, and how stale the mirror was", () => {
    const d = decideSuppression(match({ isCustomer: true }), ctx());
    expect(d.evidence).toMatchObject({
      matchedHubspotCompanyId: "hs-1",
      matchMethod: "domain",
      confidence: "high",
      comparedDomain: "umbrella.co.uk",
      comparedName: "umbrella",
      matcherVersion: "1",
      dataSyncedAt: "2026-11-04T06:00:00.000Z",
    });
  });

  it("is present even when nothing was suppressed, so an inclusion is explainable too", () => {
    expect(decideSuppression(match(), ctx()).evidence.matcherVersion).toBe("1");
  });
});

describe("the reason order", () => {
  it("is fixed, so one account's reason does not change between runs", () => {
    // A customer that also has an open deal always reports "customer".
    const both = match({ isCustomer: true, hasOpenDeal: true, openDealIds: ["d1"] });
    expect(decideSuppression(both, ctx()).reason).toBe("customer");
    expect(REASON_ORDER.indexOf("customer")).toBeLessThan(REASON_ORDER.indexOf("open_deal"));
  });
});

describe("summariseSuppression", () => {
  it("counts every reason, including the ones that removed nothing", () => {
    const summary = summariseSuppression([
      { decision: "included", reason: null },
      { decision: "suppressed", reason: "customer" },
      { decision: "suppressed", reason: "customer" },
      { decision: "suppressed", reason: "open_deal" },
      { decision: "review", reason: "ambiguous_match" },
    ]);
    expect(summary).toMatchObject({ included: 1, suppressed: 3, review: 1 });
    expect(summary.byReason.customer).toBe(2);
    expect(summary.byReason.open_deal).toBe(1);
    expect(summary.byReason.recent_loss).toBe(0);
    expect(Object.keys(summary.byReason).sort()).toEqual([...REASON_ORDER].sort());
  });
});
