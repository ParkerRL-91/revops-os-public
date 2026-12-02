/**
 * Deriving a targeting profile from deals that were actually won.
 *
 * "Find me more like the ones we win" is the only targeting instruction anyone really gives, and
 * this is the only system that can answer it: the HubSpot mirror knows which deals closed won,
 * which companies they belonged to, and — since migration 0006 — which contacts on them were
 * labeled champion or decision maker.
 *
 * Two principles shape the output.
 *
 * It explains itself. Every filter carries the seeds that produced it and the share that held
 * it. A profile a human cannot argue with is a profile they will not trust, and the first
 * question anyone asks of a generated audience is "why these?".
 *
 * It would rather say nothing than guess. A value held by a minority of seeds is not a pattern,
 * it is the first seed in the list. Below the threshold the filter is simply absent, and the
 * notes say what was dropped and why, so the gap is visible rather than silent.
 */
import { client } from "@/lib/db";
import { sqlNumber, sqlText, sqlTimestamp } from "@/lib/recipes/engine";
import type { CompanyQuery, PeopleQuery } from "../providers/types";

/**
 * The share of seeds that must agree before a value becomes a filter.
 *
 * 0.6 is a judgment, not a discovery. Lower and a three-seed play inherits one seed's industry;
 * higher and nothing survives a book of genuinely varied customers.
 */
export const SEED_AGREEMENT_THRESHOLD = 0.6;

/** Below this many seeds, the agreement ratio is noise and the caller is told so. */
export const MIN_USEFUL_SEEDS = 3;

/** Firmographics worth filtering on, and the HubSpot property each comes from. */
const FIRMOGRAPHIC_FIELDS = [
  { key: "industry", property: "industry" },
  { key: "country", property: "country" },
] as const;

type FirmographicKey = (typeof FIRMOGRAPHIC_FIELDS)[number]["key"];

export interface SeedTerm {
  /** `industry`, `country`, `employeeRange` or `personaTitle`. */
  field: FirmographicKey | "employeeRange" | "personaTitle";
  value: string;
  /** Seeds holding this value. */
  seeds: number;
  /** Seeds that stated the field at all. The ratio is over this, not over every seed. */
  stated: number;
  share: number;
}

export interface SeedCompany {
  hubspotId: string;
  name: string | null;
  domain: string | null;
  industry: string | null;
  country: string | null;
  employeeCount: number | null;
}

export interface DerivedProfile {
  /** Deals asked for that resolved to a company. */
  seedCount: number;
  companies: SeedCompany[];
  /** Ready for a provider's searchCompanies. */
  company: CompanyQuery;
  /** Ready for a provider's searchPeople. Titles come from who actually bought. */
  people: PeopleQuery;
  /** Every filter above, with the evidence for it. Shown in the builder, never hidden. */
  terms: SeedTerm[];
  /** Honest caveats: too few seeds, a field nobody agreed on, deals with no company. */
  notes: string[];
}

/** Apollo-style employee bands. A seed's headcount is bucketed before seeds are compared. */
export const EMPLOYEE_BANDS: readonly { range: string; min: number; max: number }[] = [
  { range: "1,10", min: 1, max: 10 },
  { range: "11,50", min: 11, max: 50 },
  { range: "51,200", min: 51, max: 200 },
  { range: "201,500", min: 201, max: 500 },
  { range: "501,1000", min: 501, max: 1000 },
  { range: "1001,5000", min: 1001, max: 5000 },
  { range: "5001,10000", min: 5001, max: 10000 },
  { range: "10001,1000000", min: 10001, max: Number.MAX_SAFE_INTEGER },
];

export function employeeBand(count: number | null): string | null {
  if (count === null || !Number.isFinite(count) || count < 1) return null;
  return EMPLOYEE_BANDS.find((b) => count >= b.min && count <= b.max)?.range ?? null;
}

const prop = (name: string) => `(properties->>'${name}')`;

/** HubSpot deal-contact association labels that mark a buyer, as in RevOps-OS's data-quality checks. */
const CHAMPION_ROLES: readonly string[] = ["champion", "decision_maker", "economic_buyer"];

/** The seed deals, their primary company, and the contacts labeled as the buying committee. */
const SEED_DEALS_SQL = `
  SELECT
    hubspot_id,
    associations->'companies'          AS company_ids,
    -- This repo does not sync HubSpot association labels yet (no crm_objects.association_roles),
    -- so there is no labeled buying committee to read. Once that column exists, this
    -- becomes association_roles->'contacts'.
    NULL::jsonb                        AS committee
  FROM crm_objects
  WHERE org_id = $1::uuid AND object_type = 'deals' AND hubspot_id = ANY($2::text[])`;

const SEED_COMPANIES_SQL = `
  SELECT
    hubspot_id,
    ${sqlText(prop("name"))}                 AS name,
    ${sqlText(prop("domain"))}               AS domain,
    ${sqlText(prop("industry"))}             AS industry,
    ${sqlText(prop("country"))}              AS country,
    ${sqlNumber(prop("numberofemployees"))}  AS employees
  FROM crm_objects
  WHERE org_id = $1::uuid AND object_type = 'companies' AND hubspot_id = ANY($2::text[])`;

const COMMITTEE_CONTACTS_SQL = `
  SELECT
    hubspot_id,
    ${sqlText(prop("jobtitle"))} AS jobtitle
  FROM crm_objects
  WHERE org_id = $1::uuid AND object_type = 'contacts' AND hubspot_id = ANY($2::text[])`;

function textArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map((v) => String(v)).filter(Boolean) : [];
}

/**
 * Counts values and keeps those at or above the threshold, ignoring seeds that did not state
 * the field.
 *
 * Counting a blank as disagreement would let a sparsely populated CRM veto every filter, which
 * is the opposite of useful: the question is what the seeds that answered actually said.
 */
export function agreedValues(
  values: readonly (string | null)[],
  threshold = SEED_AGREEMENT_THRESHOLD
): { value: string; seeds: number; stated: number; share: number }[] {
  const stated = values.filter((v): v is string => typeof v === "string" && v.trim() !== "");
  if (stated.length === 0) return [];
  const counts = new Map<string, number>();
  for (const value of stated) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts.entries()]
    .map(([value, seeds]) => ({ value, seeds, stated: stated.length, share: seeds / stated.length }))
    .filter((t) => t.share >= threshold)
    .sort((a, b) => b.seeds - a.seeds || a.value.localeCompare(b.value));
}

/**
 * Builds a targeting profile from won deals.
 *
 * Reads only the mirror — no provider call, no credit, nothing billable. The profile it returns
 * is what a human then edits before anything is spent.
 */
export async function deriveLookalikeProfile(
  orgId: string,
  dealHubspotIds: readonly string[],
  opts: { threshold?: number; sql?: typeof client; maxPersonaTitles?: number } = {}
): Promise<DerivedProfile> {
  const sql = opts.sql ?? client;
  const threshold = opts.threshold ?? SEED_AGREEMENT_THRESHOLD;
  const maxTitles = Math.max(1, opts.maxPersonaTitles ?? 8);
  const notes: string[] = [];

  const ids = [...new Set(dealHubspotIds.map((id) => String(id)).filter(Boolean))];
  if (ids.length === 0) {
    return { seedCount: 0, companies: [], company: {}, people: {}, terms: [], notes: ["No seed deals were given."] };
  }

  const dealRows = await sql.unsafe(SEED_DEALS_SQL, [orgId, ids]);
  if (dealRows.length < ids.length) {
    notes.push(`${ids.length - dealRows.length} of ${ids.length} seed deals are not in the mirror and were skipped.`);
  }

  const companyIds = new Set<string>();
  const committeeIds = new Set<string>();
  let dealsWithoutCompany = 0;

  for (const row of dealRows) {
    const companies = textArray(row.company_ids);
    // The first association is HubSpot's primary company; a deal with none cannot seed anything.
    if (companies.length === 0) dealsWithoutCompany++;
    else companyIds.add(companies[0]);

    const committee = row.committee;
    if (committee && typeof committee === "object" && !Array.isArray(committee)) {
      for (const [contactId, roles] of Object.entries(committee as Record<string, unknown>)) {
        if (textArray(roles).some((role) => CHAMPION_ROLES.includes(role))) committeeIds.add(contactId);
      }
    }
  }

  if (dealsWithoutCompany > 0) {
    notes.push(`${dealsWithoutCompany} seed deal(s) have no associated company, so they shaped nothing.`);
  }

  const [companyRows, contactRows] = await Promise.all([
    companyIds.size > 0 ? sql.unsafe(SEED_COMPANIES_SQL, [orgId, [...companyIds]]) : Promise.resolve([]),
    committeeIds.size > 0 ? sql.unsafe(COMMITTEE_CONTACTS_SQL, [orgId, [...committeeIds]]) : Promise.resolve([]),
  ]);

  const companies: SeedCompany[] = companyRows.map((row) => ({
    hubspotId: String(row.hubspot_id),
    name: (row.name as string | null) ?? null,
    domain: (row.domain as string | null) ?? null,
    industry: (row.industry as string | null) ?? null,
    country: (row.country as string | null) ?? null,
    employeeCount: row.employees === null || row.employees === undefined ? null : Number(row.employees),
  }));

  if (companies.length > 0 && companies.length < MIN_USEFUL_SEEDS) {
    notes.push(
      `Only ${companies.length} seed compan${companies.length === 1 ? "y" : "ies"}: an agreement ratio over so few ` +
        `is close to meaningless, so treat these filters as a starting point rather than a finding.`
    );
  }

  const terms: SeedTerm[] = [];
  const query: CompanyQuery = {};

  for (const field of FIRMOGRAPHIC_FIELDS) {
    const agreed = agreedValues(companies.map((c) => c[field.key]), threshold);
    for (const t of agreed) terms.push({ field: field.key, ...t });
    if (agreed.length === 0 && companies.length > 0) {
      notes.push(`No ${field.key} was shared by enough seeds, so the audience is not filtered on it.`);
    }
    if (agreed.length > 0) {
      const values = agreed.map((t) => t.value);
      if (field.key === "industry") query.industries = values;
      else query.countries = values;
    }
  }

  const bandAgreement = agreedValues(companies.map((c) => employeeBand(c.employeeCount)), threshold);
  for (const t of bandAgreement) terms.push({ field: "employeeRange", ...t });
  if (bandAgreement.length > 0) query.employeeRanges = bandAgreement.map((t) => t.value);

  // Personas come from the people who actually bought, not from a guess about who might.
  const titles = contactRows
    .map((row) => (row.jobtitle as string | null)?.trim())
    .filter((t): t is string => Boolean(t));
  const titleCounts = new Map<string, number>();
  for (const title of titles) titleCounts.set(title, (titleCounts.get(title) ?? 0) + 1);
  const rankedTitles = [...titleCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, maxTitles);
  for (const [value, seeds] of rankedTitles) {
    terms.push({ field: "personaTitle", value, seeds, stated: titles.length, share: seeds / titles.length });
  }

  const people: PeopleQuery = {};
  if (rankedTitles.length > 0) {
    people.titles = rankedTitles.map(([title]) => title);
    // Provider-side title expansion drags in unrelated roles; the titles here came from
    // real buyers and do not need widening.
    people.includeSimilarTitles = false;
  } else if (companies.length > 0) {
    notes.push(
      "Personas are not suggested yet: RevOps OS does not sync HubSpot deal-contact association labels " +
        "(champion, decision maker, economic buyer), so the buying committee on won deals is unknown. " +
        "Add the job titles to target by hand."
    );
  }

  return { seedCount: companies.length, companies, company: query, people, terms, notes };
}

export interface WonDealOption {
  hubspotId: string;
  name: string | null;
  companyName: string | null;
  /** In the deal's own currency; never converted here. */
  amount: number | null;
  currency: string | null;
  closeDate: string | null;
}

/** Most won deals offered to the picker; far more than anyone seeds a play with. */
export const WON_DEAL_OPTIONS_LIMIT = 500;

const WON_DEALS_SQL = `
  SELECT
    d.hubspot_id,
    ${sqlText("d.properties->>'dealname'")}           AS name,
    ${sqlText("c.properties->>'name'")}               AS company_name,
    ${sqlNumber("d.properties->>'amount'")}           AS amount,
    ${sqlText("d.properties->>'deal_currency_code'")} AS currency,
    to_char(${sqlTimestamp("d.properties->>'closedate'")} AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS close_date
  FROM crm_objects d
  LEFT JOIN crm_objects c
    ON c.org_id = d.org_id AND c.object_type = 'companies'
   AND c.hubspot_id = d.associations->'companies'->>0
  WHERE d.org_id = $1::uuid AND d.object_type = 'deals'
    AND lower(btrim(d.properties->>'hs_is_closed_won')) = 'true'
  ORDER BY close_date DESC NULLS LAST, d.hubspot_id
  LIMIT $2`;

/**
 * Closed-won deals for the play builder's seed picker, so nobody has to copy deal ids out of
 * HubSpot. Reads only the mirror.
 */
export async function listWonDeals(orgId: string, opts: { sql?: typeof client } = {}): Promise<WonDealOption[]> {
  const sql = opts.sql ?? client;
  const rows = await sql.unsafe(WON_DEALS_SQL, [orgId, WON_DEAL_OPTIONS_LIMIT]);
  return rows.map((r) => ({
    hubspotId: String(r.hubspot_id),
    name: (r.name as string | null) ?? null,
    companyName: (r.company_name as string | null) ?? null,
    amount: r.amount === null || r.amount === undefined ? null : Number(r.amount),
    currency: (r.currency as string | null) ?? null,
    closeDate: (r.close_date as string | null) ?? null,
  }));
}
