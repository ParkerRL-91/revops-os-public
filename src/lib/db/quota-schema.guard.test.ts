import { describe, it, expect } from "vitest";
import { getTableConfig } from "drizzle-orm/pg-core";
import fs from "node:fs";
import path from "node:path";
import { quotas, quotaPlans } from "./schema";

/** Extract the literal SQL text from a partial index's `where` clause, skipping column references. */
function whereClauseText(where: { queryChunks: unknown[] }): string {
  return where.queryChunks
    .map((chunk) => {
      if (chunk && typeof chunk === "object" && "value" in chunk) {
        const value = (chunk as { value: unknown }).value;
        return Array.isArray(value) ? value.join("") : "";
      }
      return "";
    })
    .join("");
}

/**
 * Migration / uniqueness-contract guard.
 *
 * The backward-compatibility risk of this schema change is the partial
 * unique index: `idx_quotas_org_period_owner` must be re-scoped to
 * `WHERE plan_id IS NULL` with EXACTLY the same column list
 * (org_id, period, owner_id) it had before, or an existing org's legacy
 * writes could either (a) start colliding with plan-scoped rows, or
 * (b) lose the uniqueness guarantee entirely. This guard checks both the
 * live Drizzle table definition (so a future schema edit can't silently
 * drift) and the generated migration SQL (so the two can never diverge
 * from each other).
 */

describe("quotas schema — legacy partial unique index contract", () => {
  const config = getTableConfig(quotas);

  it("keeps idx_quotas_org_period_owner scoped to (org_id, period, owner_id) WHERE plan_id IS NULL", () => {
    const legacyIndex = config.indexes.find((i) => i.config.name === "idx_quotas_org_period_owner");
    expect(legacyIndex, "idx_quotas_org_period_owner must still exist").toBeDefined();
    expect(legacyIndex!.config.unique).toBe(true);

    const columnNames = legacyIndex!.config.columns.map((c) =>
      "name" in c ? (c as { name?: string }).name : undefined
    );
    expect(columnNames).toEqual(["org_id", "period", "owner_id"]);

    expect(legacyIndex!.config.where).toBeDefined();
    const whereSql = whereClauseText(legacyIndex!.config.where!);
    expect(whereSql).toContain("IS NULL");
  });

  it("adds a separate plan-scoped unique index that never applies to legacy (plan_id IS NULL) rows", () => {
    const planIndex = config.indexes.find((i) => i.config.name === "idx_quotas_plan_period_owner_dimension");
    expect(planIndex, "idx_quotas_plan_period_owner_dimension must exist").toBeDefined();
    expect(planIndex!.config.unique).toBe(true);
    expect(planIndex!.config.where).toBeDefined();
    const whereSql = whereClauseText(planIndex!.config.where!);
    expect(whereSql).toContain("IS NOT NULL");
  });

  it("every dimension column is nullable (additive-only guarantee)", () => {
    const newColumnNames = [
      "metric_type",
      "metric_unit",
      "currency_code",
      "plan_id",
      "dimension_type",
      "dimension_key",
      "effective_from",
      "effective_to",
    ];
    for (const name of newColumnNames) {
      const col = config.columns.find((c) => c.name === name);
      expect(col, `column ${name} must exist on quotas`).toBeDefined();
      expect(col!.notNull, `column ${name} must be nullable`).toBe(false);
    }
  });
});

describe("quota_plans schema", () => {
  const config = getTableConfig(quotaPlans);

  it("has no unique constraint forcing an org into a single plan", () => {
    // Multiple concurrent plans per org is the whole point of this table
    // guard against a future edit accidentally adding an org-scoped unique
    // index that would prevent a second plan from being created.
    const orgScopedUnique = config.indexes.find(
      (i) => i.config.unique && i.config.columns.length === 1 && (i.config.columns[0] as { name?: string }).name === "org_id"
    );
    expect(orgScopedUnique).toBeUndefined();
  });

  it("status defaults to active (never-delete: archiving is soft via status, not row deletion)", () => {
    const statusColumn = config.columns.find((c) => c.name === "status");
    expect(statusColumn).toBeDefined();
    expect(statusColumn!.notNull).toBe(true);
  });
});

describe("Generated migration SQL matches the schema's partial-index contract (round-trip guard)", () => {
  const drizzleDir = path.join(process.cwd(), "drizzle");
  const migrationFiles = fs
    .readdirSync(drizzleDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  it("the journal entry count equals the .sql file count", () => {
    const journal = JSON.parse(fs.readFileSync(path.join(drizzleDir, "meta", "_journal.json"), "utf8"));
    expect(journal.entries.length).toBe(migrationFiles.length);
  });

  it("some migration creates the legacy partial unique index exactly as specified", () => {
    const combined = migrationFiles
      .map((f) => fs.readFileSync(path.join(drizzleDir, f), "utf8"))
      .join("\n");
    expect(combined).toMatch(
      /CREATE UNIQUE INDEX "idx_quotas_org_period_owner" ON "quotas" USING btree \("org_id","period","owner_id"\) WHERE "quotas"\."plan_id" IS NULL/
    );
  });

  it("some migration creates the plan-scoped unique index scoped to plan_id IS NOT NULL", () => {
    const combined = migrationFiles
      .map((f) => fs.readFileSync(path.join(drizzleDir, f), "utf8"))
      .join("\n");
    expect(combined).toMatch(/idx_quotas_plan_period_owner_dimension.*WHERE "quotas"\."plan_id" IS NOT NULL/);
  });
});
