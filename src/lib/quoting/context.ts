/**
 * Deal context for quoting.
 *
 * Two sources, one shape:
 * - loadSyncedDealContext / searchSyncedDeals read the synced crm_objects + crm_associations
 *   rows, for the board and deal search (no HubSpot calls).
 * - fetchLiveDealContext reads HubSpot through an injected reader, used before evaluation and
 *   export so a quote is never built from stale sync data. The HubSpot client lives elsewhere;
 *   anything implementing DealContextReader works here.
 */
import { and, eq, ilike, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { crmAssociations, crmObjects } from "@/lib/db/schema";
import { canViewDeal, type AccessContext } from "./access";
import type { QuotingLineItem } from "./types";
import { COMPANY_PROPERTIES, DEAL_PROPERTIES, LINE_ITEM_PROPERTIES } from "./context-properties";
import { groupYearLines, resolveTermMonths, toDay } from "./term";

export { COMPANY_PROPERTIES, DEAL_PROPERTIES, LINE_ITEM_PROPERTIES };

type Props = Record<string, string | null | undefined>;

export interface DealContextReader {
  getDeal(
    dealId: string,
    properties: string[],
    associations: string[]
  ): Promise<{ properties: Props; associations?: Record<string, { results: Array<{ id: string }> }> }>;
  getCompany(companyId: string, properties: string[]): Promise<{ properties: Props }>;
  batchReadLineItems(ids: string[], properties: string[]): Promise<Array<{ id: string; properties: Props }>>;
}

export interface DealContext {
  deal: Record<string, string>;
  company: Record<string, string>;
  lineItems: QuotingLineItem[];
  rawLineItems: Props[];
  contactIds: string[];
}

/** Line-item property names behind a template's `prop:` custom columns that are not fetched already. */
export function customLineItemProperties(columnConfig: { columns?: Array<{ key?: unknown }> } | null | undefined): string[] {
  if (!columnConfig?.columns) return [];
  const names = new Set<string>();
  for (const column of columnConfig.columns) {
    const key = column?.key;
    if (typeof key !== "string") continue;
    const match = /^prop:([a-z0-9_]+)$/.exec(key);
    if (match && !LINE_ITEM_PROPERTIES.includes(match[1])) names.add(match[1]);
  }
  return [...names];
}

export interface RuleProperties {
  deal: string[];
  company: string[];
}

// HubSpot reads a record with GET ?properties=a,b,c. The encoded list (loaded plus rule-read names)
// stays well under the URL lengths HubSpot and proxies accept; rules reading more are refused, not
// truncated, because a dropped property silently fails its condition.
const MAX_PROPERTY_PARAM_LENGTH = 4000;
const PROPERTY_NAME = /^[A-Za-z0-9_]+$/;
const ALWAYS_RETURNED = "hs_object_id";

function collectRuleProperties(node: unknown, found: { deal: Set<string>; company: Set<string> }): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const child of node) collectRuleProperties(child, found);
    return;
  }
  const record = node as Record<string, unknown>;
  if (typeof record.op === "string" && typeof record.property === "string") {
    const source = record.source ?? "deal";
    if ((source === "deal" || source === "company") && PROPERTY_NAME.test(record.property)) found[source].add(record.property);
  }
  for (const value of Object.values(record)) collectRuleProperties(value, found);
}

/**
 * Deal and company properties that rule documents (section rules and pricing-rule `when`
 * conditions) read beyond the loaded lists, sorted and de-duplicated. Throws when one HubSpot
 * read could not carry them all.
 */
export function ruleReferencedProperties(ruleDocs: unknown[]): RuleProperties {
  const found = { deal: new Set<string>(), company: new Set<string>() };
  for (const doc of ruleDocs) collectRuleProperties(doc, found);
  const extras = (names: Set<string>, loaded: string[], label: string): string[] => {
    const list = [...names].filter((name) => name !== ALWAYS_RETURNED && !loaded.includes(name)).sort();
    if (encodeURIComponent([...loaded, ...list].join(",")).length > MAX_PROPERTY_PARAM_LENGTH) {
      throw new Error(
        `The active quoting rules read ${list.length} extra ${label} properties, more ${label} properties than one HubSpot read can carry. Remove conditions on some of them in Settings, Quoting: ${list.join(", ")}.`
      );
    }
    return list;
  };
  return { deal: extras(found.deal, DEAL_PROPERTIES, "deal"), company: extras(found.company, COMPANY_PROPERTIES, "company") };
}

function compactProperties(properties: Props): Record<string, string> {
  const compact: Record<string, string> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (value !== null && value !== undefined) compact[key] = value;
  }
  return compact;
}

function associatedIds(associations: Record<string, { results: Array<{ id: string }> }> | undefined, ...keys: string[]): string[] {
  if (!associations) return [];
  for (const key of keys) {
    const results = associations[key]?.results;
    if (results && results.length > 0) return [...new Set(results.map((entry) => entry.id))];
  }
  return [];
}

export function assembleDealContext(input: {
  deal: Props;
  company: Props | null;
  lineItems: Array<{ id: string; properties: Props }>;
  contactIds: string[];
  extraLineItemProperties?: string[];
}): DealContext {
  const extra = input.extraLineItemProperties ?? [];
  // HubSpot returns associated line items in no stable order, so a multi-year quote would mix its
  // years. Stable-sort by billing start date only (undated last), so lines sharing a date keep
  // HubSpot's order; rawLineItems stays index-aligned with lineItems.
  const startOf = (p: Props) => (p.hs_recurring_billing_start_date ? String(p.hs_recurring_billing_start_date) : "￿");
  const ordered = [...input.lineItems].sort((a, b) => startOf(a.properties).localeCompare(startOf(b.properties)));
  // Year lines ("<product> – Year k", a year apart) are one term line of 12-month years,
  // whatever period HubSpot holds on each (the old helper copied the product's P36M onto every year).
  const years = groupYearLines(
    ordered.map(({ id, properties: p }) => ({
      id,
      productId: p.hs_product_id != null ? String(p.hs_product_id) : "",
      name: p.name ?? "",
      startDate: p.hs_recurring_billing_start_date ?? null,
      frequency: p.recurringbillingfrequency,
    }))
  );
  const lineItems: QuotingLineItem[] = ordered.map(({ id, properties: props }) => ({
    id,
    sku: props.hs_sku ?? "",
    name: props.name ?? "",
    productId: props.hs_product_id != null ? String(props.hs_product_id) : "",
    amount: Number(props.amount) || 0,
    quantity: Number(props.quantity) || 0,
    price: Number(props.price) || 0,
    recurringBillingPeriod: props.recurringbillingfrequency || null,
    termMonths: years.has(id)
      ? 12
      : resolveTermMonths({ frequency: props.recurringbillingfrequency, billingPeriod: props.hs_recurring_billing_period, termInMonths: props.hs_term_in_months }),
    startDate: toDay(props.hs_recurring_billing_start_date),
    termYear: years.has(id) ? { index: years.get(id)!.index, count: years.get(id)!.count } : null,
    ...(extra.length > 0 ? { props: Object.fromEntries(extra.map((name) => [name, props[name] ?? null])) } : {}),
  }));
  return {
    deal: compactProperties(input.deal),
    company: input.company ? compactProperties(input.company) : {},
    lineItems,
    rawLineItems: ordered.map((item) => item.properties),
    contactIds: input.contactIds,
  };
}

/**
 * Live context from HubSpot. Reader errors propagate so callers never evaluate against an empty deal.
 * `ruleProperties` (from loadRuleReferencedProperties) adds the deal and company properties rules read.
 */
export async function fetchLiveDealContext(
  reader: DealContextReader,
  dealId: string,
  extraLineItemProperties: string[] = [],
  ruleProperties: RuleProperties = { deal: [], company: [] }
): Promise<DealContext> {
  const dealProperties = [...new Set([...DEAL_PROPERTIES, ...ruleProperties.deal])];
  const companyProperties = [...new Set([...COMPANY_PROPERTIES, ...ruleProperties.company])];
  const deal = await reader.getDeal(dealId, dealProperties, ["companies", "line_items", "contacts"]);
  const companyIds = associatedIds(deal.associations, "companies");
  const lineItemIds = associatedIds(deal.associations, "line_items", "line items");
  const contactIds = associatedIds(deal.associations, "contacts");
  const lineItemProperties = [...new Set([...LINE_ITEM_PROPERTIES, ...extraLineItemProperties])];
  const [company, lineItems] = await Promise.all([
    companyIds.length > 0 ? reader.getCompany(companyIds[0], companyProperties) : Promise.resolve(null),
    reader.batchReadLineItems(lineItemIds, lineItemProperties),
  ]);
  return assembleDealContext({
    deal: deal.properties,
    company: company?.properties ?? null,
    lineItems,
    contactIds,
    extraLineItemProperties,
  });
}

async function syncedObjects(orgId: string, objectType: string, ids: string[]) {
  if (!ids.length) return [];
  return db
    .select({ id: crmObjects.hubspotId, properties: crmObjects.properties })
    .from(crmObjects)
    .where(and(eq(crmObjects.orgId, orgId), eq(crmObjects.objectType, objectType), inArray(crmObjects.hubspotId, ids)));
}

/** Context from synced rows; null when the deal is not synced for this org. */
export async function loadSyncedDealContext(
  orgId: string,
  dealId: string,
  extraLineItemProperties: string[] = []
): Promise<DealContext | null> {
  const [deal] = await syncedObjects(orgId, "deals", [dealId]);
  if (!deal) return null;
  const assoc = await db
    .select({ type: crmAssociations.toObjectType, id: crmAssociations.toObjectId })
    .from(crmAssociations)
    .where(
      and(eq(crmAssociations.orgId, orgId), eq(crmAssociations.fromObjectType, "deals"), eq(crmAssociations.fromObjectId, dealId))
    );
  const idsOf = (type: string) => [...new Set(assoc.filter((a) => a.type === type).map((a) => a.id))].sort();
  const companyIds = idsOf("companies");
  const [companies, lineItems] = await Promise.all([
    syncedObjects(orgId, "companies", companyIds.slice(0, 1)),
    syncedObjects(orgId, "line_items", idsOf("line_items")),
  ]);
  return assembleDealContext({
    deal: deal.properties as Props,
    company: (companies[0]?.properties as Props) ?? null,
    lineItems: lineItems.map((li) => ({ id: li.id, properties: li.properties as Props })),
    contactIds: idsOf("contacts"),
    extraLineItemProperties,
  });
}

export interface DealSearchResult {
  dealId: string;
  dealName: string;
  ownerId: string | null;
  amount: string | null;
  stage: string | null;
}

/** Synced deals matching `query` by name, filtered to the deals the caller may see. */
export async function searchSyncedDeals(
  orgId: string,
  access: AccessContext,
  query: string,
  limit = 20
): Promise<DealSearchResult[]> {
  if (access.visibleOwnerIds !== null && access.visibleOwnerIds.length === 0) return [];
  const ownerFilter =
    access.visibleOwnerIds === null
      ? undefined
      : inArray(sql`${crmObjects.properties}->>'hubspot_owner_id'`, access.visibleOwnerIds);
  const rows = await db
    .select({ id: crmObjects.hubspotId, properties: crmObjects.properties })
    .from(crmObjects)
    .where(
      and(
        eq(crmObjects.orgId, orgId),
        eq(crmObjects.objectType, "deals"),
        query.trim() ? ilike(sql`${crmObjects.properties}->>'dealname'`, `%${query.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`) : undefined,
        ownerFilter
      )
    )
    .orderBy(sql`${crmObjects.lastModifiedAt} desc`)
    .limit(limit);
  return rows
    .map((r) => {
      const p = r.properties as Props;
      return { dealId: r.id, dealName: p.dealname ?? "", ownerId: p.hubspot_owner_id ?? null, amount: p.amount ?? null, stage: p.dealstage ?? null };
    })
    .filter((d) => canViewDeal(access, d.ownerId));
}
