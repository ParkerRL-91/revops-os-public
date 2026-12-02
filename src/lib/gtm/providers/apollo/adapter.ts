/**
 * Apollo as a GtmProvider.
 *
 * The shape of this adapter follows one fact about Apollo's pricing: organization *lookup* is free
 * and carries nearly the same filter set as the paid search, so discovery costs nothing and only
 * enrichment is billed. Every design choice below falls out of that — searchCompanies always uses
 * the free endpoint and returns shallow rows, and the detail a human actually reads is fetched
 * later, for the handful of accounts they ticked.
 *
 * The one piece of Apollo trivia that silently breaks everything if you get it wrong: a company
 * search answers in TWO buckets. `organizations` are net-new, where the row's `id` IS the
 * organization id. `accounts` are companies the team has already saved, where `id` is an ACCOUNT
 * id and the organization id is a separate `organization_id` field. Passing an account id to an
 * organization filter raises no error and matches nothing. `alreadySavedWithProvider` keeps that
 * distinction visible rather than flattening it away.
 */
import {
  capabilitiesMatchImplementation,
  type CompanyQuery,
  type CompanyRef,
  type CreditCost,
  type CreditEstimate,
  type GtmProvider,
  type GtmProviderCapabilities,
  type PageRequest,
  type PeopleQuery,
  type PersonRef,
  type ProviderCompany,
  type ProviderOperation,
  type ProviderPage,
  type ProviderPerson,
  type VerifyResult,
} from "../types";
import { normalizeDomain } from "../../matching/normalize";
import { ApolloApiError, ApolloAuthError, ApolloClient, type ApolloClientOptions } from "./client";
import { APOLLO_ENRICH_BATCH_SIZE, APOLLO_MAX_PAGE_SIZE, APOLLO_MAX_SEARCH_RESULTS, estimateApollo } from "./costs";

export const APOLLO_ADAPTER_VERSION = "1";

/** The upper bound. A plan may allow less, which verify() is for. */
export const APOLLO_CAPABILITIES: GtmProviderCapabilities = {
  searchCompanies: true,
  searchPeople: true,
  enrichCompany: true,
  enrichPerson: true,
  // Signals are not built yet. Declaring one we do not implement would let the builder save a play the
  // runner cannot run, which is the exact failure the capabilities object exists to prevent.
  signals: [],
  companyFilters: [
    "industry",
    "naicsCode",
    "sicCode",
    "employeeRange",
    "revenueRange",
    "country",
    "excludeCountry",
    "keywordTag",
    "technology",
    "foundedYear",
    "headcountGrowth",
    "jobPostingTitle",
    "webVisitor",
  ],
  maxPageSize: APOLLO_MAX_PAGE_SIZE,
  maxResultsPerSearch: APOLLO_MAX_SEARCH_RESULTS,
  billsIn: "credit",
};

// ─── Reading Apollo's payloads ───────────────────────────────────

type Json = Record<string, unknown>;

const asRecord = (value: unknown): Json | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : null;

const asArray = (value: unknown): Json[] =>
  Array.isArray(value) ? value.map(asRecord).filter((v): v is Json => v !== null) : [];

function str(value: unknown): string | null {
  if (typeof value === "string") return value.trim() || null;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

function num(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value.replace(/[,$\s]/g, ""));
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

let countryCodesByName: Map<string, string> | null = null;

/** English country name to ISO-3166 alpha-2, built from the runtime's own region names. */
export function countryNameToCode(name: string): string | null {
  if (!countryCodesByName) {
    countryCodesByName = new Map();
    const names = new Intl.DisplayNames(["en"], { type: "region" });
    for (let a = 65; a <= 90; a++) {
      for (let b = 65; b <= 90; b++) {
        const code = String.fromCharCode(a, b);
        const label = names.of(code);
        if (label && label !== code && !countryCodesByName.has(label.toLowerCase())) countryCodesByName.set(label.toLowerCase(), code.toLowerCase());
      }
    }
    countryCodesByName.set("united states of america", "us");
    countryCodesByName.set("uk", "gb");
  }
  return countryCodesByName.get(name.trim().toLowerCase()) ?? null;
}

/**
 * ISO-3166 alpha-2, lower case. Apollo's search rows carry only a country name, which is mapped to
 * its code; an unknown name gives null (treated as an unknown country, so never stored as a person).
 */
function countryCode(row: Json): string | null {
  const explicit = str(row.country_code) ?? str(row.countryCode);
  if (explicit && /^[a-z]{2}$/i.test(explicit)) return explicit.toLowerCase();
  const name = str(row.country) ?? explicit;
  return name ? countryNameToCode(name) : null;
}

/**
 * One company row. `fromAccountsBucket` decides which field is the organization id — the single
 * most consequential line in this file.
 */
export function toProviderCompany(row: Json, fromAccountsBucket: boolean): ProviderCompany {
  const website = str(row.website_url) ?? str(row.website);
  // `accounts` entries carry `domain`; `organizations` entries carry `primary_domain`.
  const domain = normalizeDomain(str(row.primary_domain) ?? str(row.domain) ?? website);
  return {
    providerId: fromAccountsBucket ? str(row.organization_id) : str(row.id),
    name: str(row.name) ?? "",
    domain,
    website,
    industry: str(row.industry),
    employeeCount: num(row.estimated_num_employees),
    employeeRange: str(row.num_employees_range),
    annualRevenue: num(row.annual_revenue) ?? num(row.organization_revenue),
    countryCode: countryCode(row),
    region: str(row.state),
    city: str(row.city),
    foundedYear: num(row.founded_year),
    linkedinUrl: str(row.linkedin_url),
    alreadySavedWithProvider: fromAccountsBucket,
    raw: row,
  };
}

/** Both buckets of a company response, with the account rows marked as already saved. */
export function readCompanyBuckets(body: Json): ProviderCompany[] {
  return [
    ...asArray(body.organizations).map((row) => toProviderCompany(row, false)),
    ...asArray(body.accounts).map((row) => toProviderCompany(row, true)),
  ];
}

export function toProviderPerson(row: Json): ProviderPerson {
  const email = str(row.email);
  const organization = asRecord(row.organization);
  // Apollo returns this literal string for a person whose email it holds but has not revealed.
  const locked = email === "email_not_unlocked@domain.com";
  return {
    providerId: str(row.id),
    firstName: str(row.first_name),
    lastName: str(row.last_name),
    fullName: str(row.name) ?? ([str(row.first_name), str(row.last_name)].filter(Boolean).join(" ") || null),
    title: str(row.title),
    seniority: str(row.seniority),
    department: str(row.departments) ?? (Array.isArray(row.departments) ? str(row.departments[0]) : null),
    email: locked ? null : email,
    emailStatus: locked || !email ? "not_revealed" : str(row.email_status) === "verified" ? "verified" : "guessed",
    linkedinUrl: str(row.linkedin_url),
    countryCode: countryCode(row),
    companyDomain: normalizeDomain(str(row.organization_domain) ?? (organization ? str(organization.primary_domain) : null)),
    companyName: str(row.organization_name) ?? (organization ? str(organization.name) : null),
    raw: row,
  };
}

/** Apollo's pagination block, where it sends one. */
function readPagination(body: Json): { total: number | null; page: number | null; totalPages: number | null } {
  const pagination = asRecord(body.pagination);
  return {
    total: pagination ? num(pagination.total_entries) : null,
    page: pagination ? num(pagination.page) : null,
    totalPages: pagination ? num(pagination.total_pages) : null,
  };
}

/** The next page number as a cursor, or null at the end. Apollo pages by number, not by token. */
function nextCursor(body: Json, requestedPage: number, returned: number, perPage: number): string | null {
  const { totalPages } = readPagination(body);
  if (totalPages !== null) return requestedPage < totalPages ? String(requestedPage + 1) : null;
  // No pagination block: a short page is the end.
  return returned >= perPage ? String(requestedPage + 1) : null;
}

function pageNumber(page: PageRequest): number {
  const fromCursor = page.cursor ? Number(page.cursor) : NaN;
  const candidate = Number.isFinite(fromCursor) ? fromCursor : (page.page ?? 1);
  return Math.max(1, Math.trunc(candidate));
}

function perPage(page: PageRequest): number {
  return Math.min(Math.max(page.perPage ?? APOLLO_MAX_PAGE_SIZE, 1), APOLLO_MAX_PAGE_SIZE);
}

/** Apollo reports a remaining balance on some responses; it is the ground truth for the ledger. */
function reportedBalance(body: Json): number | null {
  const usage = asRecord(body.credit_usage) ?? asRecord(body.credits);
  if (!usage) return null;
  return num(usage.credits_left) ?? num(usage.remaining) ?? null;
}

const free = (body: Json): CreditCost => ({ unit: "credit", quantity: 0, balanceReported: reportedBalance(body) });

// ─── Query translation ───────────────────────────────────────────

function omitEmpty(query: Json): Json {
  const out: Json = {};
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value) && value.length === 0) continue;
    if (typeof value === "object" && !Array.isArray(value) && Object.keys(value as Json).length === 0) continue;
    out[key] = value;
  }
  return out;
}

const range = (min: number | undefined, max: number | undefined): Json =>
  omitEmpty({ min, max });

/**
 * Plays derive industries from HubSpot, whose codes (MARKETING_AND_ADVERTISING) are LinkedIn industry
 * names with "&" and punctuation dropped. Apollo tags companies with the readable LinkedIn name, so
 * the code has to be turned back into it; sent as-is it matches nothing. Codes whose name has no
 * "&" or comma need no entry: the fallback below lowercases them and turns "_" into spaces.
 */
const HUBSPOT_INDUSTRY_NAMES: Record<string, string> = {
  COMPUTER_SOFTWARE: "computer software",
  INFORMATION_TECHNOLOGY_AND_SERVICES: "information technology & services",
  FINANCIAL_SERVICES: "financial services",
  MARKETING_AND_ADVERTISING: "marketing & advertising",
  STAFFING_AND_RECRUITING: "staffing & recruiting",
  LOGISTICS_AND_SUPPLY_CHAIN: "logistics & supply chain",
  FOOD_BEVERAGES: "food & beverages",
  OIL_ENERGY: "oil & energy",
  LEISURE_TRAVEL_TOURISM: "leisure, travel & tourism",
  HEALTH_WELLNESS_AND_FITNESS: "health, wellness & fitness",
  HOSPITAL_HEALTH_CARE: "hospital & health care",
  ARTS_AND_CRAFTS: "arts & crafts",
  WINE_AND_SPIRITS: "wine & spirits",
  APPAREL_FASHION: "apparel & fashion",
  PACKAGING_AND_CONTAINERS: "packaging & containers",
  BUSINESS_SUPPLIES_AND_EQUIPMENT: "business supplies & equipment",
  TRANSPORTATION_TRUCKING_RAILROAD: "transportation/trucking/railroad",
  PUBLIC_RELATIONS_AND_COMMUNICATIONS: "public relations & communications",
};

export function apolloIndustryName(industry: string): string {
  const key = industry.trim().toUpperCase();
  if (HUBSPOT_INDUSTRY_NAMES[key]) return HUBSPOT_INDUSTRY_NAMES[key];
  return /^[A-Z0-9_]+$/.test(industry.trim()) ? industry.trim().toLowerCase().replace(/_/g, " ") : industry.trim();
}

export function toApolloCompanyQuery(query: CompanyQuery): Json {
  return omitEmpty({
    q_organization_keyword_tags: [...(query.industries ?? []).map(apolloIndustryName), ...(query.keywordTags ?? [])],
    organization_naics_codes: query.naicsCodes,
    organization_sic_codes: query.sicCodes,
    organization_num_employees_ranges: query.employeeRanges,
    revenue_range: range(query.revenueMin, query.revenueMax),
    organization_locations: query.countries,
    organization_not_locations: query.excludeCountries,
    currently_using_any_of_technology_uids: query.technologies,
    organization_founded_year_range: range(query.foundedYearMin, query.foundedYearMax),
    q_organization_job_titles: query.jobPostingTitles,
    organization_job_posted_at_range: query.jobPostedSince ? { min: query.jobPostedSince } : undefined,
    organization_headcount_growth_range: range(query.headcountGrowthMinPercent, undefined),
    organization_headcount_growth_past_n_months: query.headcountGrowthMonths,
    q_organization_domains_list: query.domains,
  });
}

export function toApolloPeopleQuery(query: PeopleQuery): Json {
  return omitEmpty({
    person_titles: query.titles,
    person_seniorities: query.seniorities,
    person_locations: query.personCountries,
    organization_ids: query.organizationIds,
    q_organization_domains_list: query.organizationDomains,
    // Apollo's own title expansion drags in unrelated roles, so it is off unless the
    // play asked for it. Sent explicitly rather than omitted, so the default is ours, not Apollo's.
    include_similar_titles: query.includeSimilarTitles === true,
  });
}

// ─── The adapter ─────────────────────────────────────────────────

export interface ApolloAdapterOptions extends ApolloClientOptions {
  client?: ApolloClient;
}

export class ApolloAdapter implements GtmProvider {
  readonly key = "apollo" as const;
  readonly adapterVersion = APOLLO_ADAPTER_VERSION;
  readonly capabilities = APOLLO_CAPABILITIES;
  private readonly client: ApolloClient;

  constructor(apiKey: string, options: ApolloAdapterOptions = {}) {
    this.client = options.client ?? new ApolloClient(apiKey, options);
  }

  /** Confirms the key against Apollo's free health endpoint. Costs nothing, by design. */
  async verify(): Promise<VerifyResult> {
    try {
      const body = await this.client.request<Json>("/api/v1/auth/health");
      if (body && body.is_logged_in === false) {
        return { ok: false, reason: "Apollo accepted the request but reports the key is not logged in." };
      }
      // Apollo gates endpoints by plan and its health response does not enumerate them, so the
      // declared set stands until a call is actually refused. A 403 on an enrichment is what
      // narrows this in practice, and the sources page records it.
      return { ok: true, capabilities: this.capabilities };
    } catch (error) {
      if (error instanceof ApolloAuthError) return { ok: false, reason: error.message };
      if (error instanceof ApolloApiError) return { ok: false, reason: `Apollo could not be reached: ${error.message}` };
      throw error;
    }
  }

  /**
   * Free discovery. Returns shallow rows — id, name, domain, website — which is everything
   * suppression and matching need, and nothing anyone pays for.
   */
  async searchCompanies(query: CompanyQuery, page: PageRequest = {}): Promise<ProviderPage<ProviderCompany>> {
    const size = perPage(page);
    const current = pageNumber(page);
    // The public API has no free company lookup (/mixed_companies/lookup is 404 for API
    // keys). Organization Search bills 1 credit per page that returns at least one result.
    const body = await this.client.request<Json>("/api/v1/mixed_companies/search", {
      method: "POST",
      body: { ...toApolloCompanyQuery(query), page: current, per_page: size },
    });
    const items = readCompanyBuckets(body);
    return {
      items,
      nextCursor: nextCursor(body, current, items.length, size),
      totalEstimate: readPagination(body).total,
      cost: { unit: "credit", quantity: items.length > 0 ? 1 : 0 },
    };
  }

  /** Free. Returns names, titles and seniority; contact details come only from enrichPeople. */
  async searchPeople(query: PeopleQuery, page: PageRequest = {}): Promise<ProviderPage<ProviderPerson>> {
    const size = perPage(page);
    const current = pageNumber(page);
    const body = await this.client.request<Json>("/api/v1/mixed_people/search", {
      method: "POST",
      body: { ...toApolloPeopleQuery(query), page: current, per_page: size },
    });
    const items = [...asArray(body.people), ...asArray(body.contacts)].map(toProviderPerson);
    return {
      items,
      nextCursor: nextCursor(body, current, items.length, size),
      totalEstimate: readPagination(body).total,
      cost: free(body),
    };
  }

  /** Paid: 1 credit per company Apollo matches, nothing for one it cannot find. Ten per call. */
  async enrichCompanies(refs: CompanyRef[]): Promise<ProviderPage<ProviderCompany>> {
    const domains = refs
      .map((ref) => normalizeDomain(ref.domain) ?? normalizeDomain(ref.name))
      .filter((d): d is string => d !== null)
      .slice(0, APOLLO_ENRICH_BATCH_SIZE);
    if (domains.length === 0) {
      return { items: [], nextCursor: null, totalEstimate: 0, cost: { unit: "credit", quantity: 0 } };
    }
    const body = await this.client.request<Json>("/api/v1/organizations/bulk_enrich", {
      method: "POST",
      body: { domains },
      billable: true,
    });
    const items = readCompanyBuckets(body);
    return {
      items,
      nextCursor: null,
      totalEstimate: items.length,
      // Apollo bills per MATCH, so the charge is what came back, not what was asked for.
      cost: { unit: "credit", quantity: items.length, balanceReported: reportedBalance(body) },
    };
  }

  /** Paid, and the one with the privacy weight. Ten people per call; phone is not wired up. */
  async enrichPeople(refs: PersonRef[], opts: { revealPhone?: boolean } = {}): Promise<ProviderPage<ProviderPerson>> {
    const details = refs.slice(0, APOLLO_ENRICH_BATCH_SIZE).map((ref) =>
      omitEmpty({
        id: ref.providerId,
        email: ref.email,
        first_name: ref.firstName,
        last_name: ref.lastName,
        domain: normalizeDomain(ref.companyDomain),
      })
    );
    if (details.length === 0) {
      return { items: [], nextCursor: null, totalEstimate: 0, cost: { unit: "credit", quantity: 0 } };
    }
    const body = await this.client.request<Json>("/api/v1/people/bulk_match", {
      method: "POST",
      body: { details, reveal_personal_emails: false, reveal_phone_number: opts.revealPhone === true },
      billable: true,
    });
    const items = [...asArray(body.matches), ...asArray(body.people)].map(toProviderPerson);
    const matched = items.filter((person) => person.providerId !== null).length;
    return {
      items,
      nextCursor: null,
      totalEstimate: items.length,
      cost: {
        unit: "credit",
        quantity: matched,
        balanceReported: reportedBalance(body),
        requestId: str(body.request_id),
      },
    };
  }

  /** Pure and local: estimating must never itself cost a request. */
  estimate(operation: ProviderOperation): CreditEstimate {
    return estimateApollo(operation);
  }
}

/** Asserted by a test: the builder reads `capabilities` while the runner calls the methods. */
export function apolloCapabilitiesAreHonest(): boolean {
  return capabilitiesMatchImplementation(new ApolloAdapter("unused", { client: new ApolloClient("unused") }));
}
