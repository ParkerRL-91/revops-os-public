import type { RecipeConfig } from "@/types";
import { and, count, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { organizations, recipes } from "@/lib/db/schema";
import { reports } from "@/lib/db/reports-schema";

// ─── Default Recipe Configs ──────────────────────────────────────

const openPipelineByRep: RecipeConfig = {
  baseObject: "deals",
  joins: [],
  fields: [],
  computedFields: [],
  filters: {
    operator: "AND",
    rules: [
      { field: "deals.hs_is_closed", op: "eq", value: "false" },
    ],
  },
  groupBy: ["deals.hubspot_owner_id"],
  orderBy: [{ field: "total_amount", direction: "DESC" }],
  aggregations: [
    { field: "deals.amount", function: "SUM", alias: "total_amount" },
    { field: "deals.hs_object_id", function: "COUNT", alias: "deal_count" },
  ],
  having: null,
  limit: null,
  schedule: null,
  changeAlertThreshold: null,
};

const dealsClosingThisQuarter: RecipeConfig = {
  baseObject: "deals",
  joins: [],
  fields: [
    { object: "deals", property: "dealname", alias: "dealname" },
    { object: "deals", property: "amount", alias: "amount" },
    { object: "deals", property: "dealstage", alias: "dealstage" },
    { object: "deals", property: "closedate", alias: "closedate" },
    { object: "deals", property: "hubspot_owner_id", alias: "hubspot_owner_id" },
  ],
  computedFields: [],
  filters: {
    operator: "AND",
    rules: [
      { field: "deals.closedate", op: "this_quarter", value: "" },
    ],
  },
  groupBy: [],
  orderBy: [{ field: "closedate", direction: "ASC" }],
  aggregations: [],
  having: null,
  limit: null,
  schedule: null,
  changeAlertThreshold: null,
};

const staleDeals: RecipeConfig = {
  baseObject: "deals",
  joins: [],
  fields: [
    { object: "deals", property: "dealname", alias: "dealname" },
    { object: "deals", property: "amount", alias: "amount" },
    { object: "deals", property: "dealstage", alias: "dealstage" },
    { object: "deals", property: "hubspot_owner_id", alias: "hubspot_owner_id" },
  ],
  computedFields: [
    {
      alias: "days_since_modified",
      expression: "",
      sqlFunction: "DATE_DIFF",
      args: [
        { type: "field", value: "hs_lastmodifieddate", object: "deals" },
        { type: "expression", value: "NOW()" },
      ],
    },
  ],
  filters: {
    operator: "AND",
    rules: [
      { field: "deals.hs_is_closed", op: "eq", value: "false" },
    ],
  },
  groupBy: [],
  orderBy: [{ field: "days_since_modified", direction: "DESC" }],
  aggregations: [],
  having: null,
  limit: null,
  schedule: null,
  changeAlertThreshold: null,
};

const pipelineByIndustry: RecipeConfig = {
  baseObject: "deals",
  joins: [
    { object: "companies", via: "associations", joinType: "LEFT" },
  ],
  fields: [],
  computedFields: [],
  filters: {
    operator: "AND",
    rules: [
      { field: "deals.hs_is_closed", op: "eq", value: "false" },
    ],
  },
  groupBy: ["companies.industry"],
  orderBy: [{ field: "total_amount", direction: "DESC" }],
  aggregations: [
    { field: "deals.amount", function: "SUM", alias: "total_amount" },
    { field: "deals.hs_object_id", function: "COUNT", alias: "deal_count" },
  ],
  having: null,
  limit: null,
  schedule: null,
  changeAlertThreshold: null,
};

const contactLifecycleFunnel: RecipeConfig = {
  baseObject: "contacts",
  joins: [],
  fields: [],
  computedFields: [],
  filters: {
    operator: "AND",
    rules: [],
  },
  groupBy: ["contacts.lifecyclestage"],
  orderBy: [{ field: "contact_count", direction: "DESC" }],
  aggregations: [
    { field: "contacts.hs_object_id", function: "COUNT", alias: "contact_count" },
  ],
  having: null,
  limit: null,
  schedule: null,
  changeAlertThreshold: null,
};

const winLossMonthly: RecipeConfig = {
  baseObject: "deals",
  joins: [],
  fields: [],
  computedFields: [
    {
      alias: "close_month",
      expression: "",
      sqlFunction: "DATE_TRUNC",
      args: [
        { type: "field", value: "closedate", object: "deals" },
        { type: "literal", value: "month" },
      ],
    },
  ],
  filters: {
    operator: "AND",
    rules: [
      { field: "deals.hs_is_closed", op: "eq", value: "true" },
    ],
  },
  groupBy: ["deals.hs_is_closed_won"],
  orderBy: [{ field: "close_month", direction: "ASC" }],
  aggregations: [
    { field: "deals.hs_object_id", function: "COUNT", alias: "deal_count" },
  ],
  having: null,
  limit: null,
  schedule: null,
  changeAlertThreshold: null,
};

// ─── Default Recipe Definitions ──────────────────────────────────

interface DefaultRecipeDef {
  name: string;
  description: string;
  config: RecipeConfig;
}

const DEFAULT_RECIPES: DefaultRecipeDef[] = [
  {
    name: "Open Pipeline by Rep",
    description:
      "Shows open pipeline value grouped by sales rep, with total deal amount and count.",
    config: openPipelineByRep,
  },
  {
    name: "Deals Closing This Quarter",
    description:
      "Lists all deals with close dates in the current quarter, including stage and owner.",
    config: dealsClosingThisQuarter,
  },
  {
    name: "Stale Deals (oldest first)",
    description:
      "Identifies open deals sorted by how long since they were last modified — stale deals appear first.",
    config: staleDeals,
  },
  {
    name: "Pipeline by Industry",
    description:
      "Breaks down open pipeline value by associated company industry via LEFT JOIN.",
    config: pipelineByIndustry,
  },
  {
    name: "Contact Lifecycle Funnel",
    description:
      "Counts contacts at each lifecycle stage to visualize the marketing/sales funnel.",
    config: contactLifecycleFunnel,
  },
  {
    name: "Win/Loss Monthly",
    description:
      "Monthly breakdown of closed-won vs closed-lost deals, grouped by close month and outcome.",
    config: winLossMonthly,
  },
];

// ─── Insertion Functions ──────────────────────────────────────────

/**
 * Create the 6 default recipes for an organization, once. The org row's
 * recipes_seeded_at is claimed in the same transaction as the inserts, so
 * concurrent callers block on the row lock and the loser sees the claim taken,
 * and a failed insert rolls the claim back. An org that already has recipes is
 * marked seeded without inserting anything, and deleted defaults never return.
 * Returns a map of recipe name -> recipe id for use in creating reports; empty
 * when nothing was seeded.
 */
export async function createDefaultRecipes(
  orgId: string
): Promise<Record<string, string>> {
  return db.transaction(async (tx) => {
    const claimed = await tx
      .update(organizations)
      .set({ recipesSeededAt: new Date() })
      .where(and(eq(organizations.id, orgId), isNull(organizations.recipesSeededAt)))
      .returning({ id: organizations.id });
    if (claimed.length === 0) return {};

    const [{ n }] = await tx
      .select({ n: count() })
      .from(recipes)
      .where(eq(recipes.orgId, orgId));
    if (n > 0) return {};

    const recipeIds: Record<string, string> = {};
    for (const def of DEFAULT_RECIPES) {
      const [inserted] = await tx
        .insert(recipes)
        .values({
          orgId,
          name: def.name,
          description: def.description,
          config: def.config,
          // Seeded recipes are on-demand, not auto-scheduled: scheduleEnabled
          // defaults false and nextRunAt is null, so a stored cron string here
          // would only be a misleading label the cron endpoint never acts on.
          // Users opt in via the wizard's schedule step.
        })
        .returning();

      recipeIds[def.name] = inserted.id;
    }
    return recipeIds;
  });
}

/**
 * Create a default report for each recipe.
 */
export async function createDefaultReports(
  orgId: string,
  recipeIds: Record<string, string>
): Promise<void> {
  for (const [name, recipeId] of Object.entries(recipeIds)) {
    await db.insert(reports).values({
      orgId,
      name,
      description: `Auto-generated report for "${name}" recipe.`,
      sourceType: "recipe",
      recipeId,
      columns: [],
      displayMode: "table",
    });
  }
}
