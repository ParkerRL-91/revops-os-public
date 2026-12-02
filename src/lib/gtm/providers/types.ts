/**
 * The contract a GTM data source implements.
 *
 * Client-safe: no imports, no database, no network — the same discipline as
 * src/lib/crm/property-catalog.ts, so the play builder can render capability-gated controls
 * without constructing an adapter or touching a credential.
 *
 * Sized for a handful of sources, not a marketplace. Apollo is the first; other sources (public
 * tender feeds, funding announcements, first-party website visitors) would plug in the same way. If a plugin
 * system ever looks necessary, that is the signal to stop and reconsider.
 */

export type ProviderKey = "apollo" | (string & {});

export type SignalType =
  | "job_posting"
  | "headcount_growth"
  | "funding_round"
  | "tech_install"
  | "web_visit"
  | "tender_notice"
  | "grant_award";

/** The company-level filters a play may target on. A provider declares the subset it supports. */
export type CompanyFilterField =
  | "industry"
  | "naicsCode"
  | "sicCode"
  | "employeeRange"
  | "revenueRange"
  | "country"
  | "excludeCountry"
  | "keywordTag"
  | "technology"
  | "foundedYear"
  | "headcountGrowth"
  | "jobPostingTitle"
  | "webVisitor";

/** What a provider can do. Declared by the adapter, narrowed by verify() to what the plan allows. */
export interface GtmProviderCapabilities {
  searchCompanies: boolean;
  searchPeople: boolean;
  enrichCompany: boolean;
  /** Reveals contact details. The expensive one, and the one with the privacy weight. */
  enrichPerson: boolean;
  signals: readonly SignalType[];
  companyFilters: readonly CompanyFilterField[];
  maxPageSize: number;
  /** Provider's own ceiling on deep pagination; null when unbounded. */
  maxResultsPerSearch: number | null;
  billsIn: "credit" | "request";
}

// ─── Queries ─────────────────────────────────────────────────────

export interface CompanyQuery {
  industries?: string[];
  naicsCodes?: string[];
  sicCodes?: string[];
  /** Provider-native bands, e.g. Apollo's "201,500". */
  employeeRanges?: string[];
  revenueMin?: number;
  revenueMax?: number;
  countries?: string[];
  excludeCountries?: string[];
  keywordTags?: string[];
  technologies?: string[];
  foundedYearMin?: number;
  foundedYearMax?: number;
  /** Hiring signal: titles in the company's own active job postings. */
  jobPostingTitles?: string[];
  jobPostedSince?: string;
  headcountGrowthMinPercent?: number;
  headcountGrowthMonths?: number;
  domains?: string[];
}

export interface PeopleQuery {
  titles?: string[];
  seniorities?: string[];
  /** Where the PERSON is, which is not where their employer is headquartered. */
  personCountries?: string[];
  organizationIds?: string[];
  organizationDomains?: string[];
  /** Default false: provider-side title expansion drags in unrelated roles. */
  includeSimilarTitles?: boolean;
  maxPerOrganization?: number;
}

export interface PageRequest {
  page?: number;
  cursor?: string | null;
  perPage?: number;
}

// ─── Normalized results ──────────────────────────────────────────

export interface ProviderCompany {
  providerId: string | null;
  name: string;
  domain: string | null;
  website: string | null;
  industry: string | null;
  employeeCount: number | null;
  employeeRange: string | null;
  annualRevenue: number | null;
  countryCode: string | null;
  region: string | null;
  city: string | null;
  foundedYear: number | null;
  linkedinUrl: string | null;
  /** Apollo splits results into net-new organizations and already-saved accounts, whose ids are
   *  NOT interchangeable. The adapter resolves that; this flag keeps the distinction visible. */
  alreadySavedWithProvider: boolean;
  raw: Record<string, unknown>;
}

export interface ProviderPerson {
  providerId: string | null;
  firstName: string | null;
  lastName: string | null;
  fullName: string | null;
  title: string | null;
  seniority: string | null;
  department: string | null;
  /** Null until enrichment: search results never carry contact details. */
  email: string | null;
  emailStatus: "verified" | "guessed" | "unavailable" | "not_revealed";
  linkedinUrl: string | null;
  countryCode: string | null;
  companyDomain: string | null;
  companyName: string | null;
  raw: Record<string, unknown>;
}

export interface ProviderSignal {
  type: SignalType;
  /** The provider's stable id for the event, so the same event is never counted twice. */
  signalKey: string;
  /** When the event happened — not when we noticed it. */
  observedAt: string;
  title: string | null;
  url: string | null;
  value: number | null;
  currency: string | null;
  detail: Record<string, unknown>;
}

export interface CreditCost {
  unit: "credit" | "request";
  quantity: number;
  /** The provider's own remaining balance, when it reports one. Ground truth for reconciliation. */
  balanceReported?: number | null;
  requestId?: string | null;
}

export interface ProviderPage<T> {
  items: T[];
  nextCursor: string | null;
  /** The provider's claimed total; an estimate, and usually capped. */
  totalEstimate: number | null;
  cost: CreditCost;
}

export interface CompanyRef {
  providerId?: string | null;
  domain?: string | null;
  name?: string | null;
}

export interface PersonRef {
  providerId?: string | null;
  email?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  companyDomain?: string | null;
}

// ─── Estimation ──────────────────────────────────────────────────

export type ProviderOperation =
  /** `fullDetail` picks the paid search over free discovery: only set it when the detail decides something. */
  | { kind: "searchCompanies"; expectedResults: number; perPage?: number; fullDetail?: boolean }
  | { kind: "searchPeople"; expectedResults: number; perPage?: number }
  | { kind: "enrichCompany"; count: number }
  | { kind: "enrichPerson"; count: number; revealPhone?: boolean }
  | { kind: "fetchSignals"; count: number; types: readonly SignalType[] };

export interface CreditEstimate {
  unit: "credit" | "request";
  /** What to reserve. Between min and max. */
  expected: number;
  min: number;
  max: number;
  /** False when any rate in the calculation is still unverified against the live account. */
  verified: boolean;
  notes: string[];
}

export type VerifyResult =
  | { ok: true; capabilities: GtmProviderCapabilities }
  | { ok: false; reason: string };

/**
 * A data source. Optional methods and the `capabilities` object must agree — there is a test per
 * adapter asserting it, because the builder reads the object while the runner calls the method.
 */
export interface GtmProvider {
  readonly key: ProviderKey;
  readonly adapterVersion: string;
  /** What the adapter can do. An upper bound: the account's plan may allow less. */
  readonly capabilities: GtmProviderCapabilities;

  /** Checks the credential and returns what this account may actually do. Costs nothing. */
  verify(): Promise<VerifyResult>;

  searchCompanies(query: CompanyQuery, page: PageRequest): Promise<ProviderPage<ProviderCompany>>;
  searchPeople?(query: PeopleQuery, page: PageRequest): Promise<ProviderPage<ProviderPerson>>;
  enrichCompanies?(refs: CompanyRef[]): Promise<ProviderPage<ProviderCompany>>;
  enrichPeople?(refs: PersonRef[], opts?: { revealPhone?: boolean }): Promise<ProviderPage<ProviderPerson>>;
  fetchSignals?(ref: CompanyRef, types: readonly SignalType[], since: Date): Promise<ProviderSignal[]>;

  /** Pure and local. Estimating must never cost a request, or the estimate costs credits. */
  estimate(operation: ProviderOperation): CreditEstimate;
}

/** True when the adapter's declared capabilities match the methods it actually implements. */
export function capabilitiesMatchImplementation(provider: GtmProvider): boolean {
  const c = provider.capabilities;
  return (
    c.searchPeople === (typeof provider.searchPeople === "function") &&
    c.enrichCompany === (typeof provider.enrichCompanies === "function") &&
    c.enrichPerson === (typeof provider.enrichPeople === "function") &&
    (c.signals.length > 0) === (typeof provider.fetchSignals === "function")
  );
}

/** A play's requirement the chosen provider cannot meet. Surfaced at SAVE time, never at run time. */
export interface CapabilityGap {
  requirement: string;
  reason: string;
  severity: "hard" | "soft";
}

/**
 * Checks a play's needs against a provider, so the builder can refuse to save an impossible play
 * with a named reason rather than producing a run that silently returns less than asked for.
 */
export function capabilityGaps(
  capabilities: GtmProviderCapabilities,
  needs: { filters?: readonly CompanyFilterField[]; signals?: readonly SignalType[]; people?: boolean; revealEmail?: boolean }
): CapabilityGap[] {
  const gaps: CapabilityGap[] = [];
  for (const filter of needs.filters ?? []) {
    if (!capabilities.companyFilters.includes(filter)) {
      gaps.push({
        requirement: `filter:${filter}`,
        reason: `This source cannot filter on ${filter}. Remove it, or it will be applied after the results come back — which means paying for rows that are then discarded.`,
        severity: "soft",
      });
    }
  }
  for (const signal of needs.signals ?? []) {
    if (!capabilities.signals.includes(signal)) {
      gaps.push({
        requirement: `signal:${signal}`,
        reason: `This source does not provide ${signal} signals.`,
        severity: "hard",
      });
    }
  }
  if (needs.people && !capabilities.searchPeople) {
    gaps.push({ requirement: "people", reason: "This source cannot search for people.", severity: "hard" });
  }
  if (needs.revealEmail && !capabilities.enrichPerson) {
    gaps.push({ requirement: "revealEmail", reason: "This source cannot reveal contact details.", severity: "hard" });
  }
  return gaps;
}
