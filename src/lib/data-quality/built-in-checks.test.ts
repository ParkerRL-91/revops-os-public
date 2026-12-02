import { describe, it, expect } from "vitest";
import { BUILT_IN_CHECKS, BuiltInCheckDef } from "./built-in-checks";

/**
 * The correlation signature that caused the O(n^2) hang: any
 * subquery whose WHERE clause ties an aliased row back to the outer
 * crm_objects row (`<alias>.org_id = crm_objects.org_id`) forces Postgres to
 * re-run the inner aggregation once per outer row. De-correlated checks must
 * reference the bound $1 org param + a literal object_type instead.
 */
const CORRELATION_SIGNATURE = /\borg_id\s*=\s*crm_objects\.org_id\b/;

/**
 * Checks whose subquery legitimately references a bound param ($1). These are
 * de-correlated aggregate subqueries — they must reference $1 rather than
 * correlate to the outer crm_objects row. Every other check must
 * NOT reference $1/$2 (the engine binds those around the failClause).
 */
const BOUND_PARAM_CHECK_KEYS = new Set([
  "company_duplicate_name",
  "company_duplicate_domain",
  "contact_duplicate_email",
  "deal_amount_outlier",
]);

/**
 * Validates that a SQL fragment is syntactically plausible.
 * This isn't a full SQL parser — it checks for common structural issues
 * that would cause runtime errors when the engine wraps the failClause in:
 *   SELECT ... FROM crm_objects WHERE org_id=$1 AND object_type=$2 AND ({failClause})
 */
function validateSqlFragment(sql: string, allowBoundParams = false): { valid: boolean; reason?: string } {
  const trimmed = sql.trim();

  // Must not be empty
  if (!trimmed) {
    return { valid: false, reason: "Empty SQL fragment" };
  }

  // Must not contain bare semicolons (could be injection-like)
  if (/;\s*$/.test(trimmed) || /;\s*\w/.test(trimmed)) {
    return { valid: false, reason: "Contains semicolon — potential multi-statement" };
  }

  // Balanced parentheses
  let depth = 0;
  for (const ch of trimmed) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (depth < 0) return { valid: false, reason: "Unbalanced parentheses — extra )" };
  }
  if (depth !== 0) {
    return { valid: false, reason: `Unbalanced parentheses — ${depth} unclosed (` };
  }

  // Should reference properties (JSONB column) to be a valid crm_objects check
  if (!trimmed.includes("properties") && !trimmed.includes("last_modified_at") && !trimmed.includes("created_at")) {
    return { valid: false, reason: "Does not reference properties, last_modified_at, or created_at column" };
  }

  // Must not correlate a subquery to the outer crm_objects row — this is the
  // O(n^2) hang class. Applies to every check, no exceptions.
  if (CORRELATION_SIGNATURE.test(trimmed)) {
    return { valid: false, reason: "Correlates a subquery to the outer crm_objects row — O(n^2)" };
  }

  // Must not contain $1 or $2 (engine provides those — failClause should not),
  // unless this is a de-correlated subquery that needs the bound org param.
  if (!allowBoundParams && /\$[12]\b/.test(trimmed)) {
    return { valid: false, reason: "Contains $1/$2 — engine provides these, failClause should not" };
  }

  return { valid: true };
}

describe("BUILT_IN_CHECKS", () => {
  // ── Registry completeness ──────────────────────────────────────────
  it("has 26 checks total", () => {
    expect(BUILT_IN_CHECKS).toHaveLength(26);
  });

  it("each check has a unique key", () => {
    const keys = BUILT_IN_CHECKS.map((c) => c.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("covers all five categories", () => {
    const categories = new Set(BUILT_IN_CHECKS.map((c) => c.category));
    expect(categories).toContain("completeness");
    expect(categories).toContain("consistency");
    expect(categories).toContain("timeliness");
    expect(categories).toContain("validity");
    expect(categories).toContain("uniqueness");
  });

  it("covers deals, contacts, and companies", () => {
    const objectTypes = new Set(BUILT_IN_CHECKS.map((c) => c.objectType));
    expect(objectTypes).toContain("deals");
    expect(objectTypes).toContain("contacts");
    expect(objectTypes).toContain("companies");
  });

  // ── Metadata validation ────────────────────────────────────────────
  describe("metadata", () => {
    it.each(BUILT_IN_CHECKS.map((c) => [c.key, c]))(
      "%s has required metadata fields",
      (_key, check) => {
        const c = check as BuiltInCheckDef;
        expect(c.key).toBeTruthy();
        expect(c.name).toBeTruthy();
        expect(c.description).toBeTruthy();
        expect(c.objectType).toBeTruthy();
        expect(["error", "warning", "info"]).toContain(c.severity);
        expect(["completeness", "consistency", "timeliness", "validity", "uniqueness"]).toContain(
          c.category,
        );
      },
    );
  });

  // ── SQL validity ───────────────────────────────────────────────────
  describe("failClause SQL validity", () => {
    it.each(BUILT_IN_CHECKS.map((c) => [c.key, c.failClause]))(
      "%s has valid SQL fragment",
      (key, failClause) => {
        const result = validateSqlFragment(
          failClause as string,
          BOUND_PARAM_CHECK_KEYS.has(key as string),
        );
        expect(result.valid).toBe(true);
      },
    );
  });

  // ── Specific check categories ──────────────────────────────────────
  describe("completeness checks", () => {
    const checks = BUILT_IN_CHECKS.filter((c) => c.category === "completeness");

    it("has 9 completeness checks", () => {
      expect(checks.length).toBe(9);
    });

    it("completeness checks test for NULL or empty string", () => {
      for (const check of checks) {
        expect(
          check.failClause.includes("IS NULL") || check.failClause.includes("= ''"),
        ).toBe(true);
      }
    });
  });

  describe("consistency checks", () => {
    const checks = BUILT_IN_CHECKS.filter((c) => c.category === "consistency");

    it("has 5 consistency checks", () => {
      expect(checks.length).toBe(5);
    });

    it("closed-won amount check requires hs_is_closed_won", () => {
      const check = checks.find((c) => c.key === "deal_closed_won_no_amount");
      expect(check).toBeDefined();
      expect(check!.failClause).toContain("hs_is_closed_won");
      expect(check!.failClause).toContain("'true'");
    });
  });

  describe("timeliness checks", () => {
    const checks = BUILT_IN_CHECKS.filter((c) => c.category === "timeliness");

    it("has 4 timeliness checks", () => {
      expect(checks.length).toBe(4);
    });

    it("stale deal check uses INTERVAL", () => {
      const check = checks.find((c) => c.key === "deal_stale_open");
      expect(check).toBeDefined();
      expect(check!.failClause).toContain("INTERVAL");
      expect(check!.failClause).toContain("30 days");
    });

    it("pipeline rot check filters for open deals", () => {
      const check = checks.find((c) => c.key === "deal_pipeline_rot");
      expect(check).toBeDefined();
      expect(check!.failClause).toContain("hs_is_closed");
      expect(check!.failClause).toContain("!= 'true'");
    });
  });

  describe("validity checks", () => {
    const checks = BUILT_IN_CHECKS.filter((c) => c.category === "validity");

    it("has 5 validity checks", () => {
      expect(checks.length).toBe(5);
    });

    it("email pattern check uses regex", () => {
      const check = checks.find((c) => c.key === "contact_invalid_email");
      expect(check).toBeDefined();
      expect(check!.failClause).toContain("!~");
    });

    it("outlier check uses PERCENTILE_CONT", () => {
      const check = checks.find((c) => c.key === "deal_amount_outlier");
      expect(check).toBeDefined();
      expect(check!.failClause).toContain("PERCENTILE_CONT");
      expect(check!.failClause).toContain("* 10");
    });

    // the outlier median subquery must be non-correlated (bound $1
    // org param + literal object_type), not tied to the outer crm_objects row.
    it("outlier check subquery is de-correlated (bound $1 org param, no outer-row correlation)", () => {
      const check = checks.find((c) => c.key === "deal_amount_outlier");
      expect(check).toBeDefined();
      expect(check!.failClause).toContain("org_id = $1");
      expect(check!.failClause).toContain("object_type = 'deals'");
      expect(check!.failClause).not.toContain("crm_objects.org_id");
    });
  });

  describe("uniqueness checks", () => {
    const checks = BUILT_IN_CHECKS.filter((c) => c.category === "uniqueness");

    it("has 3 uniqueness checks", () => {
      expect(checks.length).toBe(3);
    });

    it("uniqueness checks use subquery with HAVING COUNT(*) > 1", () => {
      for (const check of checks) {
        expect(check.failClause).toContain("GROUP BY");
        expect(check.failClause).toContain("HAVING COUNT(*) > 1");
      }
    });

    // the dedupe subquery must be non-correlated (bound $1 org param
    // + literal object_type), not correlated to the outer crm_objects row
    // a correlation forces Postgres to re-run the GROUP BY/HAVING aggregation
    // once per outer row (O(n^2)), which hung the DQ run for minutes on 15k
    // real contacts.
    it("uniqueness checks reference the bound $1 org param and a literal object_type", () => {
      for (const check of checks) {
        expect(check.failClause).toContain("org_id = $1");
        expect(check.failClause).toContain(`object_type = '${check.objectType}'`);
      }
    });
  });

  // bug-class guard: NO built-in check, in ANY category, may
  // correlate a subquery to the outer crm_objects row (e.g. `dup.org_id =
  // crm_objects.org_id` or `sub.org_id = crm_objects.org_id`). That
  // correlation forces Postgres to re-run the inner aggregation once per outer
  // row (O(n^2)) — it hung the DQ run for minutes on 15k real records. Any
  // subquery that needs the org scope must de-correlate via the bound $1 param
  // + a literal object_type instead. This guard is intentionally unscoped so
  // the whole bug class stays closed as new checks are added.
  describe("no correlated subqueries (guard)", () => {
    it.each(BUILT_IN_CHECKS.map((c) => [c.key, c.failClause]))(
      "%s does not correlate a subquery to the outer crm_objects row",
      (_key, failClause) => {
        expect(failClause as string).not.toMatch(CORRELATION_SIGNATURE);
      },
    );
  });

  // ── Object type distribution ───────────────────────────────────────
  describe("object type coverage", () => {
    it("deals have the most checks", () => {
      const dealChecks = BUILT_IN_CHECKS.filter((c) => c.objectType === "deals");
      const contactChecks = BUILT_IN_CHECKS.filter((c) => c.objectType === "contacts");
      const companyChecks = BUILT_IN_CHECKS.filter((c) => c.objectType === "companies");
      expect(dealChecks.length).toBeGreaterThan(contactChecks.length);
      expect(dealChecks.length).toBeGreaterThan(companyChecks.length);
    });
  });

  // ── Severity distribution ──────────────────────────────────────────
  describe("severity levels", () => {
    it("has at least one check per severity level", () => {
      const severities = new Set(BUILT_IN_CHECKS.map((c) => c.severity));
      expect(severities).toContain("error");
      expect(severities).toContain("warning");
      expect(severities).toContain("info");
    });
  });
});
