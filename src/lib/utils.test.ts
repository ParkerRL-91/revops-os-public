import { describe, it, expect } from "vitest";
import { cn, formatCurrency, formatNumber, formatPercent, formatDate, getErrorMessage } from "./utils";

describe("Utils", () => {
  describe("cn", () => {
    it("merges class names", () => {
      expect(cn("foo", "bar")).toBe("foo bar");
    });

    it("handles conditional classes", () => {
      expect(cn("base", false && "hidden", "visible")).toBe("base visible");
    });

    it("merges tailwind conflicting classes", () => {
      const result = cn("px-4", "px-6");
      expect(result).toBe("px-6");
    });
  });

  describe("formatCurrency", () => {
    it("formats positive values", () => {
      expect(formatCurrency(125000)).toBe("$125,000");
    });

    it("formats zero", () => {
      expect(formatCurrency(0)).toBe("$0");
    });

    it("formats negative values", () => {
      expect(formatCurrency(-5000)).toBe("-$5,000");
    });

    it("formats large values", () => {
      expect(formatCurrency(1234567)).toBe("$1,234,567");
    });
  });

  describe("formatNumber", () => {
    it("adds commas to large numbers", () => {
      expect(formatNumber(14289)).toBe("14,289");
    });

    it("handles zero", () => {
      expect(formatNumber(0)).toBe("0");
    });
  });

  describe("formatPercent", () => {
    it("adds + prefix for positive", () => {
      expect(formatPercent(12.5)).toBe("+12.5%");
    });

    it("shows negative without + prefix", () => {
      expect(formatPercent(-2.1)).toBe("-2.1%");
    });

    it("handles zero", () => {
      expect(formatPercent(0)).toBe("0.0%");
    });
  });

  describe("formatDate", () => {
    it("formats a date string", () => {
      const result = formatDate("2026-03-19");
      expect(result).toContain("Mar");
      expect(result).toContain("2026");
    });
  });

  describe("getErrorMessage", () => {
    it("returns message from Error instance", () => {
      expect(getErrorMessage(new Error("something broke"))).toBe("something broke");
    });

    it("converts string to string", () => {
      expect(getErrorMessage("raw string error")).toBe("raw string error");
    });

    it("converts number to string", () => {
      expect(getErrorMessage(42)).toBe("42");
    });

    it("handles null", () => {
      expect(getErrorMessage(null)).toBe("null");
    });

    it("handles undefined", () => {
      expect(getErrorMessage(undefined)).toBe("undefined");
    });

    it("handles plain object", () => {
      expect(getErrorMessage({ code: "ERR_001" })).toBe("[object Object]");
    });
  });
});
