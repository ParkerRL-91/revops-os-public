import { describe, expect, it } from "vitest";
import { findSkuConflict, withCreatedProduct, normalizeBillingFrequency, productCreateProperties, validateNewProduct, type NewProduct } from "./product-form";

const valid = (overrides: Record<string, unknown> = {}) => ({ name: "Platform Fee", unitPrice: 1200, ...overrides });

function product(overrides: Record<string, unknown> = {}): NewProduct {
  const r = validateNewProduct(valid(overrides));
  if (!r.ok) throw new Error(JSON.stringify(r.fieldErrors));
  return r.product;
}

describe("validateNewProduct", () => {
  it("accepts a name and a price and fills the optional fields with null", () => {
    expect(validateNewProduct(valid())).toEqual({
      ok: true,
      product: { name: "Platform Fee", sku: null, unitPrice: 1200, currency: null, description: null, billingFrequency: null, termMonths: null },
    });
  });

  it("trims text, upper-cases the currency and parses a price typed as text with thousands separators", () => {
    const p = product({ name: "  Users ", sku: " USR-1 ", unitPrice: "1,250.50", currency: "eur", description: "  Per seat  " });
    expect(p).toMatchObject({ name: "Users", sku: "USR-1", unitPrice: 1250.5, currency: "EUR", description: "Per seat" });
  });

  it("accepts a price of zero", () => {
    expect(product({ unitPrice: 0 }).unitPrice).toBe(0);
    expect(product({ unitPrice: "0" }).unitPrice).toBe(0);
  });

  it("refuses a blank or missing name", () => {
    for (const name of ["", "   ", undefined, null]) {
      const r = validateNewProduct({ name, unitPrice: 1 });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.fieldErrors.name).toMatch(/name/);
    }
  });

  it("refuses an over-long name, SKU and description", () => {
    const r = validateNewProduct(valid({ name: "x".repeat(256), sku: "s".repeat(101), description: "d".repeat(2001) }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.fieldErrors).sort()).toEqual(["description", "name", "sku"]);
  });

  it("refuses a missing, non-numeric, negative, infinite or sub-cent price", () => {
    for (const unitPrice of [undefined, null, "", "abc", "12abc", -1, "-0.01", Infinity, NaN, 10.005, "0.004", 2e9]) {
      const r = validateNewProduct(valid({ unitPrice }));
      expect(r.ok, String(unitPrice)).toBe(false);
      if (!r.ok) expect(r.fieldErrors.unitPrice).toBeTruthy();
    }
  });

  it("accepts two decimal places, including values that are inexact in binary", () => {
    expect(product({ unitPrice: 0.1 }).unitPrice).toBe(0.1);
    expect(product({ unitPrice: 19.99 }).unitPrice).toBe(19.99);
    expect(product({ unitPrice: "1234567.89" }).unitPrice).toBe(1234567.89);
  });

  it("refuses a malformed currency", () => {
    for (const currency of ["EU", "EURO", "E1R", 12]) {
      const r = validateNewProduct(valid({ currency }));
      expect(r.ok, String(currency)).toBe(false);
      if (!r.ok) expect(r.fieldErrors.currency).toMatch(/three-letter/);
    }
  });

  it("refuses an unknown billing frequency", () => {
    const r = validateNewProduct(valid({ billingFrequency: "fortnightly-ish" }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.fieldErrors.billingFrequency).toMatch(/annually/);
  });

  it("takes a term in months only with a billing frequency, and only 1 to 120", () => {
    expect(product({ billingFrequency: "annually", termMonths: "12" }).termMonths).toBe(12);
    for (const termMonths of [0, 121, 1.5, "abc"]) {
      const r = validateNewProduct(valid({ billingFrequency: "monthly", termMonths }));
      expect(r.ok, String(termMonths)).toBe(false);
    }
    const noFreq = validateNewProduct(valid({ termMonths: 12 }));
    expect(noFreq.ok).toBe(false);
    if (!noFreq.ok) expect(noFreq.fieldErrors.termMonths).toMatch(/billing frequency/);
    expect(product({ termMonths: "" }).termMonths).toBeNull();
  });

  it("reports every invalid field at once", () => {
    const r = validateNewProduct({ name: "", unitPrice: -5, currency: "x" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.fieldErrors).sort()).toEqual(["currency", "name", "unitPrice"]);
  });

  it("treats a non-object body as empty", () => {
    for (const body of [null, "x", [1]]) expect(validateNewProduct(body).ok).toBe(false);
  });
});

describe("normalizeBillingFrequency", () => {
  it("passes HubSpot values through and maps labels and synonyms", () => {
    expect(normalizeBillingFrequency("annually")).toBe("annually");
    expect(normalizeBillingFrequency("Annually")).toBe("annually");
    expect(normalizeBillingFrequency("yearly")).toBe("annually");
    expect(normalizeBillingFrequency("per six months")).toBe("per_six_months");
    expect(normalizeBillingFrequency("Semi-annually")).toBe("per_six_months");
    expect(normalizeBillingFrequency("per-two-years")).toBe("per_two_years");
    expect(normalizeBillingFrequency("Fortnightly")).toBe("biweekly");
  });

  it("reads empty and one-time as no frequency, and anything else as unknown", () => {
    expect(normalizeBillingFrequency("")).toBeNull();
    expect(normalizeBillingFrequency(undefined)).toBeNull();
    expect(normalizeBillingFrequency("one-time")).toBeNull();
    expect(normalizeBillingFrequency("daily")).toBeUndefined();
    expect(normalizeBillingFrequency(3)).toBeUndefined();
  });
});

describe("productCreateProperties", () => {
  it("writes the price to the given property, to the cent", () => {
    expect(productCreateProperties(product({ unitPrice: 1200 }), "hs_price_eur")).toEqual({ name: "Platform Fee", hs_price_eur: "1200.00" });
    expect(productCreateProperties(product({ unitPrice: 0.1 }), "price")).toEqual({ name: "Platform Fee", price: "0.10" });
  });

  it("adds the SKU, description, frequency and term only when present", () => {
    const props = productCreateProperties(
      product({ sku: "USR", description: "Per seat", billingFrequency: "Annually", termMonths: 36, currency: "USD" }),
      "hs_price_usd"
    );
    expect(props).toEqual({
      name: "Platform Fee",
      hs_price_usd: "1200.00",
      hs_sku: "USR",
      description: "Per seat",
      recurringbillingfrequency: "annually",
      hs_recurring_billing_period: "P36M",
    });
  });

  it("writes a frequency without a term when no term is given", () => {
    const props = productCreateProperties(product({ billingFrequency: "monthly" }), "price");
    expect(props.recurringbillingfrequency).toBe("monthly");
    expect(props).not.toHaveProperty("hs_recurring_billing_period");
  });
});

describe("findSkuConflict", () => {
  const catalog = [
    { id: "1", sku: "USR" },
    { id: "2", sku: " plt-1 " },
    { id: "3", sku: "" },
  ];

  it("finds a product with the same SKU ignoring case and spaces", () => {
    expect(findSkuConflict("usr", catalog)?.id).toBe("1");
    expect(findSkuConflict("PLT-1", catalog)?.id).toBe("2");
  });

  it("is free when the SKU is empty or unused, and never matches products without a SKU", () => {
    expect(findSkuConflict(null, catalog)).toBeNull();
    expect(findSkuConflict("  ", catalog)).toBeNull();
    expect(findSkuConflict("NEW", catalog)).toBeNull();
  });
});

describe("withCreatedProduct", () => {
  it("adds the new product in name order without touching the others", () => {
    const list = [
      { id: "1", name: "Alpha" },
      { id: "2", name: "Gamma" },
    ];
    expect(withCreatedProduct(list, { id: "3", name: "Beta" }).map((p) => p.id)).toEqual(["1", "3", "2"]);
    expect(list).toHaveLength(2);
  });

  it("replaces an entry with the same id instead of listing it twice", () => {
    expect(withCreatedProduct([{ id: "1", name: "Old" }], { id: "1", name: "New" })).toEqual([{ id: "1", name: "New" }]);
  });

  it("starts an empty catalog", () => {
    expect(withCreatedProduct([], { id: "9", name: "First" })).toEqual([{ id: "9", name: "First" }]);
  });
});
