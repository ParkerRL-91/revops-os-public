/**
 * "Monitor our buyers": one click from the contacts on closed-won deals to
 * a paid job-change monitor, with the cost bounded and shown first.
 *
 * Contacts come from the deals' own contact associations (the people on the deal), not every
 * contact at the customer. A title filter narrows them when HubSpot job titles are synced; when
 * they are not, that is said plainly and the deal's recency bounds the list instead.
 */
import { client } from "@/lib/db";
import { estimateApollo } from "../providers/apollo/costs";
import type { CreditEstimate } from "../providers/types";
import { addContacts, createList } from "../lists/service";
import { checksPerMonth } from "./diff";
import { createMonitor } from "./engine";

export const DEFAULT_SENIORITY_KEYWORDS = ["director", "head", "lead", "leader", "manager", "chief", "vp", "vice president"];

export interface BuyerFilter {
  /** Only buyers on deals won within this many years; null for all. */
  wonWithinYears: number | null;
  /** Title keywords (any match), applied only when titles are synced. */
  titleKeywords: string[];
}

export interface BuyerPreview {
  /** Distinct contacts on closed-won deals. */
  allBuyers: number;
  /** How many of them have a job title in HubSpot. */
  withTitles: number;
  titleFilterApplied: boolean;
  afterTitleFilter: number;
  afterRecencyFilter: number;
  /** The final list: matchable (has an email) buyers that pass the filters. */
  selected: number;
  perCheck: CreditEstimate;
  note: string | null;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function buyerRows(orgId: string) {
  return client.unsafe(
    `SELECT p.hubspot_id,
       coalesce(p.properties->>'jobtitle', '') AS jobtitle,
       coalesce(p.properties->>'email', '') <> '' AS has_email,
       max(nullif(d.properties->>'closedate', '')::timestamptz) AS last_won
     FROM crm_objects d
     CROSS JOIN LATERAL jsonb_array_elements_text(coalesce(d.associations->'contacts', '[]'::jsonb)) cid
     JOIN crm_objects p ON p.org_id = d.org_id AND p.object_type = 'contacts' AND p.hubspot_id = cid
     WHERE d.org_id = $1::uuid AND d.object_type = 'deals' AND lower(d.properties->>'hs_is_closed_won') = 'true'
     GROUP BY p.hubspot_id, p.properties->>'jobtitle', p.properties->>'email'`,
    [orgId]
  );
}

function select(rows: Awaited<ReturnType<typeof buyerRows>>, f: BuyerFilter, now: Date) {
  const withTitles = rows.filter((r) => String(r.jobtitle).trim() !== "").length;
  const keywords = f.titleKeywords.map((k) => k.trim()).filter(Boolean);
  const titleFilterApplied = withTitles > 0 && keywords.length > 0;
  const re = titleFilterApplied ? new RegExp(`\\b(${keywords.map(escapeRegex).join("|")})\\b`, "i") : null;
  const afterTitle = re ? rows.filter((r) => re.test(String(r.jobtitle))) : rows;
  const cutoff = f.wonWithinYears ? new Date(now.getTime() - f.wonWithinYears * 365.25 * 86_400_000) : null;
  const afterRecency = cutoff ? afterTitle.filter((r) => r.last_won && new Date(r.last_won as string) >= cutoff) : afterTitle;
  const selected = afterRecency.filter((r) => r.has_email === true);
  return { withTitles, titleFilterApplied, afterTitle, afterRecency, selected };
}

export async function previewBuyers(orgId: string, f: BuyerFilter, cadence: string, now = new Date()): Promise<BuyerPreview & { perMonthMax: number }> {
  const rows = await buyerRows(orgId);
  const s = select(rows, f, now);
  const perCheck = estimateApollo({ kind: "enrichPerson", count: s.selected.length });
  return {
    allBuyers: rows.length,
    withTitles: s.withTitles,
    titleFilterApplied: s.titleFilterApplied,
    afterTitleFilter: s.afterTitle.length,
    afterRecencyFilter: s.afterRecency.length,
    selected: s.selected.length,
    perCheck,
    perMonthMax: Math.ceil(perCheck.max * checksPerMonth(cadence)),
    note:
      s.withTitles === 0
        ? "Job titles are not synced from HubSpot for these contacts, so the title filter cannot narrow the list. The deal's recency and the monthly budget bound the cost instead."
        : null,
  };
}

export async function createBuyerMonitor(args: {
  orgId: string;
  userId: string | null;
  filter: BuyerFilter;
  cadence: string;
  monthlyBudget: number;
  now?: Date;
}): Promise<{ listId: string; monitorId: string; members: number }> {
  const rows = await buyerRows(args.orgId);
  const { selected } = select(rows, args.filter, args.now ?? new Date());
  const { id: listId } = await createList({ orgId: args.orgId, userId: args.userId, kind: "person", name: "Our buyers (contacts on won deals)" });
  const { added } = await addContacts(args.orgId, listId, args.userId, "hubspot", selected.map((r) => String(r.hubspot_id)));
  const { id: monitorId } = await createMonitor({
    orgId: args.orgId,
    userId: args.userId,
    listId,
    name: "Buyer moves",
    kind: "job_changes",
    cadence: args.cadence,
    monthlyBudget: args.monthlyBudget,
  });
  return { listId, monitorId, members: added };
}
