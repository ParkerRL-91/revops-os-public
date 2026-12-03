/**
 * Seeded org for the guided metrics DB tests. Every expected value
 * in those tests is computed by hand from these rows (see the comments).
 */
import type postgres from "postgres";
import { seedCrmObjects, seedOrg } from "@/test/test-db";

const DAY = 86_400_000;
const iso = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY).toISOString();

/** The last day of the current calendar quarter at noon UTC: always today or later, always this quarter. */
export function endOfQuarterNoon(now = new Date()): string {
  const q = Math.floor(now.getUTCMonth() / 3);
  return new Date(Date.UTC(now.getUTCFullYear(), q * 3 + 3, 0, 12)).toISOString();
}

export const PIPELINE = {
  id: "default",
  label: "Sales",
  displayOrder: 0,
  stages: [
    { id: "s1", label: "Discovery", displayOrder: 0, probability: 0.1, pipelineId: "default" },
    { id: "s2", label: "Demo", displayOrder: 1, probability: 0.4, pipelineId: "default" },
    { id: "s3", label: "Proposal", displayOrder: 2, probability: 0.7, pipelineId: "default" },
    { id: "closedwon", label: "Closed won", displayOrder: 3, probability: 1, pipelineId: "default" },
    { id: "closedlost", label: "Closed lost", displayOrder: 4, probability: 0, pipelineId: "default" },
  ],
};

const entered = (...stages: string[]) => Object.fromEntries(stages.map((s) => [`hs_v2_date_entered_${s}`, iso(-50)]));

type Deal = { id: string; owner: string; state: "won" | "lost" | "open"; amount: string | null; type: string; extra?: Record<string, string | null> };

function deal(d: Deal) {
  return {
    hubspotId: d.id,
    properties: {
      hs_object_id: d.id,
      hubspot_owner_id: d.owner,
      pipeline: "default",
      dealstage: d.state === "won" ? "closedwon" : d.state === "lost" ? "closedlost" : "s1",
      amount: d.amount,
      hs_deal_type: d.type,
      deal_currency_code: "EUR",
      createdate: iso(-60),
      closedate: d.state === "open" ? null : iso(-20),
      hs_is_closed: d.state === "open" ? "false" : "true",
      hs_is_closed_won: d.state === "won" ? "true" : "false",
      ...d.extra,
    },
  };
}

/**
 * Org A deals (all created 60 days ago, closed deals closed 20 days ago):
 *   d1 A won   1000 newbusiness  days_to_close 30  ORGANIC_SEARCH  entered s1 s2 s3 closedwon
 *   d2 A won   2000 USD (2700 home) newbusiness days_to_close 50 PAID_SEARCH entered s1 s3 closedwon (skipped s2)
 *   d3 A lost   500 newbusiness  ORGANIC_SEARCH   entered s1 s2
 *   d4 B won   3000 existingbusiness (renewal) days_to_close 40  entered s1 s2 s3 closedwon
 *   d5 B lost  1000 existingbusiness (churned renewal)           entered s1
 *   d6 A won    500 expansion    days_to_close 20                 entered s1 s2 s3 closedwon
 *   d7 A open  4000 closing on the last day of this quarter, COMMIT  entered s1 s2
 *   d8 B open  6000 no close date                                 entered s1
 *   d9 A open  no amount, close date 400 days ago (overdue)        entered s1 s2 s3
 */
export async function seedGuidedOrg(sql: postgres.Sql): Promise<string> {
  const orgId = await seedOrg(sql, { schemaSnapshot: { objects: ["deals"], pipelines: [PIPELINE], properties: {}, associations: [], owners: [], accountInfo: {}, discoveredAt: iso(0) } });
  await seedCrmObjects(sql, orgId, "deals", [
    deal({ id: "d1", owner: "A", state: "won", amount: "1000", type: "newbusiness", extra: { days_to_close: "30", hs_analytics_source: "ORGANIC_SEARCH", ...entered("s1", "s2", "s3", "closedwon") } }),
    deal({ id: "d2", owner: "A", state: "won", amount: "2000", type: "newbusiness", extra: { deal_currency_code: "USD", amount_in_home_currency: "2700", days_to_close: "50", hs_analytics_source: "PAID_SEARCH", ...entered("s1", "s3", "closedwon") } }),
    deal({ id: "d3", owner: "A", state: "lost", amount: "500", type: "newbusiness", extra: { hs_analytics_source: "ORGANIC_SEARCH", ...entered("s1", "s2") } }),
    deal({ id: "d4", owner: "B", state: "won", amount: "3000", type: "existingbusiness", extra: { days_to_close: "40", ...entered("s1", "s2", "s3", "closedwon") } }),
    deal({ id: "d5", owner: "B", state: "lost", amount: "1000", type: "existingbusiness", extra: entered("s1") }),
    deal({ id: "d6", owner: "A", state: "won", amount: "500", type: "expansion", extra: { days_to_close: "20", ...entered("s1", "s2", "s3", "closedwon") } }),
    deal({ id: "d7", owner: "A", state: "open", amount: "4000", type: "newbusiness", extra: { closedate: endOfQuarterNoon(), hs_forecast_category: "COMMIT", ...entered("s1", "s2") } }),
    deal({ id: "d8", owner: "B", state: "open", amount: "6000", type: "newbusiness", extra: entered("s1") }),
    deal({ id: "d9", owner: "A", state: "open", amount: null, type: "newbusiness", extra: { closedate: iso(-400), ...entered("s1", "s2", "s3") } }),
  ]);
  // Calls: A logged 3 in the last 30 days and 1 older one; B logged 1.
  await seedCrmObjects(sql, orgId, "calls", [
    { hubspotId: "k1", properties: { hs_object_id: "k1", hubspot_owner_id: "A", hs_timestamp: iso(-1) } },
    { hubspotId: "k2", properties: { hs_object_id: "k2", hubspot_owner_id: "A", hs_timestamp: iso(-5) } },
    { hubspotId: "k3", properties: { hs_object_id: "k3", hubspot_owner_id: "A", hs_timestamp: iso(-10) } },
    { hubspotId: "k4", properties: { hs_object_id: "k4", hubspot_owner_id: "A", hs_timestamp: iso(-90) } },
    { hubspotId: "k5", properties: { hs_object_id: "k5", hubspot_owner_id: "B", hs_timestamp: iso(-2) } },
  ]);
  // Contacts created in the last 90 days: lead, opportunity, customer, subscriber; one older customer.
  await seedCrmObjects(sql, orgId, "contacts", [
    { hubspotId: "c1", properties: { hs_object_id: "c1", lifecyclestage: "lead", createdate: iso(-10), email: "a@x.com" } },
    { hubspotId: "c2", properties: { hs_object_id: "c2", lifecyclestage: "opportunity", createdate: iso(-20), email: "b@x.com" } },
    { hubspotId: "c3", properties: { hs_object_id: "c3", lifecyclestage: "customer", createdate: iso(-30), email: null } },
    { hubspotId: "c4", properties: { hs_object_id: "c4", lifecyclestage: "subscriber", createdate: iso(-40) } },
    { hubspotId: "c5", properties: { hs_object_id: "c5", lifecyclestage: "customer", createdate: iso(-400), email: "e@x.com" } },
  ]);
  return orgId;
}

/** A second org whose rows would change every org A number if they leaked in. */
export async function seedNoiseOrg(sql: postgres.Sql): Promise<string> {
  const orgId = await seedOrg(sql);
  await seedCrmObjects(sql, orgId, "deals", [
    deal({ id: "n1", owner: "A", state: "lost", amount: "99999", type: "existingbusiness" }),
    deal({ id: "n2", owner: "A", state: "open", amount: "99999", type: "newbusiness" }),
    deal({ id: "n3", owner: "B", state: "won", amount: "99999", type: "expansion" }),
  ]);
  await seedCrmObjects(sql, orgId, "calls", [{ hubspotId: "nk", properties: { hs_object_id: "nk", hubspot_owner_id: "A", hs_timestamp: iso(-1) } }]);
  return orgId;
}
