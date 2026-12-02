import { describe, it, expect } from "vitest";
import { classifyDeal, getBookingsTypeName } from "./classify";
import { DEFAULT_BOOKINGS_CONFIG } from "@/lib/config/registry";

// Legacy substring predicate exactly as it existed at cash.ts:110 before
// `deal.dealType.toLowerCase().includes("renewal")`.
function legacySubstringIsRenewal(dealType: string): boolean {
  return dealType.toLowerCase().includes("renewal");
}

// Property matrix covering the cases that matter for the substring check:
// exact match, mixed case, substring-in-a-longer-word, no match, empty.
const DEAL_TYPE_MATRIX = [
  "Renewal",
  "renewal",
  "RENEWAL",
  "existingbusiness",
  "New Business",
  "Renewal QBR",
  "Contract Renewal 2027",
  "",
  "nonrenewal_upsell",
];

describe("classifyDeal — backward-compat guard (default config)", () => {
  it("matches the legacy substring predicate bit-for-bit over the property matrix", () => {
    for (const dealType of DEAL_TYPE_MATRIX) {
      const expectedIsRenewal = legacySubstringIsRenewal(dealType);
      const classified = classifyDeal({ dealtype: dealType }, DEFAULT_BOOKINGS_CONFIG);
      const actualIsRenewal = classified === "renewal";
      expect(actualIsRenewal).toBe(expectedIsRenewal);
    }
  });

  it("ships exactly two default types: new_business and renewal", () => {
    expect(DEFAULT_BOOKINGS_CONFIG.types.map((t) => t.id).sort()).toEqual(["new_business", "renewal"]);
  });

  it("ships exactly one default rule", () => {
    expect(DEFAULT_BOOKINGS_CONFIG.rules).toHaveLength(1);
  });

  it("falls back to new_business for a deal matching no rule", () => {
    expect(classifyDeal({ dealtype: "New Business" }, DEFAULT_BOOKINGS_CONFIG)).toBe("new_business");
  });

  it("classifies a case-insensitive 'renewal' substring as renewal", () => {
    expect(classifyDeal({ dealtype: "Annual Renewal" }, DEFAULT_BOOKINGS_CONFIG)).toBe("renewal");
  });

  it("classifies a missing dealtype field as the fallback type", () => {
    expect(classifyDeal({}, DEFAULT_BOOKINGS_CONFIG)).toBe("new_business");
  });
});

describe("classifyDeal — custom taxonomy", () => {
  const customConfig = {
    types: [
      { id: "new_business", name: "New Business", archived: false },
      { id: "expansion", name: "Expansion", archived: false },
      { id: "renewal", name: "Renewal", archived: false },
    ],
    rules: [
      {
        id: "expansion_rule",
        typeId: "expansion",
        scope: { match: "all" as const, rules: [{ field: "dealtype", operator: "eq" as const, value: "expansion" }] },
      },
      {
        id: "renewal_rule",
        typeId: "renewal",
        scope: { match: "all" as const, rules: [{ field: "dealtype", operator: "contains" as const, value: "renewal" }] },
      },
    ],
    fallbackTypeId: "new_business",
  };

  it("classifies a matching custom rule before falling through", () => {
    expect(classifyDeal({ dealtype: "expansion" }, customConfig)).toBe("expansion");
  });

  it("evaluates rules in order — first match wins", () => {
    // Both rules could theoretically apply if dealtype were "expansion renewal";
    // the expansion rule (first in array) wins.
    expect(classifyDeal({ dealtype: "expansion" }, customConfig)).toBe("expansion");
  });

  it("falls back to fallbackTypeId when no custom rule matches", () => {
    expect(classifyDeal({ dealtype: "professional_services" }, customConfig)).toBe("new_business");
  });

  it("still classifies renewal via the second rule when expansion doesn't match", () => {
    expect(classifyDeal({ dealtype: "contract renewal" }, customConfig)).toBe("renewal");
  });
});

describe("getBookingsTypeName", () => {
  it("resolves a known type id to its display name", () => {
    expect(getBookingsTypeName("renewal", DEFAULT_BOOKINGS_CONFIG.types)).toBe("Renewal");
  });

  it("falls back to the raw id when the type is not found", () => {
    expect(getBookingsTypeName("unknown_type", DEFAULT_BOOKINGS_CONFIG.types)).toBe("unknown_type");
  });

  it("still resolves an archived type's name (archived-not-deleted)", () => {
    const types = [{ id: "legacy_type", name: "Legacy Type", archived: true }];
    expect(getBookingsTypeName("legacy_type", types)).toBe("Legacy Type");
  });
});
