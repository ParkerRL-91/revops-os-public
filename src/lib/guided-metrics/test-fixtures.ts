/**
 * Readiness contexts for guided metrics tests. `richContext` is an
 * org with every object synced and every property the catalog reads
 * populated; tests derive the gaps they need from it.
 */
import { METRIC_TEMPLATES } from "./catalog";
import { BREAKDOWNS } from "./vocabulary";
import type { ReadinessContext } from "./types";

const PIPELINES = [
  {
    id: "default",
    label: "New business",
    stages: [
      { id: "appointmentscheduled", label: "Appointment scheduled" },
      { id: "qualifiedtobuy", label: "Qualified to buy" },
      { id: "contractsent", label: "Contract sent" },
      { id: "closedwon", label: "Closed won" },
      { id: "closedlost", label: "Closed lost" },
    ],
  },
  { id: "renewals", label: "Renewals", stages: [{ id: "101", label: "Up for renewal" }, { id: "102", label: "Renewed" }] },
];

/** Every literal property any template or breakdown reads, per object. */
function catalogProperties(): Record<string, Set<string>> {
  const out: Record<string, Set<string>> = {};
  const add = (object: string, name: string) => (out[object] ??= new Set()).add(name);
  for (const t of METRIC_TEMPLATES) {
    for (const req of [...t.requirements, ...(t.dynamicRequirements?.({ activeCustomerRule: "won_deal" }) ?? []), ...(t.dynamicRequirements?.({}) ?? [])]) {
      for (const entry of req.properties ?? []) for (const ref of Array.isArray(entry) ? entry : [entry]) if (typeof ref === "string") add(req.object, ref);
    }
    if (typeof t.dateProp === "string") add(t.dateObject ?? t.object, t.dateProp);
    for (const b of t.breakdowns) {
      const ref = BREAKDOWNS[b].property?.[t.object];
      if (typeof ref === "string") add(t.object, ref);
    }
  }
  for (const p of [
    "hubspot_owner_id", "hs_deal_type", "segment", "contract_end_date", "hs_last_sales_activity_timestamp", "amount", "closedate",
    "hs_v2_date_entered_appointmentscheduled", "hs_v2_date_entered_qualifiedtobuy", "hs_v2_date_entered_contractsent", "hs_v2_date_entered_closedwon",
  ]) add("deals", p);
  add("contacts", "email");
  add("companies", "industry");
  return out;
}

export function richContext(overrides: Partial<ReadinessContext> = {}): ReadinessContext {
  const props = catalogProperties();
  const objectCounts: Record<string, number> = {};
  const populated: Record<string, Record<string, number>> = {};
  for (const object of ["deals", "contacts", "companies", "calls", "meetings", "notes", "tasks", "emails", "line_items"]) {
    objectCounts[object] = 100;
    populated[object] = {};
    for (const p of props[object] ?? []) populated[object][p] = 100;
    populated[object].hs_object_id = 100;
  }
  return {
    objectCounts,
    populated,
    properties: {
      deals: [
        { name: "hubspot_owner_id", label: "Deal owner", type: "enumeration" },
        { name: "hs_deal_type", label: "Deal type", type: "enumeration" },
        { name: "segment", label: "Segment", type: "enumeration" },
        { name: "contract_end_date", label: "Contract end date", type: "date" },
      ],
    },
    pipelines: PIPELINES,
    fieldMappings: { market_segment: "segment", renewal_date: "contract_end_date" },
    defaultPipeline: "default",
    fiscalYearStartMonth: 1,
    renewalDealTypeValue: "existingbusiness",
    dealCurrencies: ["EUR"],
    quotaTargets: { this_quarter: 500000, this_month: 160000, this_year: 2000000 },
    hasForecastSubmissions: true,
    hasQuotas: true,
    values: {
      "deals.hs_deal_type": ["newbusiness", "existingbusiness", "expansion"],
      "deals.hs_analytics_source": ["ORGANIC_SEARCH", "PAID_SEARCH", "OFFLINE"],
    },
    ...overrides,
  };
}
