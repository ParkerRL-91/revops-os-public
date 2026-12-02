/**
 * Pricing sub-capability gate.
 * Pricing is live only while the Quoting module is on AND modules.quotingPricing is true;
 * the schema does not tie the two together, so every reader derives it here.
 */
import { getOrgConfigSection } from "@/lib/config/registry";

export type PricingDisabledReason = "quoting_off" | "pricing_off";

export class PricingDisabledError extends Error {
  readonly code = "pricing_disabled" as const;
  constructor(readonly reason: PricingDisabledReason) {
    super(
      reason === "quoting_off"
        ? "The Quoting module is not enabled for this organization."
        : "The Quoting pricing engine is not enabled for this organization."
    );
    this.name = "PricingDisabledError";
  }
}

export interface QuotingCapabilities {
  quotingEnabled: boolean;
  pricingEnabled: boolean;
  /** The product price book: only while pricing is on and modules.quotingPriceBook is true. */
  priceBookEnabled: boolean;
}

export function resolveQuotingCapabilities(modules: {
  enabled: { quoting?: boolean };
  quotingPricing: boolean;
  quotingPriceBook?: boolean;
}): QuotingCapabilities {
  const quotingEnabled = Boolean(modules.enabled.quoting);
  const pricingEnabled = quotingEnabled && Boolean(modules.quotingPricing);
  return { quotingEnabled, pricingEnabled, priceBookEnabled: pricingEnabled && Boolean(modules.quotingPriceBook) };
}

export async function getQuotingCapabilities(orgId: string): Promise<QuotingCapabilities> {
  return resolveQuotingCapabilities(await getOrgConfigSection(orgId, "modules"));
}

export async function assertPricingEnabled(orgId: string): Promise<void> {
  const caps = await getQuotingCapabilities(orgId);
  if (!caps.quotingEnabled) throw new PricingDisabledError("quoting_off");
  if (!caps.pricingEnabled) throw new PricingDisabledError("pricing_off");
}
