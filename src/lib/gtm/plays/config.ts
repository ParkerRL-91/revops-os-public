/**
 * What a play actually is, once saved.
 *
 * Until now the config was a bare `jsonb` column and every writer invented its own shape. That
 * works right up to the moment a run has to read one back — and a run that misreads a play's
 * suppression policy prospects a customer, which is the worst thing this feature can do.
 *
 * So the shape lives here, in one place, with a parser that is deliberately forgiving about what
 * it accepts and strict about what it returns. A play saved by an older build, or hand-edited in
 * the database, parses into a complete config with the safe defaults filled in rather than
 * throwing or — far worse — leaving `suppressCustomers` undefined and letting a falsy check
 * decide a customer is fair game.
 *
 * Every default here errs towards spending less and contacting fewer people.
 */
import type { CompanyQuery, PeopleQuery } from "@/lib/gtm/providers/types";
import { DEFAULT_SUPPRESSION_POLICY, type SuppressionPolicy } from "@/lib/gtm/suppression";
import type { SeedTerm } from "./seed";

/** What a run is allowed to pay for, per accepted account. */
export interface EnrichmentPlan {
  /** Full company detail. One credit per matched company. */
  enrichCompanies: boolean;
  /** 0 means no people are fetched at all, and the play is an account list. */
  peoplePerAccount: number;
  /**
   * Work email addresses. Billable, and the step that turns a company list into personal data
   * about named strangers.
   */
  revealEmails: boolean;
  /** Direct dials. The most expensive reveal and the one most often not needed. */
  revealPhones: boolean;
}

/** What leaves the system, and under what note. */
export interface OutputPlan {
  /** A ceiling on discovery, so a broad audience cannot quietly become a 50,000-row run. */
  maxAccounts: number;
  /** Columns in the CSV export, in order. */
  columns: string[];
}

export interface PlayConfig {
  /** `lookalike` when derived from won deals, `manual` when hand-built. */
  origin: "lookalike" | "manual";
  /** The deals the author named. Kept even after they vanish from HubSpot. */
  seedDealIds: string[];
  /** The companies those deals resolved to. What a later run suppresses against. */
  seedCompanyIds: string[];
  company: CompanyQuery;
  people: PeopleQuery;
  suppression: SuppressionPolicy;
  enrichment: EnrichmentPlan;
  output: OutputPlan;
  /** The evidence behind each derived filter, frozen at save time. */
  terms: SeedTerm[];
}

/**
 * The columns an export carries when nobody chose. Deliberately company-level: a default that
 * included an email address would make every play personal data by accident.
 */
export const DEFAULT_OUTPUT_COLUMNS: readonly string[] = [
  "accountName",
  "domain",
  "country",
  "industry",
  "employeeRange",
  "suppressionReason",
  "lawfulBasisNote",
];

/** A hard ceiling independent of what anyone types. Apollo pages are billed per page. */
export const MAX_ACCOUNTS_CEILING = 2_000;
export const DEFAULT_MAX_ACCOUNTS = 200;
/** Above this, a single run holds details on a lot of strangers at once. */
export const MAX_PEOPLE_PER_ACCOUNT = 10;

export const DEFAULT_ENRICHMENT: EnrichmentPlan = {
  enrichCompanies: true,
  peoplePerAccount: 2,
  revealEmails: true,
  // Off by default. A direct dial is the reveal people most often buy and least often use.
  revealPhones: false,
};

export const DEFAULT_PLAY_CONFIG: PlayConfig = {
  origin: "manual",
  seedDealIds: [],
  seedCompanyIds: [],
  company: {},
  people: {},
  suppression: DEFAULT_SUPPRESSION_POLICY,
  enrichment: DEFAULT_ENRICHMENT,
  output: { maxAccounts: DEFAULT_MAX_ACCOUNTS, columns: [...DEFAULT_OUTPUT_COLUMNS] },
  terms: [],
};

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function stringArray(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v.filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.trim());
  return out.length > 0 ? [...new Set(out)] : undefined;
}

function boundedInt(v: unknown, fallback: number, min: number, max: number): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function bool(v: unknown, fallback: boolean): boolean {
  return typeof v === "boolean" ? v : fallback;
}

function parseCompanyQuery(raw: unknown): CompanyQuery {
  if (!isObject(raw)) return {};
  const q: CompanyQuery = {};
  const industries = stringArray(raw.industries);
  if (industries) q.industries = industries;
  const countries = stringArray(raw.countries);
  if (countries) q.countries = countries;
  const excludeCountries = stringArray(raw.excludeCountries);
  if (excludeCountries) q.excludeCountries = excludeCountries;
  const employeeRanges = stringArray(raw.employeeRanges);
  if (employeeRanges) q.employeeRanges = employeeRanges;
  const keywordTags = stringArray(raw.keywordTags);
  if (keywordTags) q.keywordTags = keywordTags;
  const domains = stringArray(raw.domains);
  if (domains) q.domains = domains;
  return q;
}

function parsePeopleQuery(raw: unknown): PeopleQuery {
  if (!isObject(raw)) return {};
  const q: PeopleQuery = {};
  const titles = stringArray(raw.titles);
  if (titles) q.titles = titles;
  const seniorities = stringArray(raw.seniorities);
  if (seniorities) q.seniorities = seniorities;
  const personCountries = stringArray(raw.personCountries);
  if (personCountries) q.personCountries = personCountries;
  // Default false rather than inherited: provider-side title expansion drags in unrelated
  // roles, and a play that silently widened its own targeting would be hard to notice.
  q.includeSimilarTitles = bool(raw.includeSimilarTitles, false);
  return q;
}

function parseSuppression(raw: unknown): SuppressionPolicy {
  if (!isObject(raw)) return { ...DEFAULT_SUPPRESSION_POLICY };
  const d = DEFAULT_SUPPRESSION_POLICY;
  const ambiguous = raw.ambiguousMatchPolicy;
  return {
    suppressCustomers: bool(raw.suppressCustomers, d.suppressCustomers),
    suppressOpenDeals: bool(raw.suppressOpenDeals, d.suppressOpenDeals),
    suppressRecentLossDays: boundedInt(raw.suppressRecentLossDays, d.suppressRecentLossDays, 0, 3_650),
    suppressAnyExistingCompany: bool(raw.suppressAnyExistingCompany, d.suppressAnyExistingCompany),
    suppressOtherOwnerAccounts: bool(raw.suppressOtherOwnerAccounts, d.suppressOtherOwnerAccounts),
    suppressRecentlySurfacedDays: boundedInt(raw.suppressRecentlySurfacedDays, d.suppressRecentlySurfacedDays, 0, 3_650),
    ambiguousMatchPolicy:
      ambiguous === "review" || ambiguous === "suppress" || ambiguous === "include"
        ? ambiguous
        : d.ambiguousMatchPolicy,
  };
}

function parseEnrichment(raw: unknown): EnrichmentPlan {
  if (!isObject(raw)) return { ...DEFAULT_ENRICHMENT };
  const d = DEFAULT_ENRICHMENT;
  const peoplePerAccount = boundedInt(raw.peoplePerAccount, d.peoplePerAccount, 0, MAX_PEOPLE_PER_ACCOUNT);
  return {
    enrichCompanies: bool(raw.enrichCompanies, d.enrichCompanies),
    peoplePerAccount,
    // Revealing nobody's email is the only coherent reading of "fetch no people", and the
    // alternative is a play that pays for reveals it can never use.
    revealEmails: peoplePerAccount === 0 ? false : bool(raw.revealEmails, d.revealEmails),
    revealPhones: peoplePerAccount === 0 ? false : bool(raw.revealPhones, d.revealPhones),
  };
}

function parseOutput(raw: unknown): OutputPlan {
  const o = isObject(raw) ? raw : {};
  return {
    maxAccounts: boundedInt(o.maxAccounts, DEFAULT_MAX_ACCOUNTS, 1, MAX_ACCOUNTS_CEILING),
    columns: stringArray(o.columns) ?? [...DEFAULT_OUTPUT_COLUMNS],
  };
}

function parseTerms(raw: unknown): SeedTerm[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((t): t is SeedTerm => isObject(t) && typeof t.field === "string" && typeof t.value === "string");
}

/**
 * Reads whatever is in the column and returns a complete config.
 *
 * Never throws. A play that cannot be parsed is a play that cannot be run, and a run that cannot
 * start is a worse failure than one that starts with conservative defaults and says so on screen.
 */
export function parsePlayConfig(raw: unknown): PlayConfig {
  const c = isObject(raw) ? raw : {};
  return {
    origin: c.origin === "lookalike" ? "lookalike" : "manual",
    seedDealIds: stringArray(c.seedDealIds) ?? [],
    seedCompanyIds: stringArray(c.seedCompanyIds) ?? [],
    company: parseCompanyQuery(c.company),
    people: parsePeopleQuery(c.people),
    suppression: parseSuppression(c.suppression),
    enrichment: parseEnrichment(c.enrichment),
    output: parseOutput(c.output),
    terms: parseTerms(c.terms),
  };
}

/**
 * The credit-bearing operations a run of this play would perform, per accepted account.
 *
 * Not an estimate in credits — that is the provider's job, and `costs.ts` is explicit about which
 * of its rates are still assumptions. This is the honest list of what gets charged, so the
 * builder can show it before anyone saves.
 */
export function billableSteps(plan: EnrichmentPlan): string[] {
  const steps: string[] = [];
  if (plan.enrichCompanies) steps.push("Company detail");
  if (plan.peoplePerAccount <= 0) return steps;
  steps.push(`Up to ${plan.peoplePerAccount} ${plan.peoplePerAccount === 1 ? "person" : "people"}`);
  // The same invariant the parser enforces, applied here too: a reveal on nobody is not a
  // charge, and a screen that listed it would be telling the reader something untrue.
  if (plan.revealEmails) steps.push("Work email");
  if (plan.revealPhones) steps.push("Direct dial");
  return steps;
}

/**
 * Job titles typed into the play builder: comma- or newline-separated, trimmed, de-duplicated.
 * Undefined when nothing is left, so the stored people query falls back to its default.
 */
export function parseTitles(input: string): string[] | undefined {
  const titles = [...new Set(input.split(/[,\n]/).map((t) => t.trim()).filter(Boolean))];
  return titles.length > 0 ? titles : undefined;
}
