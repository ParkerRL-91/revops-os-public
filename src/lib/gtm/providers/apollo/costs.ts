/**
 * What Apollo charges, in one table, so correcting a rate is a one-line change.
 *
 * Every rate carries how well it is actually known. `verified` means the endpoint's own contract
 * states the number; `assumed` means it is our best reading and has not been reconciled against a
 * real invoice yet. An estimate built from any assumed rate reports `verified: false`, which the
 * confirm dialog shows — a number presented as certain when it is not is worse than no number.
 *
 * The structural fact worth keeping in view: discovery is cheap and enrichment is where the money
 * goes. Company search costs 1 credit per page of up to 100 companies (the public API has no free
 * company lookup). Every account we already own is suppressed
 * against the HubSpot mirror before anyone can pay to enrich it.
 *
 * Pure and local, with no imports but types: estimating must never itself cost a request.
 */
import type { CreditEstimate, ProviderOperation } from "../types";

export type RateConfidence = "verified" | "assumed";

/** What a charge is levied on. Apollo never bills for a call that matched nothing. */
export type BilledPer = "request" | "matched_company" | "matched_person" | "revealed_phone";

export interface ApolloRate {
  /** The REST path, so a rate can be traced to the call that incurs it. */
  endpoint: string;
  billedPer: BilledPer;
  /** Credits per billed unit. A range, because some of Apollo's charges genuinely are one. */
  min: number;
  max: number;
  confidence: RateConfidence;
  /** Items per call, where the endpoint batches. */
  batchSize?: number;
  note: string;
}

export const APOLLO_RATES = {
  /** Company discovery. The only company search the public API offers. */
  companiesSearch: {
    endpoint: "/api/v1/mixed_companies/search",
    billedPer: "request",
    min: 1,
    max: 1,
    confidence: "verified",
    batchSize: 100,
    note: "1 credit per request returning at least one result; 0 when nothing matches. Charged per PAGE, so deep pagination is the real cost.",
  },
  companyEnrich: {
    endpoint: "/api/v1/organizations/bulk_enrich",
    billedPer: "matched_company",
    min: 1,
    max: 1,
    confidence: "verified",
    batchSize: 10,
    note: "Exactly 1 credit per matched company, 0 for a company Apollo cannot find. Ten domains per call.",
  },
  peopleSearch: {
    endpoint: "/api/v1/mixed_people/search",
    billedPer: "request",
    min: 0,
    max: 0,
    confidence: "verified",
    batchSize: 100,
    note: "Free. Returns names, titles and seniority but never contact details — those are the paid part.",
  },
  personMatch: {
    endpoint: "/api/v1/people/bulk_match",
    billedPer: "matched_person",
    min: 1,
    max: 1,
    confidence: "assumed",
    batchSize: 10,
    note: "Assumed 1 credit per matched person for a work email. The endpoint's contract says credits are consumed per match but does not state the rate, so reconcile against usage stats after the first real run.",
  },
  phoneReveal: {
    endpoint: "/api/v1/people/bulk_match?reveal_phone_number=true",
    billedPer: "revealed_phone",
    min: 1,
    max: 10,
    confidence: "assumed",
    note: "Apollo states only that a phone reveal costs additional credits that vary by plan. Phone reveal is not built yet; this rate exists so the estimator cannot silently treat it as free.",
  },
  waterfall: {
    endpoint: "/api/v1/people/bulk_match?run_waterfall_email=true",
    billedPer: "matched_person",
    min: 0,
    max: 25,
    confidence: "assumed",
    note: "Explicitly variable and plan-dependent: 0 when Apollo's own data answers, otherwise partner-vendor credits. Apollo's own guidance is to never quote a fixed number. Not used yet.",
  },
  jobPostings: {
    endpoint: "/api/v1/organizations/{id}/job_postings",
    billedPer: "request",
    min: 0,
    max: 1,
    confidence: "assumed",
    note: "Unconfirmed. Signals are not built yet; the range is deliberately pessimistic so nobody plans a sweep on the assumption it is free.",
  },
} as const satisfies Record<string, ApolloRate>;

export type ApolloRateKey = keyof typeof APOLLO_RATES;

/** Apollo caps deep pagination on company search; a play asking for more silently gets less. */
export const APOLLO_MAX_SEARCH_RESULTS = 50_000;
export const APOLLO_MAX_PAGE_SIZE = 100;
export const APOLLO_ENRICH_BATCH_SIZE = 10;

/** True when every rate the estimate rests on is stated by Apollo rather than inferred by us. */
function allVerified(keys: readonly ApolloRateKey[]): boolean {
  return keys.every((k) => APOLLO_RATES[k].confidence === "verified");
}

function pagesFor(expectedResults: number, perPage: number | undefined): number {
  const size = Math.min(Math.max(perPage ?? APOLLO_MAX_PAGE_SIZE, 1), APOLLO_MAX_PAGE_SIZE);
  const capped = Math.min(Math.max(expectedResults, 0), APOLLO_MAX_SEARCH_RESULTS);
  return Math.ceil(capped / size);
}

function estimateFrom(keys: readonly ApolloRateKey[], min: number, max: number, notes: string[]): CreditEstimate {
  return {
    unit: "credit",
    // Reserve the maximum. Under-reserving is how two runs walk past a cap that was set to stop
    // exactly that; the ledger settles the difference back afterwards.
    expected: max,
    min,
    max,
    verified: allVerified(keys),
    notes,
  };
}

const free = (note: string): CreditEstimate => ({
  unit: "credit",
  expected: 0,
  min: 0,
  max: 0,
  verified: true,
  notes: [note],
});

/**
 * What an operation will cost, before it runs.
 *
 * Costs are quoted as the worst case, not the likely case: `min` is what happens when Apollo
 * matches nothing, `max` is every row matching, and the reservation is `max`. Apollo does not bill
 * for a miss, so the ledger almost always settles below the estimate — the error is in the safe
 * direction, and a drift of more than about 20% means this table is wrong, not the run.
 */
export function estimateApollo(operation: ProviderOperation): CreditEstimate {
  switch (operation.kind) {
    case "searchCompanies": {
      const pages = pagesFor(operation.expectedResults, operation.perPage);
      const notes = [
        `${pages} page${pages === 1 ? "" : "s"} at 1 credit each; a page matching nothing is not charged.`,
      ];
      if (operation.expectedResults > APOLLO_MAX_SEARCH_RESULTS) {
        notes.push(
          `Apollo stops paginating at ${APOLLO_MAX_SEARCH_RESULTS.toLocaleString("en-GB")} results, so this play cannot see all ${operation.expectedResults.toLocaleString("en-GB")}. Narrow it.`
        );
      }
      return estimateFrom(["companiesSearch"], 0, pages, notes);
    }

    case "searchPeople":
      return free("People search returns names and titles but no contact details, and Apollo does not charge for it.");

    case "enrichCompany": {
      const count = Math.max(operation.count, 0);
      const calls = Math.ceil(count / APOLLO_ENRICH_BATCH_SIZE);
      return estimateFrom(["companyEnrich"], 0, count, [
        `Up to 1 credit for each of ${count} compan${count === 1 ? "y" : "ies"}, across ${calls} call${calls === 1 ? "" : "s"} of ${APOLLO_ENRICH_BATCH_SIZE}.`,
        "A company Apollo cannot find is free, so the settled cost is usually lower.",
      ]);
    }

    case "enrichPerson": {
      const count = Math.max(operation.count, 0);
      const keys: ApolloRateKey[] = ["personMatch"];
      const notes = [`Up to ${APOLLO_RATES.personMatch.max} credit per matched person, for ${count}.`];
      let max = count * APOLLO_RATES.personMatch.max;
      if (operation.revealPhone) {
        keys.push("phoneReveal");
        max += count * APOLLO_RATES.phoneReveal.max;
        notes.push(
          `Phone reveal adds between ${APOLLO_RATES.phoneReveal.min} and ${APOLLO_RATES.phoneReveal.max} credits per number, at a rate Apollo will not state in advance. Phone is also a separately regulated channel.`
        );
      }
      notes.push("The per-person rate is our reading, not Apollo's stated figure: reconcile against usage stats after the first run.");
      return estimateFrom(keys, 0, max, notes);
    }

    case "fetchSignals": {
      const count = Math.max(operation.count, 0);
      const perCompany = operation.types.length;
      const max = count * perCompany * APOLLO_RATES.jobPostings.max;
      return estimateFrom(["jobPostings"], 0, max, [
        `${count} compan${count === 1 ? "y" : "ies"} × ${perCompany} signal type${perCompany === 1 ? "" : "s"}, at an unconfirmed rate of up to ${APOLLO_RATES.jobPostings.max} credit per call.`,
      ]);
    }
  }
}

/** Every rate still resting on our own reading. The sources page lists these, honestly. */
export function unverifiedRates(): { key: ApolloRateKey; rate: ApolloRate }[] {
  return (Object.keys(APOLLO_RATES) as ApolloRateKey[])
    .filter((key) => APOLLO_RATES[key].confidence === "assumed")
    .map((key) => ({ key, rate: APOLLO_RATES[key] }));
}
