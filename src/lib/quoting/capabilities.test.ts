import { beforeEach, describe, expect, it, vi } from "vitest";

const modules = vi.hoisted(() => ({ value: { enabled: { revops: true, gtm: false, quoting: true }, quotingPricing: true } }));
vi.mock("@/lib/config/registry", () => ({ getOrgConfigSection: async () => modules.value }));

import { PricingDisabledError, assertPricingEnabled, getQuotingCapabilities, resolveQuotingCapabilities } from "./capabilities";

describe("pricing sub-capability gate", () => {
  beforeEach(() => {
    modules.value = { enabled: { revops: true, gtm: false, quoting: true }, quotingPricing: true };
  });

  it("is on only when quoting AND quotingPricing are on", () => {
    expect(resolveQuotingCapabilities({ enabled: { quoting: true }, quotingPricing: true })).toEqual({ quotingEnabled: true, pricingEnabled: true, priceBookEnabled: false });
    expect(resolveQuotingCapabilities({ enabled: { quoting: true }, quotingPricing: false }).pricingEnabled).toBe(false);
    expect(resolveQuotingCapabilities({ enabled: { quoting: false }, quotingPricing: true })).toEqual({ quotingEnabled: false, pricingEnabled: false, priceBookEnabled: false });
  });

  it("assert passes when both are on", async () => {
    await expect(assertPricingEnabled("org")).resolves.toBeUndefined();
    expect(await getQuotingCapabilities("org")).toEqual({ quotingEnabled: true, pricingEnabled: true, priceBookEnabled: false });
  });

  it("sub-capability off throws a typed pricing_off error", async () => {
    modules.value.quotingPricing = false;
    const err = await assertPricingEnabled("org").catch((e) => e);
    expect(err).toBeInstanceOf(PricingDisabledError);
    expect(err).toMatchObject({ code: "pricing_disabled", reason: "pricing_off" });
  });

  it("quoting off wins even when quotingPricing is true", async () => {
    modules.value.enabled.quoting = false;
    await expect(assertPricingEnabled("org")).rejects.toMatchObject({ code: "pricing_disabled", reason: "quoting_off" });
  });
});

describe("price book sub-capability gate", () => {
  it("is on only when quoting, pricing and the price book switch are all on", () => {
    expect(resolveQuotingCapabilities({ enabled: { quoting: true }, quotingPricing: true, quotingPriceBook: true }).priceBookEnabled).toBe(true);
    expect(resolveQuotingCapabilities({ enabled: { quoting: true }, quotingPricing: false, quotingPriceBook: true }).priceBookEnabled).toBe(false);
    expect(resolveQuotingCapabilities({ enabled: { quoting: false }, quotingPricing: true, quotingPriceBook: true }).priceBookEnabled).toBe(false);
    expect(resolveQuotingCapabilities({ enabled: { quoting: true }, quotingPricing: true }).priceBookEnabled).toBe(false);
  });
});
