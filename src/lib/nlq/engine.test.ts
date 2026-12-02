/**
 * NLQ Engine Tests
 */

import { describe, it, expect } from "vitest";
import {
  resolveRelativeTime,
  validateSQL,
  ruleBasedTranslate,
  FIELD_ALIASES,
} from "./engine";

// ─── resolveRelativeTime ────────────────────────────────────────

describe("resolveRelativeTime", () => {
  it("resolves 'last 30 days'", () => {
    const result = resolveRelativeTime("last 30 days");
    expect(result).not.toBeNull();
    expect(result!.label).toBe("last 30 days");
    const start = new Date(result!.start);
    const end = new Date(result!.end);
    expect(end.getTime() - start.getTime()).toBeGreaterThanOrEqual(
      29 * 24 * 60 * 60 * 1000
    );
  });

  it("resolves 'last 90 days'", () => {
    const result = resolveRelativeTime("last 90 days");
    expect(result).not.toBeNull();
    expect(result!.label).toBe("last 90 days");
  });

  it("resolves 'this month'", () => {
    const result = resolveRelativeTime("this month");
    expect(result).not.toBeNull();
    const now = new Date();
    expect(result!.start).toBe(
      new Date(now.getFullYear(), now.getMonth(), 1).toISOString().split("T")[0]
    );
  });

  it("resolves 'last month'", () => {
    const result = resolveRelativeTime("last month");
    expect(result).not.toBeNull();
    expect(result!.label).toBe("last month");
  });

  it("resolves 'this quarter'", () => {
    const result = resolveRelativeTime("this quarter");
    expect(result).not.toBeNull();
    expect(result!.label).toBe("this quarter");
  });

  it("resolves 'last quarter'", () => {
    const result = resolveRelativeTime("last quarter");
    expect(result).not.toBeNull();
    expect(result!.label).toBe("last quarter");
  });

  it("resolves 'this year'", () => {
    const result = resolveRelativeTime("this year");
    expect(result).not.toBeNull();
    const year = new Date().getFullYear();
    expect(result!.start).toBe(`${year}-01-01`);
  });

  it("resolves 'last year'", () => {
    const result = resolveRelativeTime("last year");
    expect(result).not.toBeNull();
    const year = new Date().getFullYear() - 1;
    expect(result!.start).toBe(`${year}-01-01`);
    expect(result!.end).toBe(`${year}-12-31`);
  });

  it("resolves 'Q2 2026'", () => {
    const result = resolveRelativeTime("Q2 2026");
    expect(result).not.toBeNull();
    expect(result!.start).toBe("2026-04-01");
    expect(result!.end).toBe("2026-06-30");
    expect(result!.label).toBe("Q2 2026");
  });

  it("resolves 'Q1 2025'", () => {
    const result = resolveRelativeTime("Q1 2025");
    expect(result).not.toBeNull();
    expect(result!.start).toBe("2025-01-01");
    expect(result!.end).toBe("2025-03-31");
  });

  it("resolves 'Q4' (implicit current year)", () => {
    const result = resolveRelativeTime("Q4");
    expect(result).not.toBeNull();
    const year = new Date().getFullYear();
    expect(result!.start).toBe(`${year}-10-01`);
    expect(result!.end).toBe(`${year}-12-31`);
  });

  it("resolves 'year to date'", () => {
    const result = resolveRelativeTime("year to date");
    expect(result).not.toBeNull();
    expect(result!.label).toBe("year to date");
  });

  it("resolves 'ytd'", () => {
    const result = resolveRelativeTime("ytd");
    expect(result).not.toBeNull();
    expect(result!.label).toBe("year to date");
  });

  it("resolves 'last 6 months'", () => {
    const result = resolveRelativeTime("last 6 months");
    expect(result).not.toBeNull();
    expect(result!.label).toBe("last 6 months");
  });

  it("returns null for unrecognized expressions", () => {
    expect(resolveRelativeTime("sometime next week")).toBeNull();
    expect(resolveRelativeTime("when pigs fly")).toBeNull();
    expect(resolveRelativeTime("")).toBeNull();
  });
});

// ─── validateSQL ────────────────────────────────────────────────

describe("validateSQL", () => {
  it("accepts valid SELECT with $1", () => {
    const sql =
      "SELECT properties->>'dealname' FROM crm_objects WHERE org_id = $1";
    expect(validateSQL(sql)).toEqual({ valid: true });
  });

  it("rejects non-SELECT", () => {
    expect(validateSQL("DELETE FROM crm_objects WHERE org_id = $1")).toEqual({
      valid: false,
      reason: "Only SELECT queries are allowed",
    });
  });

  it("rejects INSERT", () => {
    const result = validateSQL("INSERT INTO crm_objects VALUES ($1)");
    expect(result.valid).toBe(false);
  });

  it("rejects UPDATE inside SELECT", () => {
    const sql =
      "SELECT * FROM crm_objects WHERE org_id = $1; UPDATE crm_objects SET properties = '{}'";
    expect(validateSQL(sql).valid).toBe(false);
  });

  it("rejects missing $1", () => {
    const sql = "SELECT * FROM crm_objects WHERE object_type = 'deals'";
    expect(validateSQL(sql)).toEqual({
      valid: false,
      reason: "Query must include org_id parameter ($1)",
    });
  });

  it("rejects semicolons", () => {
    const sql = "SELECT * FROM crm_objects WHERE org_id = $1; DROP TABLE users";
    expect(validateSQL(sql).valid).toBe(false);
  });

  it("rejects SQL comments", () => {
    expect(
      validateSQL(
        "SELECT * FROM crm_objects WHERE org_id = $1 -- hack"
      ).valid
    ).toBe(false);
    expect(
      validateSQL(
        "SELECT * FROM crm_objects WHERE org_id = $1 /* hack */"
      ).valid
    ).toBe(false);
  });

  it("rejects DROP", () => {
    const result = validateSQL("SELECT * FROM crm_objects WHERE org_id = $1 AND DROP");
    expect(result.valid).toBe(false);
  });

  it("rejects TRUNCATE", () => {
    const result = validateSQL("SELECT * FROM crm_objects WHERE org_id = $1 AND TRUNCATE");
    expect(result.valid).toBe(false);
  });
});

// ─── ruleBasedTranslate ─────────────────────────────────────────

describe("ruleBasedTranslate", () => {
  it("translates 'total pipeline value'", () => {
    const result = ruleBasedTranslate("total pipeline value");
    expect(result.sql).toContain("SUM");
    expect(result.sql).toContain("org_id = $1");
    expect(result.confidence).toBeGreaterThanOrEqual(0.4);
  });

  it("translates 'deals over $100K'", () => {
    const result = ruleBasedTranslate("show me deals over $100K");
    expect(result.sql).toContain("100000");
    expect(result.filters).toContainEqual({
      field: "amount",
      op: ">",
      value: "100000",
    });
  });

  it("translates 'deals above 50000'", () => {
    const result = ruleBasedTranslate("deals above 50000");
    expect(result.sql).toContain("50000");
    expect(result.filters.some((f) => f.field === "amount" && f.op === ">")).toBe(true);
  });

  it("translates 'open deals'", () => {
    const result = ruleBasedTranslate("show me all open deals");
    expect(result.sql).toContain("hs_is_closed");
    expect(result.sql).toContain("!= 'true'");
  });

  it("translates 'closed-won deals this quarter'", () => {
    const result = ruleBasedTranslate("closed-won deals this quarter");
    expect(result.sql).toContain("closedwon");
    expect(result.sql).toContain("closedate");
    expect(result.filters.some((f) => f.field === "dealstage")).toBe(true);
  });

  it("translates 'how many deals closed last quarter'", () => {
    const result = ruleBasedTranslate("how many deals closed last quarter");
    expect(result.sql).toContain("COUNT");
    expect(result.sql).toContain("org_id = $1");
  });

  it("translates 'average deal amount this year'", () => {
    const result = ruleBasedTranslate("average deal amount this year");
    expect(result.sql).toContain("AVG");
    expect(result.sql).toContain("org_id = $1");
  });

  it("handles contacts", () => {
    const result = ruleBasedTranslate("show me all contacts");
    expect(result.sql).toContain("object_type = 'contacts'");
    expect(result.sql).toContain("firstname");
  });

  it("handles companies", () => {
    const result = ruleBasedTranslate("list all companies");
    expect(result.sql).toContain("object_type = 'companies'");
    expect(result.sql).toContain("company_name");
  });

  it("handles stale deals", () => {
    const result = ruleBasedTranslate(
      "deals with no activity in 14 days"
    );
    expect(result.sql).toContain("notes_last_updated");
    expect(result.filters.some((f) => f.field === "notes_last_updated")).toBe(
      true
    );
  });

  it("generates valid SQL for all translations", () => {
    const queries = [
      "total pipeline value",
      "deals over $50K closing this quarter",
      "how many closed-won deals last month",
      "average deal amount",
      "open deals",
    ];
    for (const q of queries) {
      const result = ruleBasedTranslate(q);
      expect(validateSQL(result.sql).valid).toBe(true);
    }
  });

  it("always includes org_id = $1", () => {
    const queries = [
      "deals",
      "contacts",
      "companies",
      "total pipeline",
      "count of deals",
    ];
    for (const q of queries) {
      const result = ruleBasedTranslate(q);
      expect(result.sql).toContain("org_id = $1");
    }
  });

  it("returns moderate confidence for ambiguous queries", () => {
    const result = ruleBasedTranslate("stuff");
    expect(result.confidence).toBeLessThanOrEqual(0.6);
  });
});

// ─── FIELD_ALIASES ──────────────────────────────────────────────

describe("FIELD_ALIASES", () => {
  it("maps common deal field names", () => {
    expect(FIELD_ALIASES["amount"]).toBe("properties->>'amount'");
    expect(FIELD_ALIASES["stage"]).toBe("properties->>'dealstage'");
    expect(FIELD_ALIASES["close date"]).toBe("properties->>'closedate'");
    expect(FIELD_ALIASES["owner"]).toBe("properties->>'hubspot_owner_id'");
    expect(FIELD_ALIASES["deal name"]).toBe("properties->>'dealname'");
  });

  it("maps contact field names", () => {
    expect(FIELD_ALIASES["email"]).toBe("properties->>'email'");
    expect(FIELD_ALIASES["first name"]).toBe("properties->>'firstname'");
  });

  it("maps company field names", () => {
    expect(FIELD_ALIASES["company"]).toBe("properties->>'name'");
    expect(FIELD_ALIASES["domain"]).toBe("properties->>'domain'");
    expect(FIELD_ALIASES["industry"]).toBe("properties->>'industry'");
  });
});
