/**
 * Matching a discovered company against the HubSpot mirror.
 *
 * The question is only ever "do we already know this company, and what is our relationship
 * with it" — the answer feeds suppression, which runs before any paid provider call.
 *
 * Scale note, and why there is no index migration here: this loads the org's companies once per
 * run and matches in memory. At a typical portal (a few thousand companies, a few dozen without
 * a domain) that is one query of a few megabytes and exact matching with no SQL gymnastics. Above
 * COMPANY_INDEX_MAX_ROWS the load is refused rather than silently truncated, because a partial
 * index would produce false "no match" results — which is how you cold-email a customer. The
 * expression-index-plus-candidate-query approach is the fix at that point.
 */
import { client } from "@/lib/db";
import { sqlBoolean, sqlText, sqlTimestamp } from "@/lib/recipes/engine";
import {
  accountIdentity,
  isSharedDomain,
  normalizeName,
  registrableDomain,
  type AccountIdentity,
} from "./normalize";
import type { MatchState } from "../suppression";

/** Stamped on every match and every run decision; a tier change bumps it. */
export const MATCHER_VERSION = "1";

/** Refuse rather than truncate: a partial index yields false "no match", the dangerous direction. */
export const COMPANY_INDEX_MAX_ROWS = 50_000;

/**
 * Character-bigram similarity for the last tier. Below this, nothing is claimed.
 *
 * The tier produces `ambiguous`, which a human reads — never a suppression — so it is tuned to
 * catch the spelling variants that would otherwise let a customer through as "new": "Centre" for
 * "Center", "Organisation" for "Organization", a dropped possessive. 0.85 over bigrams is roughly "the
 * same string with one word's worth of difference".
 */
export const FUZZY_NAME_THRESHOLD = 0.85;

/** Fuzzy scoring is blocked on shared tokens; this bounds the worst case for a generic name. */
export const FUZZY_MAX_CANDIDATES = 400;

export type MatchMethod =
  | "domain"
  | "website_domain"
  | "shared_domain_and_name"
  | "contact_email_domain"
  | "name_and_country"
  | "name_fuzzy";

export interface CompanyRecord {
  hubspotId: string;
  domainKey: string | null;
  websiteDomainKey: string | null;
  name: string;
  nameKey: string;
  countryCode: string | null;
  lifecycleStage: string | null;
  ownerHubspotId: string | null;
}

export interface CompanyDealState {
  isCustomer: boolean;
  hasOpenDeal: boolean;
  openDealIds: string[];
  lastClosedLostAt: string | null;
}

export interface CompanyIndex {
  byDomain: Map<string, CompanyRecord[]>;
  byName: Map<string, CompanyRecord[]>;
  /** Registrable domain of any contact's email → the company it is associated with. */
  byContactEmailDomain: Map<string, CompanyRecord[]>;
  /** Name token → companies using it, and first four letters → companies, both for fuzzy blocking. */
  byNameToken: Map<string, CompanyRecord[]>;
  byNamePrefix: Map<string, CompanyRecord[]>;
  dealState: Map<string, CompanyDealState>;
  records: CompanyRecord[];
  /** Mirror freshness, carried into every decision as an honest caveat. */
  dataSyncedAt: string | null;
}

const prop = (name: string) => `(properties->>'${name}')`;

const COMPANIES_SQL = `
  SELECT
    hubspot_id,
    ${sqlText(prop("domain"))}            AS domain,
    ${sqlText(prop("website"))}           AS website,
    ${sqlText(prop("name"))}              AS name,
    ${sqlText(prop("country"))}           AS country,
    ${sqlText(prop("lifecyclestage"))}    AS lifecyclestage,
    ${sqlText(prop("hubspot_owner_id"))}  AS owner_id
  FROM crm_objects
  WHERE org_id = $1::uuid AND object_type = 'companies'
  LIMIT $2::int`;

/** Deals with the companies they belong to, so a company's commercial state is one pass. */
const DEALS_SQL = `
  SELECT
    hubspot_id,
    ${sqlBoolean(prop("hs_is_closed"))}      AS is_closed,
    ${sqlBoolean(prop("hs_is_closed_won"))}  AS is_won,
    to_char(${sqlTimestamp(prop("closedate"))} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS closedate,
    associations->'companies'                AS company_ids
  FROM crm_objects
  WHERE org_id = $1::uuid AND object_type = 'deals'`;

/** Contacts carry an email and a primary company, which bridges an unknown domain to a company. */
const CONTACTS_SQL = `
  SELECT
    ${sqlText(prop("email"))}                AS email,
    -- RevOps OS's sync keeps the contact-company link in associations, not in the
    -- associatedcompanyid property (most synced contacts do not carry it), so fall back to the
    -- first associated company.
    COALESCE(${sqlText(prop("associatedcompanyid"))}, associations->'companies'->>0) AS company_id
  FROM crm_objects
  WHERE org_id = $1::uuid AND object_type = 'contacts'
    AND ${sqlText(prop("email"))} IS NOT NULL`;

const SYNC_SQL = `
  SELECT to_char(min(last_sync_completed), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS synced
  FROM sync_cursors WHERE org_id = $1::uuid`;

function push<T>(map: Map<string, T[]>, key: string | null, value: T): void {
  if (!key) return;
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

export class CompanyIndexTooLargeError extends Error {
  constructor(readonly rows: number) {
    super(
      `This organization has at least ${rows} companies, more than the in-memory matcher handles ` +
        `(${COMPANY_INDEX_MAX_ROWS}). Matching was refused rather than run against a partial index, ` +
        `which would report existing customers as new.`
    );
    this.name = "CompanyIndexTooLargeError";
  }
}

/** Loads the org's companies, their deal state and their contacts' email domains, in three queries. */
export async function loadCompanyIndex(orgId: string, sql: typeof client = client): Promise<CompanyIndex> {
  const [companyRows, dealRows, contactRows, syncRows] = await Promise.all([
    sql.unsafe(COMPANIES_SQL, [orgId, COMPANY_INDEX_MAX_ROWS + 1]),
    sql.unsafe(DEALS_SQL, [orgId]),
    sql.unsafe(CONTACTS_SQL, [orgId]),
    sql.unsafe(SYNC_SQL, [orgId]),
  ]);

  if (companyRows.length > COMPANY_INDEX_MAX_ROWS) throw new CompanyIndexTooLargeError(companyRows.length);

  const records: CompanyRecord[] = [];
  const byId = new Map<string, CompanyRecord>();
  const byDomain = new Map<string, CompanyRecord[]>();
  const byName = new Map<string, CompanyRecord[]>();
  const byNameToken = new Map<string, CompanyRecord[]>();
  const byNamePrefix = new Map<string, CompanyRecord[]>();

  for (const row of companyRows) {
    const name = (row.name as string | null) ?? "";
    const record: CompanyRecord = {
      hubspotId: String(row.hubspot_id),
      domainKey: registrableDomain(row.domain),
      websiteDomainKey: registrableDomain(row.website),
      name,
      nameKey: normalizeName(name),
      countryCode: typeof row.country === "string" ? row.country.trim().toLowerCase() || null : null,
      lifecycleStage: (row.lifecyclestage as string | null) ?? null,
      ownerHubspotId: (row.owner_id as string | null) ?? null,
    };
    records.push(record);
    byId.set(record.hubspotId, record);
    push(byDomain, record.domainKey, record);
    if (record.websiteDomainKey && record.websiteDomainKey !== record.domainKey) {
      push(byDomain, record.websiteDomainKey, record);
    }
    push(byName, record.nameKey || null, record);
    for (const token of new Set(record.nameKey.split("-").filter(Boolean))) push(byNameToken, token, record);
    push(byNamePrefix, namePrefix(record.nameKey), record);
  }

  const dealState = new Map<string, CompanyDealState>();
  const stateFor = (companyId: string): CompanyDealState => {
    let state = dealState.get(companyId);
    if (!state) {
      state = { isCustomer: false, hasOpenDeal: false, openDealIds: [], lastClosedLostAt: null };
      dealState.set(companyId, state);
    }
    return state;
  };

  for (const row of dealRows) {
    const companyIds = Array.isArray(row.company_ids) ? (row.company_ids as unknown[]) : [];
    const isClosed = row.is_closed === true;
    const isWon = row.is_won === true;
    const closedate = (row.closedate as string | null) ?? null;
    for (const raw of companyIds) {
      const companyId = String(raw);
      if (!byId.has(companyId)) continue;
      const state = stateFor(companyId);
      if (!isClosed) {
        state.hasOpenDeal = true;
        state.openDealIds.push(String(row.hubspot_id));
      } else if (isWon) {
        state.isCustomer = true;
      } else if (closedate && (!state.lastClosedLostAt || closedate > state.lastClosedLostAt)) {
        state.lastClosedLostAt = closedate;
      }
    }
  }

  // A company HubSpot marks as a customer counts, even with no won deal recorded in the mirror.
  for (const record of records) {
    if ((record.lifecycleStage ?? "").toLowerCase() === "customer") stateFor(record.hubspotId).isCustomer = true;
  }

  const byContactEmailDomain = new Map<string, CompanyRecord[]>();
  for (const row of contactRows) {
    const companyId = row.company_id as string | null;
    const email = row.email as string | null;
    if (!companyId || !email) continue;
    const record = byId.get(String(companyId));
    if (!record) continue;
    const domain = registrableDomain(email.slice(email.lastIndexOf("@") + 1));
    // A shared host says nothing about which company a contact belongs to. Indexing one here
    // would let a discovered company on gmail.com resolve to whichever account happened to have
    // a contact — a confident match on no evidence at all.
    if (domain && !isSharedDomain(domain)) push(byContactEmailDomain, domain, record);
  }

  return {
    byDomain,
    byName,
    byContactEmailDomain,
    byNameToken,
    byNamePrefix,
    dealState,
    records,
    dataSyncedAt: (syncRows[0]?.synced as string | null) ?? null,
  };
}

/** First four letters of a name, ignoring word boundaries: the fuzzy block for a one-word name. */
function namePrefix(nameKey: string): string {
  return nameKey.replace(/-/g, "").slice(0, 4);
}

function bigrams(nameKey: string): string[] {
  const s = nameKey.replace(/-/g, "");
  const out: string[] = [];
  for (let i = 0; i + 1 < s.length; i++) out.push(s.slice(i, i + 2));
  return out;
}

/**
 * Sørensen–Dice over character bigrams.
 *
 * Deliberately not a token-set measure: the misses that matter here are inside a word
 * ("Organisation" / "Organization", "Centre" / "Center"), and a token measure scores those the same as
 * two unrelated words — 0.33 for a two-word name, which is indistinguishable from noise.
 */
export function nameSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const left = bigrams(a);
  const right = bigrams(b);
  if (left.length === 0 || right.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const gram of left) counts.set(gram, (counts.get(gram) ?? 0) + 1);
  let shared = 0;
  for (const gram of right) {
    const remaining = counts.get(gram);
    if (remaining) {
      shared++;
      counts.set(gram, remaining - 1);
    }
  }
  return (2 * shared) / (left.length + right.length);
}

/**
 * The records worth scoring: those sharing a name token, or the first four letters for a one-word
 * name. Scoring all 3,800 companies per discovered account would work, but it scales with the
 * portal and this does not.
 */
function fuzzyCandidates(nameKey: string, index: CompanyIndex): CompanyRecord[] {
  const tokens = [...new Set(nameKey.split("-").filter(Boolean))];
  // Rarest first: a name's distinctive word is the one worth blocking on, and the cap below then
  // falls on "group" rather than on the word that would have found the match.
  tokens.sort((a, b) => (index.byNameToken.get(a)?.length ?? 0) - (index.byNameToken.get(b)?.length ?? 0));
  const picked: CompanyRecord[] = [];
  const seen = new Set<string>();
  const add = (records: CompanyRecord[] | undefined) => {
    for (const record of records ?? []) {
      if (seen.has(record.hubspotId)) continue;
      seen.add(record.hubspotId);
      picked.push(record);
    }
  };
  add(index.byNamePrefix.get(namePrefix(nameKey)));
  for (const token of tokens) {
    if (picked.length >= FUZZY_MAX_CANDIDATES) break;
    add(index.byNameToken.get(token));
  }
  return picked;
}

function unique(records: CompanyRecord[]): CompanyRecord[] {
  const seen = new Set<string>();
  return records.filter((r) => (seen.has(r.hubspotId) ? false : (seen.add(r.hubspotId), true)));
}

function state(index: CompanyIndex, hubspotId: string): CompanyDealState {
  return index.dealState.get(hubspotId) ?? { isCustomer: false, hasOpenDeal: false, openDealIds: [], lastClosedLostAt: null };
}

function resolved(record: CompanyRecord, method: MatchMethod, confidence: "high" | "medium" | "low", identity: AccountIdentity): MatchState {
  return {
    matchStatus: "matched",
    hubspotCompanyId: record.hubspotId,
    matchMethod: method,
    confidence,
    candidateIds: [],
    isCustomer: false,
    hasOpenDeal: false,
    openDealIds: [],
    lastClosedLostAt: null,
    ownerHubspotId: record.ownerHubspotId,
    comparedDomain: identity.domainKey,
    comparedName: identity.nameKey,
  };
}

/**
 * One discovered company against the index. Tiers are tried in order and the first hit wins;
 * each records how it was reached so a decision can be explained later.
 */
export function matchAccount(identity: AccountIdentity, index: CompanyIndex): MatchState {
  const base: MatchState = {
    matchStatus: "no_match",
    hubspotCompanyId: null,
    matchMethod: null,
    confidence: null,
    candidateIds: [],
    isCustomer: false,
    hasOpenDeal: false,
    openDealIds: [],
    lastClosedLostAt: null,
    ownerHubspotId: null,
    comparedDomain: identity.domainKey,
    comparedName: identity.nameKey,
  };

  // Identity rests on a provider id alone: never guess from a name.
  if (identity.reviewRequired) return { ...base, matchStatus: "review_required" };

  const withState = (m: MatchState): MatchState =>
    m.hubspotCompanyId ? { ...m, ...state(index, m.hubspotCompanyId) } : m;

  if (identity.domainKey) {
    const candidates = unique(index.byDomain.get(identity.domainKey) ?? []);

    if (candidates.length > 0 && !identity.domainIsShared) {
      // Tier 1/2: one owner per registrable domain. Several rows means HubSpot holds duplicates;
      // prefer the one whose name also agrees rather than picking arbitrarily.
      if (candidates.length === 1) {
        const method: MatchMethod = candidates[0].domainKey === identity.domainKey ? "domain" : "website_domain";
        return withState(resolved(candidates[0], method, "high", identity));
      }
      const byName = candidates.filter((c) => c.nameKey === identity.nameKey);
      if (byName.length === 1) return withState(resolved(byName[0], "domain", "high", identity));
      return {
        ...base,
        matchStatus: "ambiguous",
        candidateIds: candidates.map((c) => c.hubspotId),
        matchMethod: "domain",
        confidence: "low",
      };
    }

    if (candidates.length > 0 && identity.domainIsShared) {
      // Tier 3/4: a shared host, so the name is part of the identity.
      const byName = candidates.filter((c) => c.nameKey === identity.nameKey);
      if (byName.length === 1) return withState(resolved(byName[0], "shared_domain_and_name", "high", identity));
      return {
        ...base,
        matchStatus: "ambiguous",
        candidateIds: candidates.map((c) => c.hubspotId),
        matchMethod: "shared_domain_and_name",
        confidence: "low",
      };
    }

    // Tier 5: no company carries the domain, but one of its contacts' emails does.
    const viaContacts = unique(index.byContactEmailDomain.get(identity.domainKey) ?? []);
    if (viaContacts.length === 1) return withState(resolved(viaContacts[0], "contact_email_domain", "medium", identity));
    if (viaContacts.length > 1) {
      return {
        ...base,
        matchStatus: "ambiguous",
        candidateIds: viaContacts.map((c) => c.hubspotId),
        matchMethod: "contact_email_domain",
        confidence: "low",
      };
    }
  }

  if (!identity.nameKey) return base;

  // Tier 6: exact name, with the country as a tie-break and as a veto.
  const sameName = unique(index.byName.get(identity.nameKey) ?? []);
  if (sameName.length > 0) {
    const country = identity.entityKey.includes("|c:") ? identity.entityKey.split("|c:")[1] || null : null;
    const ambiguousOver = (records: CompanyRecord[]): MatchState => ({
      ...base,
      matchStatus: "ambiguous",
      candidateIds: records.map((c) => c.hubspotId),
      matchMethod: "name_and_country",
      confidence: "low",
    });

    if (!country) {
      // Nothing to check the name against, so one record is a medium-confidence match and
      // several are a question for a human.
      if (sameName.length === 1) return withState(resolved(sameName[0], "name_and_country", "medium", identity));
      return ambiguousOver(sameName);
    }

    const agrees = sameName.filter((c) => c.countryCode === country);
    if (agrees.length === 1) return withState(resolved(agrees[0], "name_and_country", "medium", identity));
    if (agrees.length > 1) return ambiguousOver(agrees);

    // The mirror often has no country at all; that is a weaker match, not a contradiction.
    const silent = sameName.filter((c) => !c.countryCode);
    if (silent.length === 1) return withState(resolved(silent[0], "name_and_country", "low", identity));
    if (silent.length > 1) return ambiguousOver(silent);

    // Same name, and every record states a different country. Matching would silently suppress a
    // real prospect that merely shares a name; ignoring it would cold-mail a customer whose
    // country field is simply wrong. Neither is ours to decide.
    return ambiguousOver(sameName);
  }

  // Tier 7: fuzzy name. Never auto-suppressed — it goes to a human.
  let best: { record: CompanyRecord; score: number } | null = null;
  for (const record of fuzzyCandidates(identity.nameKey, index)) {
    if (!record.nameKey) continue;
    const score = nameSimilarity(identity.nameKey, record.nameKey);
    if (score >= FUZZY_NAME_THRESHOLD && (!best || score > best.score)) best = { record, score };
  }
  if (best) {
    return {
      ...base,
      matchStatus: "ambiguous",
      candidateIds: [best.record.hubspotId],
      matchMethod: "name_fuzzy",
      confidence: "low",
    };
  }

  return base;
}

/** Convenience for a whole run: identities in, match states out, keyed by entity key. */
export function matchAccounts(
  identities: readonly AccountIdentity[],
  index: CompanyIndex
): Map<string, MatchState> {
  const out = new Map<string, MatchState>();
  for (const identity of identities) out.set(identity.entityKey, matchAccount(identity, index));
  return out;
}

/** Builds an identity from a provider company and matches it in one step. */
export function matchProviderCompany(
  // Accepts a ProviderCompany as the adapters actually produce it, nulls and all. Narrowing
  // this to `string` would push a cast onto every caller, which is how a null reaches
  // accountIdentity as the literal "null".
  company: {
    domain?: unknown;
    website?: unknown;
    name?: unknown;
    countryCode?: unknown;
    providerId?: string | null;
    provider?: string | null;
  },
  index: CompanyIndex,
  sharedDomains?: Iterable<string>
): { identity: AccountIdentity; match: MatchState } {
  const identity = accountIdentity({ ...company, sharedDomains });
  return { identity, match: matchAccount(identity, index) };
}
