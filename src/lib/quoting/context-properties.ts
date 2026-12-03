// The HubSpot properties the quote context always reads. Deal and company properties an active rule
// names are read as well (ruleReferencedProperties). Kept free of server imports so
// client components can use it.

export const DEAL_PROPERTIES = [
  "hubspot_owner_id",
  "dealname",
  "deal_currency_code",
  "dealtype",
  "amount",
  "closedate",
  "contract_start_date",
  "contract_end_date",
];

export const COMPANY_PROPERTIES = ["name", "country"];

export const LINE_ITEM_PROPERTIES = ["hs_sku", "name", "hs_product_id", "amount", "quantity", "price", "recurringbillingfrequency", "hs_discount_percentage", "discount", "hs_recurring_billing_start_date", "hs_recurring_billing_period", "hs_term_in_months"];

// HubSpot returns hs_object_id on every record read whether or not it is requested, so a condition
// on the record id also matches; the condition builder offers it alongside DEAL_PROPERTIES.
export const CONDITION_DEAL_PROPERTIES = [...DEAL_PROPERTIES, "hs_object_id"];
