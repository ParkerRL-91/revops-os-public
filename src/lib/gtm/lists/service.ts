/**
 * GTM lists: saved account and people lists, built from HubSpot, a CSV,
 * a GTM run, or by hand, matched against the HubSpot mirror. Adding members never spends
 * credits; people are stored only as references to HubSpot contacts.
 *
 * Every function takes the caller's orgId and checks that the list belongs to it.
 */
import { and, count, desc, eq } from "drizzle-orm";
import { client, db } from "@/lib/db";
import { appConfig } from "@/lib/db/schema";
import { gtmAccounts, gtmListMembers, gtmLists, gtmRunAccounts, gtmPlayRuns } from "@/lib/db/gtm-schema";
import { accountIdentity, normalizeEmail } from "../matching/normalize";
import { loadCompanyIndex, matchAccount, type CompanyIndex } from "../matching/matcher";
import { previewAccountCsv, previewPeopleCsv, type AccountImportRow, type ImportPreview, type PersonImportRow } from "./csv";

export type ListKind = "account" | "person";
export class ListError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

// ─── Owner names (never a bare owner id) ─────────────────────────

/** HubSpot owner id → display name, from the per-org owners cache the CRM owners route keeps. */
export async function ownerNames(orgId: string): Promise<Map<string, string>> {
  const [row] = await db
    .select({ value: appConfig.value })
    .from(appConfig)
    .where(eq(appConfig.key, `hubspot_owners:${orgId}`))
    .limit(1);
  const names = new Map<string, string>();
  if (!row?.value) return names;
  try {
    const parsed = JSON.parse(row.value) as { owners?: { id: string; firstName?: string; lastName?: string; email?: string }[] };
    for (const o of parsed.owners ?? []) {
      const name = [o.firstName, o.lastName].filter(Boolean).join(" ").trim() || o.email || null;
      if (name) names.set(String(o.id), name);
    }
  } catch {
    // An unreadable cache means unknown names, which the UI shows as "Unassigned owner".
  }
  return names;
}

// ─── Lists ───────────────────────────────────────────────────────

export async function createList(args: {
  orgId: string;
  userId: string | null;
  kind: string;
  name: string;
  description?: string | null;
}): Promise<{ id: string }> {
  if (args.kind !== "account" && args.kind !== "person") throw new ListError("Choose an account list or a people list.");
  const name = args.name.trim();
  if (!name) throw new ListError("A list needs a name.");
  const [row] = await db
    .insert(gtmLists)
    .values({ orgId: args.orgId, kind: args.kind, name: name.slice(0, 255), description: args.description?.trim() || null, createdBy: args.userId })
    .returning({ id: gtmLists.id });
  return row;
}

export interface ListSummary {
  id: string;
  kind: ListKind;
  name: string;
  description: string | null;
  members: number;
  createdAt: string;
}

export async function listLists(orgId: string): Promise<ListSummary[]> {
  const rows = await db
    .select({
      id: gtmLists.id,
      kind: gtmLists.kind,
      name: gtmLists.name,
      description: gtmLists.description,
      createdAt: gtmLists.createdAt,
      members: count(gtmListMembers.id),
    })
    .from(gtmLists)
    .leftJoin(gtmListMembers, eq(gtmListMembers.listId, gtmLists.id))
    .where(eq(gtmLists.orgId, orgId))
    .groupBy(gtmLists.id)
    .orderBy(desc(gtmLists.createdAt));
  return rows.map((r) => ({ ...r, kind: r.kind as ListKind, members: Number(r.members), createdAt: r.createdAt.toISOString() }));
}

export async function getList(orgId: string, listId: string): Promise<ListSummary> {
  const [row] = (await listLists(orgId)).filter((l) => l.id === listId);
  if (!row) throw new ListError("No such list", 404);
  return row;
}

/** Deletes a list and its members. Returns the list's name for the audit entry. */
export async function deleteList(orgId: string, listId: string): Promise<{ name: string }> {
  const list = await getList(orgId, listId);
  await db.delete(gtmLists).where(and(eq(gtmLists.id, listId), eq(gtmLists.orgId, orgId)));
  return { name: list.name };
}

// ─── Adding members ──────────────────────────────────────────────

interface AccountItem {
  entityKey: string;
  name: string | null;
  domain: string | null;
  countryCode?: string | null;
  hubspotCompanyId?: string | null;
}

async function insertMembers(rows: (typeof gtmListMembers.$inferInsert)[]): Promise<number> {
  let added = 0;
  for (let i = 0; i < rows.length; i += 1000) {
    const chunk = rows.slice(i, i + 1000);
    if (chunk.length === 0) continue;
    const inserted = await db.insert(gtmListMembers).values(chunk).onConflictDoNothing().returning({ id: gtmListMembers.id });
    added += inserted.length;
  }
  return added;
}

async function requireKind(orgId: string, listId: string, kind: ListKind): Promise<void> {
  const list = await getList(orgId, listId);
  if (list.kind !== kind) throw new ListError(kind === "account" ? "This is a people list; add people to it." : "This is an account list; add accounts to it.");
}

/** The dedupe key is the account's entity key, so the same account never appears twice. */
export async function addAccounts(orgId: string, listId: string, userId: string | null, source: string, items: AccountItem[]) {
  await requireKind(orgId, listId, "account");
  const added = await insertMembers(
    items.map((it) => ({
      orgId,
      listId,
      memberKey: it.entityKey,
      hubspotCompanyId: it.hubspotCompanyId ?? null,
      name: it.name?.slice(0, 500) ?? null,
      domain: it.domain?.slice(0, 255) ?? null,
      countryCode: it.countryCode?.slice(0, 10) ?? null,
      source,
      addedBy: userId,
    }))
  );
  return { added, skipped: items.length - added };
}

export async function addContacts(orgId: string, listId: string, userId: string | null, source: string, contactIds: string[]) {
  await requireKind(orgId, listId, "person");
  const unique = [...new Set(contactIds)];
  const added = await insertMembers(
    unique.map((id) => ({ orgId, listId, memberKey: `contact:${id}`, hubspotContactId: id, source, addedBy: userId }))
  );
  return { added, skipped: contactIds.length - added };
}

export interface HubSpotFilter {
  ownerId?: string | null;
  industry?: string | null;
  country?: string | null;
  /** any | won | open | none */
  dealStatus?: string | null;
}

/** Most records one HubSpot add may bring in at once. */
export const HUBSPOT_ADD_LIMIT = 5000;

function dealClause(alias: string, status: string | null | undefined): string {
  const has = (extra: string) =>
    `EXISTS (SELECT 1 FROM crm_objects d WHERE d.org_id = ${alias}.org_id AND d.object_type = 'deals' AND d.associations->'companies' ? ${alias}.hubspot_id ${extra})`;
  if (status === "won") return `AND ${has("AND lower(d.properties->>'hs_is_closed_won') = 'true'")}`;
  if (status === "open") return `AND ${has("AND lower(coalesce(d.properties->>'hs_is_closed', 'false')) <> 'true'")}`;
  if (status === "none") return `AND NOT ${has("")}`;
  return "";
}

/** HubSpot companies matching the filter. Parameterized; the deal clause is a fixed set. */
export async function hubspotCompanies(orgId: string, f: HubSpotFilter) {
  const params: unknown[] = [orgId];
  const where: string[] = [];
  if (f.ownerId) where.push(`AND c.properties->>'hubspot_owner_id' = $${params.push(f.ownerId)}`);
  if (f.industry) where.push(`AND c.properties->>'industry' = $${params.push(f.industry)}`);
  if (f.country) where.push(`AND lower(c.properties->>'country') = lower($${params.push(f.country)})`);
  const rows = await client.unsafe(
    `SELECT c.hubspot_id, c.properties->>'name' AS name, c.properties->>'domain' AS domain, c.properties->>'country' AS country
     FROM crm_objects c
     WHERE c.org_id = $1::uuid AND c.object_type = 'companies' ${where.join(" ")} ${dealClause("c", f.dealStatus)}
     ORDER BY c.properties->>'name' LIMIT ${HUBSPOT_ADD_LIMIT + 1}`,
    params as never[]
  );
  return rows.map((r) => ({
    hubspotId: String(r.hubspot_id),
    name: (r.name as string | null) ?? null,
    domain: (r.domain as string | null) ?? null,
    country: (r.country as string | null) ?? null,
  }));
}

/** HubSpot contacts matching the filter; industry, country and deal status come from their primary company. */
export async function hubspotContacts(orgId: string, f: HubSpotFilter) {
  const params: unknown[] = [orgId];
  const where: string[] = [];
  if (f.ownerId) where.push(`AND p.properties->>'hubspot_owner_id' = $${params.push(f.ownerId)}`);
  if (f.industry) where.push(`AND c.properties->>'industry' = $${params.push(f.industry)}`);
  if (f.country) where.push(`AND lower(coalesce(p.properties->>'country', c.properties->>'country')) = lower($${params.push(f.country)})`);
  const deal = f.dealStatus && f.dealStatus !== "any" ? `AND c.hubspot_id IS NOT NULL ${dealClause("c", f.dealStatus)}` : "";
  const rows = await client.unsafe(
    `SELECT p.hubspot_id
     FROM crm_objects p
     LEFT JOIN crm_objects c ON c.org_id = p.org_id AND c.object_type = 'companies' AND c.hubspot_id = p.associations->'companies'->>0
     WHERE p.org_id = $1::uuid AND p.object_type = 'contacts' ${where.join(" ")} ${deal}
     ORDER BY p.hubspot_id LIMIT ${HUBSPOT_ADD_LIMIT + 1}`,
    params as never[]
  );
  return rows.map((r) => String(r.hubspot_id));
}

export async function addFromHubSpot(orgId: string, listId: string, userId: string | null, f: HubSpotFilter) {
  const list = await getList(orgId, listId);
  if (list.kind === "account") {
    const companies = await hubspotCompanies(orgId, f);
    if (companies.length > HUBSPOT_ADD_LIMIT) throw new ListError(`More than ${HUBSPOT_ADD_LIMIT.toLocaleString("en-US")} companies match. Narrow the filter.`);
    const items = companies.map((c) => {
      const id = accountIdentity({ name: c.name ?? "", domain: c.domain });
      // Keyed by the HubSpot id so a company is never added twice, even with a changed domain.
      return { entityKey: `hs:${c.hubspotId}`, name: c.name, domain: id.domainKey ?? c.domain, hubspotCompanyId: c.hubspotId };
    });
    return { matched: companies.length, ...(await addAccounts(orgId, listId, userId, "hubspot", items)) };
  }
  const contacts = await hubspotContacts(orgId, f);
  if (contacts.length > HUBSPOT_ADD_LIMIT) throw new ListError(`More than ${HUBSPOT_ADD_LIMIT.toLocaleString("en-US")} contacts match. Narrow the filter.`);
  return { matched: contacts.length, ...(await addContacts(orgId, listId, userId, "hubspot", contacts)) };
}

/** The filter choices that exist in this org's mirror, so the UI never offers a dead option. */
export async function hubspotFilterOptions(orgId: string) {
  const [industries, countries, owners] = await Promise.all([
    client.unsafe(
      `SELECT properties->>'industry' AS v, count(*)::int AS n FROM crm_objects WHERE org_id = $1::uuid AND object_type = 'companies' AND coalesce(properties->>'industry', '') <> '' GROUP BY 1 ORDER BY 2 DESC LIMIT 100`,
      [orgId]
    ),
    client.unsafe(
      `SELECT properties->>'country' AS v, count(*)::int AS n FROM crm_objects WHERE org_id = $1::uuid AND object_type = 'companies' AND coalesce(properties->>'country', '') <> '' GROUP BY 1 ORDER BY 2 DESC LIMIT 100`,
      [orgId]
    ),
    ownerNames(orgId),
  ]);
  return {
    industries: industries.map((r) => ({ value: String(r.v), count: Number(r.n) })),
    countries: countries.map((r) => ({ value: String(r.v), count: Number(r.n) })),
    owners: [...owners.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)),
  };
}

// ─── CSV import ─────────────────────────────────────────

export async function importAccountCsv(orgId: string, listId: string, userId: string | null, text: string, commit: boolean) {
  await requireKind(orgId, listId, "account");
  const preview: ImportPreview<AccountImportRow> = previewAccountCsv(text);
  if (!commit || preview.headerError) return { preview, added: 0 };
  const items = preview.rows
    .filter((r) => !r.error && r.entityKey)
    .map((r) => ({ entityKey: r.entityKey!, name: r.name, domain: r.domain, countryCode: r.country && /^[A-Za-z]{2}$/.test(r.country) ? r.country.toUpperCase() : null }));
  const { added } = await addAccounts(orgId, listId, userId, "csv", items);
  return { preview, added };
}

/**
 * People are matched to HubSpot contacts by email. A row with no HubSpot contact is rejected,
 * not stored: people outside HubSpot are kept out of the database.
 */
export async function importPeopleCsv(orgId: string, listId: string, userId: string | null, text: string, commit: boolean) {
  await requireKind(orgId, listId, "person");
  const base = previewPeopleCsv(text);
  if (base.headerError) return { preview: base, added: 0 };
  const emails = base.rows.filter((r) => !r.error && r.email).map((r) => r.email!);
  const found = emails.length
    ? await client.unsafe(
        `SELECT DISTINCT ON (lower(btrim(properties->>'email'))) lower(btrim(properties->>'email')) AS email, hubspot_id
         FROM crm_objects WHERE org_id = $1::uuid AND object_type = 'contacts' AND lower(btrim(properties->>'email')) = ANY($2::text[])
         ORDER BY lower(btrim(properties->>'email')), hubspot_id`,
        [orgId, emails]
      )
    : [];
  const byEmail = new Map(found.map((r) => [String(r.email), String(r.hubspot_id)]));
  const rows: (PersonImportRow & { hubspotContactId?: string })[] = base.rows.map((r) => {
    if (r.error || !r.email) return r;
    const id = byEmail.get(r.email);
    return id
      ? { ...r, hubspotContactId: id }
      : { ...r, error: "Not a HubSpot contact. Add them to HubSpot first: people are only kept as HubSpot contacts." };
  });
  const accepted = rows.filter((r) => !r.error).length;
  const preview = { rows, accepted, rejected: rows.length - accepted, headerError: null };
  if (!commit) return { preview, added: 0 };
  const { added } = await addContacts(orgId, listId, userId, "csv", rows.filter((r) => !r.error).map((r) => r.hubspotContactId!));
  return { preview, added };
}

/** Manual entry: one account by name and/or domain, or one person by HubSpot contact email. */
export async function addManual(orgId: string, listId: string, userId: string | null, input: { name?: string; domain?: string; email?: string }) {
  const list = await getList(orgId, listId);
  if (list.kind === "account") {
    const name = input.name?.trim() || "";
    const domain = input.domain?.trim() || null;
    if (!name && !domain) throw new ListError("Enter a company name or a domain.");
    const id = accountIdentity({ name, domain });
    return addAccounts(orgId, listId, userId, "manual", [{ entityKey: id.entityKey, name: name || null, domain: id.domainKey ?? domain }]);
  }
  const email = normalizeEmail(input.email ?? "");
  if (!email) throw new ListError("Enter the person's email address.");
  const { preview } = await importPeopleCsv(orgId, listId, userId, `email\n${email}\n`, false);
  const row = preview.rows[0] as (PersonImportRow & { hubspotContactId?: string }) | undefined;
  if (!row || row.error || !row.hubspotContactId) throw new ListError(row?.error ?? "Not a HubSpot contact.");
  return addContacts(orgId, listId, userId, "manual", [row.hubspotContactId]);
}

/** The accounts a human accepted on a GTM run. */
export async function addRunAccounts(orgId: string, listId: string, userId: string | null, runId: string) {
  await requireKind(orgId, listId, "account");
  const rows = await db
    .select({ entityKey: gtmAccounts.entityKey, name: gtmAccounts.name, domain: gtmAccounts.domain, countryCode: gtmAccounts.countryCode })
    .from(gtmRunAccounts)
    .innerJoin(gtmPlayRuns, eq(gtmPlayRuns.id, gtmRunAccounts.runId))
    .innerJoin(gtmAccounts, eq(gtmAccounts.id, gtmRunAccounts.accountId))
    .where(and(eq(gtmRunAccounts.runId, runId), eq(gtmPlayRuns.orgId, orgId), eq(gtmRunAccounts.humanDecision, "accepted")));
  return addAccounts(orgId, listId, userId, "run", rows);
}

// ─── Reading members with match status ─────────────────

export type MatchLabel = "customer" | "open_deal" | "in_hubspot" | "net_new";

export interface MemberView {
  id: string;
  source: string;
  name: string | null;
  detail: string | null;
  hubspotCompanyId: string | null;
  hubspotContactId: string | null;
  /** The dedupe key, and any other names stored for this account. */
  memberKey: string;
  aliases: string[];
  match: MatchLabel;
  matchNote: string;
  ownerName: string | null;
}

function label(state: { isCustomer: boolean; hasOpenDeal: boolean } | undefined, inHubSpot: boolean): MatchLabel {
  if (!inHubSpot) return "net_new";
  if (state?.isCustomer) return "customer";
  if (state?.hasOpenDeal) return "open_deal";
  return "in_hubspot";
}

export const PAGE_SIZE = 100;

export async function listMembersPage(
  orgId: string,
  listId: string,
  opts: { offset?: number; limit?: number; q?: string; index?: CompanyIndex } = {}
): Promise<{ list: ListSummary; total: number; members: MemberView[] }> {
  const list = await getList(orgId, listId);
  const limit = Math.min(Math.max(opts.limit ?? PAGE_SIZE, 1), 1000);
  const offset = Math.max(opts.offset ?? 0, 0);
  const q = opts.q?.trim() ? `%${opts.q.trim().toLowerCase()}%` : null;

  const params: unknown[] = [orgId, listId];
  const search = q
    ? `AND (lower(coalesce(m.name, '')) LIKE $${params.push(q)} OR lower(coalesce(m.domain, '')) LIKE $${params.length}
         OR lower(coalesce(c.properties->>'name', '')) LIKE $${params.length}
         OR lower(coalesce(p.properties->>'firstname', '') || ' ' || coalesce(p.properties->>'lastname', '')) LIKE $${params.length})`
    : "";
  const from = `FROM gtm_list_members m
    LEFT JOIN crm_objects p ON p.org_id = m.org_id AND p.object_type = 'contacts' AND p.hubspot_id = m.hubspot_contact_id
    LEFT JOIN crm_objects c ON c.org_id = m.org_id AND c.object_type = 'companies'
      AND c.hubspot_id = coalesce(m.hubspot_company_id, p.associations->'companies'->>0)
    WHERE m.org_id = $1::uuid AND m.list_id = $2::uuid ${search}`;

  const [{ n }] = await client.unsafe(`SELECT count(*)::int AS n ${from}`, params as never[]);
  const rows = await client.unsafe(
    `SELECT m.id, m.member_key, m.aliases, m.source, m.name, m.domain, m.country_code, m.hubspot_company_id, m.hubspot_contact_id,
       c.hubspot_id AS company_id, c.properties->>'name' AS company_name, c.properties->>'domain' AS company_domain,
       coalesce(p.properties->>'hubspot_owner_id', c.properties->>'hubspot_owner_id') AS owner_id,
       nullif(btrim(coalesce(p.properties->>'firstname', '') || ' ' || coalesce(p.properties->>'lastname', '')), '') AS person_name,
       p.properties->>'jobtitle' AS jobtitle, p.hubspot_id AS contact_found
     ${from}
     ORDER BY coalesce(m.name, c.properties->>'name', p.properties->>'lastname') NULLS LAST, m.id
     LIMIT ${limit} OFFSET ${offset}`,
    params as never[]
  );

  const index = opts.index ?? (await loadCompanyIndex(orgId));
  const owners = await ownerNames(orgId);
  const members = rows.map((r): MemberView => {
    const base = {
      id: String(r.id),
      source: String(r.source),
      hubspotContactId: (r.hubspot_contact_id as string | null) ?? null,
      memberKey: String(r.member_key),
      aliases: Array.isArray(r.aliases) ? (r.aliases as unknown[]).map(String) : [],
    };
    if (list.kind === "person") {
      const companyId = (r.company_id as string | null) ?? null;
      const missing = !r.contact_found;
      return {
        ...base,
        name: (r.person_name as string | null) ?? (missing ? "Contact no longer in HubSpot" : "Unnamed contact"),
        detail: [r.jobtitle, r.company_name].filter(Boolean).join(" at ") || null,
        hubspotCompanyId: companyId,
        match: label(companyId ? index.dealState.get(companyId) : undefined, !missing),
        matchNote: missing ? "This contact was removed from HubSpot after it was added." : companyId ? "Status of their primary company" : "No associated company",
        ownerName: r.owner_id ? owners.get(String(r.owner_id)) ?? null : null,
      };
    }
    let companyId = (r.company_id as string | null) ?? null;
    let note = companyId ? "Added from HubSpot" : "";
    let ownerId = (r.owner_id as string | null) ?? null;
    if (!companyId) {
      const m = matchAccount(accountIdentity({ name: (r.name as string) ?? "", domain: r.domain as string | null, countryCode: r.country_code as string | null }), index);
      if (m.matchStatus === "matched" && m.hubspotCompanyId) {
        companyId = m.hubspotCompanyId;
        ownerId = m.ownerHubspotId;
        note = `Matched in HubSpot on ${m.matchMethod?.replace(/_/g, " ") ?? "name"}`;
      } else if (m.matchStatus === "ambiguous") {
        note = `${m.candidateIds.length} possible HubSpot matches; not counted as in HubSpot`;
      } else {
        note = "No HubSpot company found";
      }
    }
    const rec = companyId ? index.records.find((x) => x.hubspotId === companyId) : undefined;
    return {
      ...base,
      name: (r.company_name as string | null) ?? (r.name as string | null) ?? rec?.name ?? null,
      detail: (r.company_domain as string | null) ?? (r.domain as string | null) ?? null,
      hubspotCompanyId: companyId,
      match: label(companyId ? index.dealState.get(companyId) : undefined, Boolean(companyId)),
      matchNote: note,
      ownerName: ownerId ? owners.get(String(ownerId)) ?? null : null,
    };
  });
  return { list, total: Number(n), members };
}

const MATCH_TEXT: Record<MatchLabel, string> = {
  customer: "Customer",
  open_deal: "Open deal",
  in_hubspot: "In HubSpot",
  net_new: "Net new",
};

function csvCell(v: string | null): string {
  const s = v ?? "";
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** The whole list as CSV, with match status and owner names. */
export async function exportListCsv(orgId: string, listId: string): Promise<{ filename: string; csv: string }> {
  const index = await loadCompanyIndex(orgId);
  const first = await listMembersPage(orgId, listId, { limit: 1000, index });
  const all = [...first.members];
  for (let offset = 1000; offset < first.total; offset += 1000) {
    all.push(...(await listMembersPage(orgId, listId, { offset, limit: 1000, index })).members);
  }
  const header = first.list.kind === "person" ? ["Name", "Title and company", "HubSpot status", "Owner", "Source"] : ["Account", "Domain", "HubSpot status", "Owner", "Source"];
  const lines = [header.join(",")].concat(
    all.map((m) => [m.name, m.detail, MATCH_TEXT[m.match], m.ownerName ?? "Unassigned owner", m.source].map(csvCell).join(","))
  );
  const safe = first.list.name.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-") || "list";
  return { filename: `${safe}.csv`, csv: lines.join("\n") + "\n" };
}
