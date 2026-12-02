/**
 * Centralized CRM field label resolution.
 *
 * Maps HubSpot API field names to human-readable display labels.
 * Used across all dashboard pages, filter bars, chart labels, and tables.
 *
 * Priority:
 *   1. Runtime schema from /api/schema (fetched via useFieldLabels hook)
 *   2. Static FIELD_LABEL_MAP below (covers the most common fields)
 *   3. Auto-label fallback: strip "hs_" prefix, convert snake_case → Title Case
 */

/**
 * Static map of common HubSpot field API names → display labels.
 * This covers the fields we use most across dashboards so labels work
 * even before the schema API responds.
 */
export const FIELD_LABEL_MAP: Record<string, string> = {
  // ─── Deal fields ──────────────────────────────────────────────
  dealname: "Deal Name",
  amount: "Amount",
  dealstage: "Deal Stage",
  pipeline: "Pipeline",
  closedate: "Close Date",
  createdate: "Create Date",
  hubspot_owner_id: "Owner",
  hs_forecast_category: "Forecast Category",
  hs_deal_stage_probability: "Probability",
  hs_arr: "ARR",
  hs_mrr: "MRR",
  hs_is_closed_won: "Is Closed Won",
  hs_is_closed: "Is Closed",
  hs_deal_type: "Deal Type",
  deal_currency_code: "Currency",
  days_to_close: "Days to Close",
  hs_closed_amount_in_home_currency: "Amount (Home Currency)",
  hs_acv: "ACV",
  hs_tcv: "TCV",
  hs_priority: "Priority",
  description: "Description",
  notes_last_updated: "Last Activity Date",

  // ─── Contact fields ──────────────────────────────────────────
  email: "Email",
  firstname: "First Name",
  lastname: "Last Name",
  phone: "Phone",
  company: "Company",
  jobtitle: "Job Title",
  lifecyclestage: "Lifecycle Stage",
  hs_lead_status: "Lead Status",
  country: "Country",
  city: "City",
  state: "State",
  zip: "Zip Code",
  address: "Street Address",
  hs_email_domain: "Email Domain",

  // ─── Company fields ──────────────────────────────────────────
  name: "Company Name",
  domain: "Domain",
  industry: "Industry",
  numberofemployees: "Number of Employees",
  annualrevenue: "Annual Revenue",
  website: "Website",
  type: "Type",

  // ─── Ticket fields ───────────────────────────────────────────
  subject: "Subject",
  content: "Description",
  hs_pipeline: "Pipeline",
  hs_pipeline_stage: "Pipeline Stage",
  hs_ticket_priority: "Priority",
  hs_ticket_category: "Category",
};

/**
 * Convert a snake_case API name to a Title Case label.
 * Strips the "hs_" prefix if present.
 *
 * Examples:
 *   "hs_recurring_billing_period" → "Recurring Billing Period"
 *   "custom_field_name"           → "Custom Field Name"
 *   "dealname"                    → "Dealname" (no underscores = single word)
 */
export function autoLabel(name: string): string {
  return name
    .replace(/^hs_/, "")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Resolve a CRM field API name to a human-readable display label.
 *
 * @param apiName      The HubSpot API field name (e.g. "closedate")
 * @param schemaLabels Optional runtime labels from /api/schema (takes priority)
 * @returns            The display label (e.g. "Close Date")
 */
export function resolveFieldLabel(
  apiName: string,
  schemaLabels?: Record<string, string>
): string {
  // 1. Runtime schema labels (from HubSpot API, most accurate)
  if (schemaLabels?.[apiName]) return schemaLabels[apiName];
  // 2. Static map (covers common fields)
  if (FIELD_LABEL_MAP[apiName]) return FIELD_LABEL_MAP[apiName];
  // 3. Auto-generate from API name
  return autoLabel(apiName);
}
