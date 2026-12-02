import { describe, it, expect } from "vitest";
import { getTableConfig } from "drizzle-orm/pg-core";
import fs from "node:fs";
import path from "node:path";
import { forecastScenarios } from "./forecast-schema";

/**
 * Migration / additive-only guard.
 *
 * `forecast_scenarios.contracted_nrr` replaces the GLOBAL `app_config.
 * contracted_nrr` row (a multi-tenant leak) with a per-scenario override.
 * The backward-compatibility risk: this column MUST be nullable — a non-null
 * default or NOT NULL constraint would force a value onto every existing
 * scenario row and change `getEffectiveContractedNrr`'s resolution for
 * every org that never touched the setting. This guard checks both the
 * live Drizzle table definition and the generated migration SQL, so the
 * two can never diverge from each other or from the additive-only schema rule.
 */

describe("forecast_scenarios schema — contracted_nrr additive-only contract", () => {
  const config = getTableConfig(forecastScenarios);

  it("contracted_nrr column exists and is nullable with no default", () => {
    const col = config.columns.find((c) => c.name === "contracted_nrr");
    expect(col, "contracted_nrr column must exist").toBeDefined();
    expect(col!.notNull, "contracted_nrr must be nullable").toBe(false);
    expect(col!.hasDefault, "contracted_nrr must carry no column default").toBe(false);
  });

  it("adds no new unique/required constraint on forecast_scenarios", () => {
    // A per-scenario override is optional and 1:1 with the row it lives on
    // guard against a future edit accidentally adding a uniqueness
    // constraint that would prevent two scenarios from sharing a value.
    const newUniqueIndexes = config.indexes.filter((i) => i.config.unique);
    expect(newUniqueIndexes).toHaveLength(0);
  });
});

describe("Generated migration SQL matches the additive-only contract (round-trip guard)", () => {
  const drizzleDir = path.join(process.cwd(), "drizzle");
  const migrationFiles = fs
    .readdirSync(drizzleDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  it("the journal entry count equals the .sql file count", () => {
    const journal = JSON.parse(fs.readFileSync(path.join(drizzleDir, "meta", "_journal.json"), "utf8"));
    expect(journal.entries.length).toBe(migrationFiles.length);
  });

  it("some migration adds contracted_nrr as a plain nullable ALTER TABLE (no NOT NULL, no DEFAULT, no DROP)", () => {
    const combined = migrationFiles
      .map((f) => fs.readFileSync(path.join(drizzleDir, f), "utf8"))
      .join("\n");
    const match = combined.match(/ALTER TABLE "forecast_scenarios" ADD COLUMN "contracted_nrr"[^;]*;/);
    expect(match, "expected an ADD COLUMN statement for contracted_nrr").not.toBeNull();
    const statement = match![0];
    expect(statement).not.toMatch(/NOT NULL/);
    expect(statement).not.toMatch(/DEFAULT/);
  });

  it("no migration drops, renames, or retypes an existing forecast_scenarios column", () => {
    const combined = migrationFiles
      .map((f) => fs.readFileSync(path.join(drizzleDir, f), "utf8"))
      .join("\n");
    expect(combined).not.toMatch(/ALTER TABLE "forecast_scenarios" (DROP|RENAME|ALTER COLUMN)/);
  });
});
