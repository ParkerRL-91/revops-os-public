/**
 * Built-in data quality check definitions.
 *
 * Each check has a unique key, metadata, and a SQL-based implementation
 * that counts failing records from the crm_objects table.
 *
 * The engine runs each check's SQL, compares failing vs total records,
 * and produces a per-check score (0-100) and sample of failing records.
 */

import {
  DEAL_TYPE_PROPERTY,
  DEAL_TYPE_PROPERTY_FALLBACK,
  IS_CLOSED_WON_PROPERTY,
  IS_CLOSED_PROPERTY,
} from "@/lib/bookings/properties";

export interface BuiltInCheckDef {
  key: string;
  name: string;
  description: string;
  category: "completeness" | "consistency" | "timeliness" | "validity" | "uniqueness";
  objectType: string;
  severity: "error" | "warning" | "info";
  /**
   * SQL WHERE clause that matches FAILING records.
   * Uses $1 for org_id and $2 for object_type.
   * The engine wraps this in: SELECT ... FROM crm_objects WHERE org_id=$1 AND object_type=$2 AND ({failClause})
   */
  failClause: string;
}

export const BUILT_IN_CHECKS: BuiltInCheckDef[] = [
  // ── Completeness ────────────────────────────────────────────────
  {
    key: "deal_missing_amount",
    name: "Deals missing amount",
    description: "Deals with no dollar amount set — these won't appear in revenue reports or pipeline calculations.",
    category: "completeness",
    objectType: "deals",
    severity: "error",
    failClause: `(properties->>'amount' IS NULL OR properties->>'amount' = '' OR properties->>'amount' = '0')`,
  },
  {
    key: "deal_missing_close_date",
    name: "Deals missing close date",
    description: "Deals with no expected close date — forecasting and pipeline movement can't account for these.",
    category: "completeness",
    objectType: "deals",
    severity: "error",
    failClause: `(properties->>'closedate' IS NULL OR properties->>'closedate' = '')`,
  },
  {
    key: "deal_missing_owner",
    name: "Deals missing owner",
    description: "Deals with no assigned owner — these won't appear in rep scorecards or team rollups.",
    category: "completeness",
    objectType: "deals",
    severity: "warning",
    failClause: `(properties->>'hubspot_owner_id' IS NULL OR properties->>'hubspot_owner_id' = '')`,
  },
  {
    key: "deal_missing_stage",
    name: "Deals missing stage",
    description: "Deals with no pipeline stage — can't calculate conversion rates, velocity, or pipeline by stage.",
    category: "completeness",
    objectType: "deals",
    severity: "error",
    failClause: `(properties->>'dealstage' IS NULL OR properties->>'dealstage' = '')`,
  },
  {
    key: "deal_missing_pipeline",
    name: "Deals missing pipeline",
    description: "Deals not assigned to a pipeline — multi-pipeline orgs can't segment reporting without this.",
    category: "completeness",
    objectType: "deals",
    severity: "warning",
    failClause: `(properties->>'pipeline' IS NULL OR properties->>'pipeline' = '')`,
  },
  {
    key: "deal_missing_deal_type",
    name: "Deals missing deal type",
    description: "Deals with no type (new business, renewal, expansion) — revenue segmentation by motion is impossible.",
    category: "completeness",
    objectType: "deals",
    severity: "warning",
    failClause: `(properties->>'${DEAL_TYPE_PROPERTY}' IS NULL OR properties->>'${DEAL_TYPE_PROPERTY}' = '')`,
  },
  {
    key: "contact_missing_email",
    name: "Contacts missing email",
    description: "Contacts with no email address — can't be reached via email campaigns or matched for enrichment.",
    category: "completeness",
    objectType: "contacts",
    severity: "warning",
    failClause: `(properties->>'email' IS NULL OR properties->>'email' = '')`,
  },
  {
    key: "contact_missing_lifecycle_stage",
    name: "Contacts missing lifecycle stage",
    description: "Contacts with no lifecycle stage — funnel conversion reporting (MQL → SQL → Customer) is incomplete.",
    category: "completeness",
    objectType: "contacts",
    severity: "warning",
    failClause: `(properties->>'lifecyclestage' IS NULL OR properties->>'lifecyclestage' = '')`,
  },
  {
    key: "company_missing_domain",
    name: "Companies missing domain",
    description: "Companies with no website domain — primary key for dedup, enrichment, and account matching.",
    category: "completeness",
    objectType: "companies",
    severity: "warning",
    failClause: `(properties->>'domain' IS NULL OR properties->>'domain' = '')`,
  },

  // ── Consistency ─────────────────────────────────────────────────
  {
    key: "deal_closed_won_no_amount",
    name: "Closed-won deals with $0 amount",
    description: "Deals marked as won but with zero or missing revenue — inflates win rate without contributing to bookings.",
    category: "consistency",
    objectType: "deals",
    severity: "error",
    failClause: `properties->>'${IS_CLOSED_WON_PROPERTY}' = 'true' AND (properties->>'amount' IS NULL OR properties->>'amount' = '' OR properties->>'amount' = '0')`,
  },
  {
    key: "deal_closed_won_no_close_date",
    name: "Closed-won deals with no close date",
    description: "Won deals without a close date — revenue can't be attributed to a period for bookings, quota, or rev-rec.",
    category: "consistency",
    objectType: "deals",
    severity: "error",
    failClause: `properties->>'${IS_CLOSED_WON_PROPERTY}' = 'true' AND (properties->>'closedate' IS NULL OR properties->>'closedate' = '')`,
  },
  {
    key: "deal_closed_future_date",
    name: "Closed deals with future close date",
    description: "Deals already closed but with a close date in the future — likely data entry error.",
    category: "consistency",
    objectType: "deals",
    severity: "warning",
    failClause: `properties->>'${IS_CLOSED_PROPERTY}' = 'true' AND (properties->>'closedate')::timestamptz > NOW()`,
  },
  {
    key: "deal_closed_lost_no_reason",
    name: "Closed-lost deals with no loss reason",
    description: "Lost deals without a reason — makes win/loss analysis impossible for product and sales strategy.",
    category: "consistency",
    objectType: "deals",
    severity: "warning",
    failClause: `properties->>'${IS_CLOSED_PROPERTY}' = 'true' AND (properties->>'${IS_CLOSED_WON_PROPERTY}' IS NULL OR properties->>'${IS_CLOSED_WON_PROPERTY}' != 'true') AND (properties->>'closed_lost_reason' IS NULL OR properties->>'closed_lost_reason' = '')`,
  },
  {
    key: "deal_negative_amount",
    name: "Deals with negative amount",
    description: "Deals with a negative dollar value — unless this is a credit or refund, it's a data entry error.",
    category: "consistency",
    objectType: "deals",
    severity: "error",
    failClause: `properties->>'amount' IS NOT NULL AND properties->>'amount' != '' AND NULLIF(properties->>'amount', '')::numeric < 0`,
  },

  // ── Timeliness ──────────────────────────────────────────────────
  {
    key: "deal_stale_open",
    name: "Stale open deals (30+ days no update)",
    description: "Open deals not updated in over 30 days — may be abandoned or need rep follow-up.",
    category: "timeliness",
    objectType: "deals",
    severity: "warning",
    failClause: `(properties->>'${IS_CLOSED_PROPERTY}' IS NULL OR properties->>'${IS_CLOSED_PROPERTY}' != 'true') AND last_modified_at < NOW() - INTERVAL '30 days'`,
  },
  {
    key: "deal_past_due_close_date",
    name: "Open deals past close date",
    description: "Open deals whose expected close date has passed — these need to be updated or closed out.",
    category: "timeliness",
    objectType: "deals",
    severity: "error",
    failClause: `(properties->>'${IS_CLOSED_PROPERTY}' IS NULL OR properties->>'${IS_CLOSED_PROPERTY}' != 'true') AND (properties->>'closedate') IS NOT NULL AND (properties->>'closedate')::timestamptz < NOW()`,
  },
  {
    key: "deal_pipeline_rot",
    name: "Open deals 30+ days past close date",
    description: "Pipeline rot — open deals whose close date passed over 30 days ago. These inflate pipeline and should be re-dated or closed.",
    category: "timeliness",
    objectType: "deals",
    severity: "error",
    failClause: `(properties->>'${IS_CLOSED_PROPERTY}' IS NULL OR properties->>'${IS_CLOSED_PROPERTY}' != 'true') AND (properties->>'closedate') IS NOT NULL AND (properties->>'closedate')::timestamptz < NOW() - INTERVAL '30 days'`,
  },
  {
    key: "deal_far_future_close_date",
    name: "Deals with close date 12+ months out",
    description: "Open deals with a close date more than a year away — likely placeholder dates that pollute long-range forecasting.",
    category: "timeliness",
    objectType: "deals",
    severity: "info",
    failClause: `(properties->>'${IS_CLOSED_PROPERTY}' IS NULL OR properties->>'${IS_CLOSED_PROPERTY}' != 'true') AND (properties->>'closedate') IS NOT NULL AND (properties->>'closedate')::timestamptz > NOW() + INTERVAL '365 days'`,
  },

  // ── Validity ────────────────────────────────────────────────────
  {
    key: "contact_invalid_email",
    name: "Contacts with invalid email format",
    description: "Contacts whose email doesn't match a basic email pattern — likely bad data or test records.",
    category: "validity",
    objectType: "contacts",
    severity: "warning",
    failClause: `properties->>'email' IS NOT NULL AND properties->>'email' != '' AND properties->>'email' !~ '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$'`,
  },
  {
    key: "contact_personal_email_on_company",
    name: "Contacts with personal email domains",
    description: "Contacts using gmail.com, yahoo.com, hotmail.com, etc. — may indicate bad data on B2B accounts.",
    category: "validity",
    objectType: "contacts",
    severity: "info",
    failClause: `properties->>'email' IS NOT NULL AND properties->>'email' != '' AND (
      properties->>'email' ~* '@(gmail|yahoo|hotmail|outlook|aol|icloud|live|msn|me)\\.com$'
    )`,
  },
  {
    key: "deal_amount_outlier",
    name: "Deal amount outliers (>10× median)",
    description: "Deals with amounts drastically higher than the median — likely typos (e.g. $100K entered as $1M). One outlier can swing an entire forecast.",
    category: "validity",
    objectType: "deals",
    severity: "warning",
    // Non-correlated subquery: reference the bound $1 org param + literal
    // object_type rather than correlating to the outer crm_objects row. A
    // correlation would re-run the PERCENTILE_CONT aggregation once per outer
    // row (O(n^2)) — the same hang class fixed for the uniqueness checks below.
    failClause: `NULLIF(properties->>'amount', '')::numeric > (
      SELECT PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY NULLIF(properties->>'amount', '')::numeric) * 10
      FROM crm_objects
      WHERE org_id = $1 AND object_type = 'deals'
        AND NULLIF(properties->>'amount', '')::numeric > 0
    )`,
  },
  {
    key: "company_name_garbage",
    name: "Companies with suspicious names",
    description: "Company names that look like test data, URLs, or placeholders — breaks account matching and reporting.",
    category: "validity",
    objectType: "companies",
    severity: "info",
    failClause: `properties->>'name' IS NOT NULL AND (
      LOWER(properties->>'name') IN ('test', 'unknown', 'n/a', 'none', 'tbd', 'temp', 'placeholder', 'asdf', 'xxx')
      OR properties->>'name' ~ '^https?://'
      OR LENGTH(properties->>'name') <= 1
    )`,
  },
  {
    key: "deal_subscription_missing_contract_dates",
    name: "Subscription deals missing contract dates",
    description: "Renewal or subscription deals without start/end dates — rev-rec engine can't recognize revenue without contract boundaries.",
    category: "validity",
    objectType: "deals",
    severity: "warning",
    failClause: `(properties->>'${DEAL_TYPE_PROPERTY}' = 'existingbusiness' OR properties->>'${DEAL_TYPE_PROPERTY_FALLBACK}' = 'existingbusiness') AND (
      (properties->>'contract_start_date' IS NULL OR properties->>'contract_start_date' = '')
      OR (properties->>'contract_end_date' IS NULL OR properties->>'contract_end_date' = '')
    )`,
  },

  // ── Uniqueness ──────────────────────────────────────────────────
  // These subqueries reference the bound $1 (org id) and a literal object_type
  // instead of correlating to the outer crm_objects row (e.g. `dup.org_id =
  // crm_objects.org_id`). A correlated subquery forces Postgres to re-run the
  // GROUP BY/HAVING aggregation once per outer row — O(n^2) — which hung the
  // Data Quality run for minutes against 15k real contacts. Keeping
  // the subquery non-correlated lets Postgres compute the duplicate-key set once.
  {
    key: "company_duplicate_name",
    name: "Companies with duplicate names",
    description: "Multiple company records sharing the same name — may need to be merged.",
    category: "uniqueness",
    objectType: "companies",
    severity: "info",
    failClause: `properties->>'name' IN (
      SELECT properties->>'name' FROM crm_objects
      WHERE org_id = $1 AND object_type = 'companies'
        AND properties->>'name' IS NOT NULL AND properties->>'name' != ''
      GROUP BY properties->>'name'
      HAVING COUNT(*) > 1
    )`,
  },
  {
    key: "company_duplicate_domain",
    name: "Companies with duplicate domains",
    description: "Multiple companies sharing the same website domain — splits revenue attribution and account-level reporting.",
    category: "uniqueness",
    objectType: "companies",
    severity: "warning",
    failClause: `properties->>'domain' IS NOT NULL AND properties->>'domain' != '' AND properties->>'domain' IN (
      SELECT properties->>'domain' FROM crm_objects
      WHERE org_id = $1 AND object_type = 'companies'
        AND properties->>'domain' IS NOT NULL AND properties->>'domain' != ''
      GROUP BY properties->>'domain'
      HAVING COUNT(*) > 1
    )`,
  },
  {
    key: "contact_duplicate_email",
    name: "Contacts with duplicate email",
    description: "Multiple contacts sharing the same email — same person counted multiple times breaks attribution, scoring, and outreach.",
    category: "uniqueness",
    objectType: "contacts",
    severity: "warning",
    failClause: `properties->>'email' IS NOT NULL AND properties->>'email' != '' AND properties->>'email' IN (
      SELECT properties->>'email' FROM crm_objects
      WHERE org_id = $1 AND object_type = 'contacts'
        AND properties->>'email' IS NOT NULL AND properties->>'email' != ''
      GROUP BY properties->>'email'
      HAVING COUNT(*) > 1
    )`,
  },
];
