import { describe, expect, it } from "vitest";
import {
  EMPTY_VALUE,
  formatCount,
  formatMoney,
  formatValue,
  isValidCurrencyCode,
  normalizeCurrencyCode,
} from "./format";

describe("formatMoney", () => {
  it("keeps the current USD look by default", () => {
    expect(formatMoney(146153.7)).toBe("$146,154");
    expect(formatMoney(0)).toBe("$0");
    expect(formatMoney(-5000)).toBe("-$5,000");
  });

  it("formats in the tenant's currency (pipeline-10)", () => {
    expect(formatMoney(146153.7, "EUR")).toBe("€146,154");
    expect(formatMoney(282828, "GBP")).toBe("£282,828");
    expect(formatMoney(1234, "USD")).toBe("$1,234");
  });

  it("accepts lower-case and padded codes, and treats a missing code as USD", () => {
    expect(formatMoney(10, " eur ")).toBe("€10");
    expect(formatMoney(10, null)).toBe("$10");
    expect(formatMoney(10, "")).toBe("$10");
  });

  it("never throws on an invalid or unknown code: shows the code and the plain number", () => {
    expect(() => formatMoney(1234.5, "NOT-A-CODE")).not.toThrow();
    expect(formatMoney(1234.5, "NOT-A-CODE")).toBe("NOT-A-CODE 1,235");
    expect(formatMoney(1234, "US")).toBe("US 1,234");
    expect(formatMoney(1234, "XYZ")).toBe("XYZ 1,234");
    expect(formatMoney(-1234, "BTC", { maximumFractionDigits: 2 })).toBe("BTC -1,234");
  });

  it("returns the empty marker for null, undefined, NaN and Infinity", () => {
    expect(EMPTY_VALUE).toBe("—");
    expect(formatMoney(null)).toBe(EMPTY_VALUE);
    expect(formatMoney(undefined, "EUR")).toBe(EMPTY_VALUE);
    expect(formatMoney(Number.NaN)).toBe(EMPTY_VALUE);
    expect(formatMoney(Number.POSITIVE_INFINITY)).toBe(EMPTY_VALUE);
    expect(formatMoney(null, "USD", { empty: "n/a" })).toBe("n/a");
  });

  it("parses numeric strings (postgres numeric) and rejects other strings", () => {
    expect(formatMoney("146153.70", "EUR")).toBe("€146,154");
    expect(formatMoney("abc")).toBe(EMPTY_VALUE);
    expect(formatMoney("  ")).toBe(EMPTY_VALUE);
  });

  it("honors maximumFractionDigits, showing the currency's minor units", () => {
    expect(formatMoney(1234.5, "USD", { maximumFractionDigits: 2 })).toBe("$1,234.50");
    expect(formatMoney(1234.5, "EUR", { maximumFractionDigits: 2 })).toBe("€1,234.50");
    // JPY has no minor unit, so it gains no trailing zeros
    expect(formatMoney(1234, "JPY", { maximumFractionDigits: 2 })).toBe("¥1,234");
  });

  it("formats compactly", () => {
    expect(formatMoney(1234567, "USD", { compact: true })).toBe("$1.2M");
    expect(formatMoney(146153.7, "EUR", { compact: true })).toBe("€146.2K");
    expect(formatMoney(150000, "GBP", { compact: true })).toBe("£150K");
    expect(formatMoney(1234567, "USD", { compact: true, maximumFractionDigits: 0 })).toBe("$1M");
    expect(formatMoney(1234567, "XYZ", { compact: true })).toBe("XYZ 1.2M");
  });

  it("reuses formatter instances per currency, digits and notation", () => {
    const original = Intl.NumberFormat;
    let constructed = 0;
    const Counting = function (this: unknown, ...args: ConstructorParameters<typeof Intl.NumberFormat>) {
      constructed += 1;
      return new original(...args);
    } as unknown as typeof Intl.NumberFormat;
    Intl.NumberFormat = Counting;
    try {
      formatMoney(1, "CHF", { maximumFractionDigits: 1 });
      const afterFirst = constructed;
      expect(afterFirst).toBeGreaterThan(0);
      for (let i = 0; i < 5; i += 1) formatMoney(i, "CHF", { maximumFractionDigits: 1 });
      expect(constructed).toBe(afterFirst);
    } finally {
      Intl.NumberFormat = original;
    }
  });
});

describe("isValidCurrencyCode / normalizeCurrencyCode", () => {
  it("accepts ISO 4217 codes", () => {
    expect(isValidCurrencyCode("USD")).toBe(true);
    expect(isValidCurrencyCode("EUR")).toBe(true);
    expect(isValidCurrencyCode("GBP")).toBe(true);
    expect(isValidCurrencyCode("eur")).toBe(true);
    expect(normalizeCurrencyCode(" gbp ")).toBe("GBP");
  });

  it("rejects malformed, unknown and non-string codes", () => {
    for (const code of ["", "US", "USDX", "U$D", "XYZ", "12A", null, undefined, 840, {}]) {
      expect(isValidCurrencyCode(code)).toBe(false);
      expect(normalizeCurrencyCode(code)).toBeNull();
    }
  });
});

describe("formatValue", () => {
  it("formats currency in the given code, USD by default", () => {
    expect(formatValue(146153.7, "currency")).toBe("$146,154");
    expect(formatValue(146153.7, "currency", "EUR")).toBe("€146,154");
  });

  it("treats percent as a fraction (HubSpot probabilities are 0..1) (pipeline-11)", () => {
    expect(formatValue(0.586, "percent")).toBe("58.6%");
    expect(formatValue(0.5863, "percent")).toBe("58.6%");
    expect(formatValue(1, "percent")).toBe("100%");
    expect(formatValue(0, "percent")).toBe("0%");
  });

  it("formats days with a unit (pipeline-11)", () => {
    expect(formatValue(48, "days")).toBe("48 days");
    expect(formatValue(47.6, "days")).toBe("48 days");
    expect(formatValue(1, "days")).toBe("1 day");
    expect(formatValue(1234, "days")).toBe("1,234 days");
  });

  it("formats numbers and integers", () => {
    expect(formatValue(1234.567, "number")).toBe("1,234.57");
    expect(formatValue(1234.567, "integer")).toBe("1,235");
    expect(formatValue(0, "integer")).toBe("0");
  });

  it("returns the empty marker for null and NaN in every format", () => {
    for (const format of ["currency", "number", "integer", "percent", "days"] as const) {
      expect(formatValue(null, format)).toBe(EMPTY_VALUE);
      expect(formatValue(undefined, format)).toBe(EMPTY_VALUE);
      expect(formatValue(Number.NaN, format)).toBe(EMPTY_VALUE);
    }
  });

  it("falls back to a plain number for an unknown format", () => {
    expect(formatValue(1234.5, "bogus" as never)).toBe("1,234.5");
  });
});

describe("formatCount", () => {
  it("formats whole counts with grouping", () => {
    expect(formatCount(14289)).toBe("14,289");
    expect(formatCount(0)).toBe("0");
    expect(formatCount("24")).toBe("24");
    expect(formatCount(null)).toBe(EMPTY_VALUE);
    expect(formatCount(Number.NaN)).toBe(EMPTY_VALUE);
  });
});
