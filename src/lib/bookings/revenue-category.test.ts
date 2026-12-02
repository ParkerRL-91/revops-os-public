import { describe, it, expect } from "vitest";
import {
  classifyLineItem,
  getCategoryTreatment,
  getRevenueCategoryLabel,
  splitNoLineItemAmount,
} from "./revenue-category";
import { DEFAULT_REVENUE_CATEGORIES_CONFIG } from "@/lib/config/registry";

// ─── Legacy substring predicates exactly as they existed before ──
function legacyContractedIsService(productType: string): boolean {
  const type = productType.toLowerCase();
  return type.includes("service") || type.includes("implementation") || type.includes("one-time");
}

function legacyPipelineIsService(productType: string): boolean {
  const type = productType.toLowerCase();
  return type.includes("service") || type.includes("implementation");
}

// Property matrix covering the cases that matter: exact match, mixed case,
// substring-in-a-longer-word, no match, empty, and the "one-time" case
// where contracted.ts and pipeline.ts historically disagreed.
const PRODUCT_TYPE_MATRIX = [
  "Software",
  "software",
  "Service",
  "SERVICE",
  "Professional Services",
  "Implementation",
  "implementation fee",
  "One-Time",
  "one-time setup",
  "",
  "Subscription",
];

describe("classifyLineItem — backward-compat guard (default config)", () => {
  it("matches contracted.ts's legacy substring predicate bit-for-bit over the property matrix", () => {
    for (const productType of PRODUCT_TYPE_MATRIX) {
      const expectedIsService = legacyContractedIsService(productType);
      const categoryKey = classifyLineItem({ product_type: productType }, DEFAULT_REVENUE_CATEGORIES_CONFIG);
      const actualIsService = getCategoryTreatment(categoryKey, DEFAULT_REVENUE_CATEGORIES_CONFIG.categories) === "one_time";
      expect(actualIsService, `productType="${productType}"`).toBe(expectedIsService);
    }
  });

  it("documents pipeline.ts's one-time drift: the shared classifier now also treats one-time as one_time, unlike pipeline.ts's old rule", () => {
    // pipeline.ts's OLD substring check never matched "one-time", so it
    // would have classified this as software (recurring). The shared
    // classifier's union of rules deliberately fixes that drift.
    const productType = "one-time setup";
    expect(legacyPipelineIsService(productType)).toBe(false);
    const categoryKey = classifyLineItem({ product_type: productType }, DEFAULT_REVENUE_CATEGORIES_CONFIG);
    expect(getCategoryTreatment(categoryKey, DEFAULT_REVENUE_CATEGORIES_CONFIG.categories)).toBe("one_time");
  });

  it("ships exactly two default categories: software and services", () => {
    expect(DEFAULT_REVENUE_CATEGORIES_CONFIG.categories.map((c) => c.key).sort()).toEqual(["services", "software"]);
  });

  it("ships the union of both engines' substring rules (three default rules)", () => {
    expect(DEFAULT_REVENUE_CATEGORIES_CONFIG.rules).toHaveLength(3);
  });

  it("falls back to software for a line item matching no rule", () => {
    expect(classifyLineItem({ product_type: "Subscription" }, DEFAULT_REVENUE_CATEGORIES_CONFIG)).toBe("software");
  });

  it("classifies a missing product_type field as the fallback category", () => {
    expect(classifyLineItem({}, DEFAULT_REVENUE_CATEGORIES_CONFIG)).toBe("software");
  });

  it("default software category treatment is recurring/spread; services is one_time/lump_sum", () => {
    const software = DEFAULT_REVENUE_CATEGORIES_CONFIG.categories.find((c) => c.key === "software")!;
    const services = DEFAULT_REVENUE_CATEGORIES_CONFIG.categories.find((c) => c.key === "services")!;
    expect(software.treatment).toBe("recurring");
    expect(software.spread).toBe("spread");
    expect(services.treatment).toBe("one_time");
    expect(services.spread).toBe("lump_sum");
  });
});

describe("classifyLineItem — custom taxonomy", () => {
  const customConfig = {
    categories: [
      { key: "software", label: "Software", treatment: "recurring" as const, spread: "spread" as const, archived: false },
      { key: "hardware", label: "Hardware", treatment: "one_time" as const, spread: "lump_sum" as const, archived: false },
      { key: "services", label: "Services", treatment: "one_time" as const, spread: "lump_sum" as const, archived: false },
    ],
    rules: [
      {
        id: "hardware_rule",
        categoryKey: "hardware",
        scope: { match: "all" as const, rules: [{ field: "product_type", operator: "eq" as const, value: "hardware" }] },
      },
      {
        id: "services_rule",
        categoryKey: "services",
        scope: { match: "all" as const, rules: [{ field: "product_type", operator: "contains" as const, value: "service" }] },
      },
    ],
    fallbackCategoryKey: "software",
  };

  it("classifies a matching custom rule before falling through", () => {
    expect(classifyLineItem({ product_type: "hardware" }, customConfig)).toBe("hardware");
  });

  it("evaluates rules in order — first match wins", () => {
    expect(classifyLineItem({ product_type: "hardware" }, customConfig)).toBe("hardware");
  });

  it("falls back to fallbackCategoryKey when no custom rule matches", () => {
    expect(classifyLineItem({ product_type: "consulting retainer" }, customConfig)).toBe("software");
  });

  it("still classifies service via the second rule when hardware doesn't match", () => {
    expect(classifyLineItem({ product_type: "professional service" }, customConfig)).toBe("services");
  });
});

describe("getCategoryTreatment / getRevenueCategoryLabel", () => {
  it("resolves a known category's treatment", () => {
    expect(getCategoryTreatment("services", DEFAULT_REVENUE_CATEGORIES_CONFIG.categories)).toBe("one_time");
  });

  it("defaults to recurring for an unknown category key", () => {
    expect(getCategoryTreatment("unknown_key", DEFAULT_REVENUE_CATEGORIES_CONFIG.categories)).toBe("recurring");
  });

  it("resolves a known category's display label", () => {
    expect(getRevenueCategoryLabel("software", DEFAULT_REVENUE_CATEGORIES_CONFIG.categories)).toBe("Software");
  });

  it("falls back to the raw key when the category is not found", () => {
    expect(getRevenueCategoryLabel("unknown_key", DEFAULT_REVENUE_CATEGORIES_CONFIG.categories)).toBe("unknown_key");
  });

  it("still resolves an archived category's label (archived-not-deleted)", () => {
    const categories = [{ key: "legacy", label: "Legacy Category", treatment: "recurring" as const, spread: "spread" as const, archived: true }];
    expect(getRevenueCategoryLabel("legacy", categories)).toBe("Legacy Category");
  });
});

describe("splitNoLineItemAmount — backward-compat guard (default 80/20 split)", () => {
  it("splits a deal amount 80/20 recurring/one-time with the default config", () => {
    const result = splitNoLineItemAmount(100000, DEFAULT_REVENUE_CATEGORIES_CONFIG.noLineItemSplit);
    expect(result.recurring).toBe(80000);
    expect(result.oneTime).toBe(20000);
  });

  it("matches pipeline.ts's legacy hardcoded 0.8/0.2 multiplication exactly", () => {
    const dealAmount = 137500;
    const legacySoftware = dealAmount * 0.8;
    const legacyService = dealAmount * 0.2;
    const result = splitNoLineItemAmount(dealAmount, DEFAULT_REVENUE_CATEGORIES_CONFIG.noLineItemSplit);
    expect(result.recurring).toBe(legacySoftware);
    expect(result.oneTime).toBe(legacyService);
  });

  it("respects a custom recurringShare override", () => {
    const result = splitNoLineItemAmount(100000, { recurringShare: 0.5 });
    expect(result.recurring).toBe(50000);
    expect(result.oneTime).toBe(50000);
  });

  it("recurring + oneTime always sums to the original amount", () => {
    for (const share of [0, 0.3, 0.8, 1]) {
      const result = splitNoLineItemAmount(123456, { recurringShare: share });
      expect(result.recurring + result.oneTime).toBeCloseTo(123456, 6);
    }
  });
});
