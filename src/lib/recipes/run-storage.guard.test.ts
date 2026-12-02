import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * Run storage guard. A recipe run is started only through
 * startRecipeRun (one running run per recipe, lastRunStatus 'running'), and a
 * dataset is written only through upsertRecipeResult (stable UUID, and a run
 * that started later is never overwritten). Before the dashboard seed
 * wrote recipe_results with its own find-then-update, outside both rules.
 */

const ROOT = process.cwd();
const SRC = path.join(ROOT, "src");

const RULES = [
  {
    name: "recipe_runs inserts go through startRecipeRun",
    owner: "src/lib/recipes/run-lifecycle.ts",
    pattern: /\.insert\(\s*(?:schema\.)?recipeRuns\b|INSERT\s+INTO\s+"?recipe_runs"?/i,
  },
  {
    name: "recipe_results writes go through upsertRecipeResult",
    owner: "src/lib/recipes/results-store.ts",
    pattern: /\.(?:insert|update)\(\s*(?:schema\.)?recipeResults\b|(?:INSERT\s+INTO|UPDATE)\s+"?recipe_results"?/i,
  },
];

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe("recipe run storage guard", () => {
  const files = walk(SRC).map((f) => ({ rel: path.relative(ROOT, f), src: fs.readFileSync(f, "utf8") }));

  for (const rule of RULES) {
    it(rule.name, () => {
      const offenders = files.filter((f) => f.rel !== rule.owner && rule.pattern.test(f.src)).map((f) => f.rel);
      expect(offenders).toEqual([]);
      expect(files.find((f) => f.rel === rule.owner)?.src).toMatch(rule.pattern);
    });
  }
});
