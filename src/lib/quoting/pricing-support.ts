/**
 * Route-facing pricing helpers: the HubSpot adapter for pricing reads and writes, and
 * the parser for the preview endpoint's optional unsaved-rules override.
 */
import type { HubSpotClient } from "@/lib/hubspot/client";
import { hubspotExportClient } from "./pdf/export";
import type { PushHubSpot } from "./line-push";
import type { PricingHubSpot } from "./pricing";
import { validatePricingRule } from "./rules/pricing";
import type { PricingRuleInput } from "./rules/types";

export function hubspotPricingClient(client: HubSpotClient): PricingHubSpot {
  return { ...hubspotExportClient(client), batchUpdateLineItems: (inputs) => client.batchUpdateLineItems(inputs) };
}

/** `null` when no override was sent; otherwise either the parsed rules or the validation messages. */
export function parseRulesOverride(raw: string | null): { overrides?: PricingRuleInput[]; error?: string[] } | null {
  if (raw === null || raw.trim() === "") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return { error: [`rules: not valid JSON: ${(err as Error).message}`] };
  }
  if (!Array.isArray(parsed)) return { error: ["rules: must be a JSON array of pricing documents"] };
  const errors: string[] = [];
  parsed.forEach((doc, i) => {
    const result = validatePricingRule(doc);
    if (!result.valid) errors.push(...result.errors.map((m: string) => `rules[${i}].${m}`));
  });
  if (errors.length) return { error: errors };
  return { overrides: parsed.map((doc, i) => ({ ...(doc as object), priority: i }) as PricingRuleInput) };
}

/** Everything a line push reads and writes. There is deliberately no deal update. */
export function hubspotPushClient(client: HubSpotClient): PushHubSpot {
  return {
    ...hubspotPricingClient(client),
    getObjects: (objectType, options) => client.getObjects(objectType, options),
    getProperties: (objectType) => client.getProperties(objectType),
    batchReadObjects: (objectType, ids, properties) => client.batchReadObjects(objectType, ids, properties),
    createLineItemOnDeal: (dealId, properties) => client.createLineItemOnDeal(dealId, properties),
    batchArchiveLineItems: (ids) => client.batchArchiveLineItems(ids),
  };
}
