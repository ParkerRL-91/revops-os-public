import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * Recipe SQL guards. These are class guards for the bug class where
 * recipe config text reached SQL inside single-quoted literals that were
 * never escaped.
 *
 * 1. No recipe source file interpolates into a single-quoted SQL literal
 *    (`'${...}'`). Every literal goes through sqlLiteral(), which escapes like
 *    Postgres's quote_literal(). The only exceptions are module constants that
 *    never carry user input.
 * 2. Every API route that builds or dry-runs a recipe reads its config through
 *    parseRecipeConfig(), so validation cannot drift between create, update,
 *    run, cron, validate and report delivery again.
 * 3. Every route that builds recipe SQL runs it through executeRecipeQuery(),
 *    the only place raw SQL gets the restricted role.
 * 4. The same holds outside the routes: any non-test file that
 *    builds recipe SQL executes it through executeRecipeQuery(), and stored
 *    configs are parsed rather than cast. The dashboard seed step once ran
 *    stored recipes with a bare client.unsafe, bypassing all of the above.
 */

const ROOT = process.cwd();
const RECIPES_DIR = path.join(ROOT, "src/lib/recipes");
const API_DIR = path.join(ROOT, "src/app/api");

// Constants interpolated into single-quoted SQL that are not user input.
const CONSTANT_LITERALS = new Set(["DRY_RUN_TIMEOUT_MS", "NUMERIC_PATTERN", "ISO_PATTERN", "EPOCH_MS_PATTERN", "TZ_SUFFIX_PATTERN"]);

function walk(dir: string, accept: (name: string) => boolean, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, accept, out);
    else if (accept(entry.name)) out.push(full);
  }
  return out;
}

const rel = (file: string) => path.relative(ROOT, file);

describe("recipe SQL guard: no interpolation inside single-quoted literals", () => {
  const files = walk(RECIPES_DIR, (n) => n.endsWith(".ts") && !n.endsWith(".test.ts"));

  it("finds the recipe engine", () => {
    expect(files.map(rel)).toContain("src/lib/recipes/engine.ts");
  });

  it("emits every single-quoted literal through sqlLiteral()", () => {
    const offenders: string[] = [];
    for (const file of files) {
      fs.readFileSync(file, "utf8").split("\n").forEach((line, i) => {
        for (const match of line.matchAll(/'\$\{\s*([^}]*)\}/g)) {
          if (!CONSTANT_LITERALS.has(match[1].trim())) {
            offenders.push(`${rel(file)}:${i + 1}  ${line.trim()}`);
          }
        }
      });
    }
    expect(offenders).toEqual([]);
  });

  it("has no esc() helper left to misuse inside literals", () => {
    const offenders = files.filter((f) => /\besc\s*\(/.test(fs.readFileSync(f, "utf8").replace(/\/\/.*$/gm, "")));
    expect(offenders.map(rel)).toEqual([]);
  });

  it("detects the bug class it guards (break-proof)", () => {
    const bad = "return `${alias}.properties->>'${esc(prop)}'`;";
    const hits = [...bad.matchAll(/'\$\{\s*([^}]*)\}/g)].filter((m) => !CONSTANT_LITERALS.has(m[1].trim()));
    expect(hits.length).toBe(1);
  });
});

/** Source without // line comments and block comments, so prose mentions of a function do not count as calls. */
function code(file: string): string {
  return fs
    .readFileSync(file, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

describe("recipe SQL guard: every caller outside the routes too", () => {
  const sources = walk(path.join(ROOT, "src"), (n) => /\.tsx?$/.test(n) && !/\.test\.tsx?$/.test(n));

  // A stored config read with a bare cast instead of parseRecipeConfig.
  // Each exception says why its config is not executed unparsed.
  const CAST_EXCEPTIONS = new Set([
    // Client display of a recipe list row; never executed from here.
    "src/app/(dashboard)/recipes/page.tsx",
    // resolveReportConfig is a pure lookup; both callers parse its result.
    "src/app/api/reports/[id]/run/route.ts",
  ]);

  it("every file that builds recipe SQL runs it through executeRecipeQuery", () => {
    const offenders = sources
      .filter((f) => /\bbuildRecipeQuery\s*\(/.test(code(f)))
      .filter((f) => !/\bexecuteRecipeQuery\s*\(/.test(code(f)))
      .map(rel);
    expect(offenders).toEqual([]);
  });

  it("finds the non-route callers (seed and metrics), so the rule is not vacuous", () => {
    const callers = sources.filter((f) => /\bbuildRecipeQuery\s*\(/.test(code(f))).map(rel);
    expect(callers).toContain("src/lib/dashboards/seed-defaults.ts");
    expect(callers).toContain("src/lib/metrics/registry.ts");
  });

  it("every file that builds recipe SQL parses its config with parseRecipeConfig", () => {
    // A metric definition reached buildRecipeQuery unparsed and ran SQL through
    // its filter operator, which the cast-only rule below could not see.
    const offenders = sources
      .filter((f) => rel(f) !== "src/lib/recipes/engine.ts")
      .filter((f) => /\bbuildRecipeQuery\s*\(/.test(code(f)))
      .filter((f) => !/\bparseRecipeConfig\s*\(/.test(code(f)))
      .map(rel);
    expect(offenders).toEqual([]);
  });

  it("no stored recipe config is cast to RecipeConfig instead of parsed", () => {
    const offenders = sources
      .filter((f) => /\.config\s+as\s+RecipeConfig\b/.test(code(f)))
      .map(rel)
      .filter((f) => !CAST_EXCEPTIONS.has(f));
    expect(offenders).toEqual([]);
  });
});

describe("recipe SQL guard: API routes parse configs before building SQL", () => {
  const routes = walk(API_DIR, (n) => n === "route.ts");
  const ENGINE_USE_RE = /\b(buildRecipeQuery|dryRunRecipe)\s*\(/;

  it("routes every buildRecipeQuery / dryRunRecipe caller through parseRecipeConfig", () => {
    const offenders = routes
      .filter((f) => ENGINE_USE_RE.test(fs.readFileSync(f, "utf8")))
      .filter((f) => !/\bparseRecipeConfig\s*\(/.test(fs.readFileSync(f, "utf8")))
      .map(rel);
    expect(offenders).toEqual([]);
  });

  it("covers the known recipe and report execution routes", () => {
    const callers = routes.filter((f) => ENGINE_USE_RE.test(fs.readFileSync(f, "utf8"))).map(rel);
    for (const expected of [
      "src/app/api/recipes/[id]/run/route.ts",
      "src/app/api/recipes/cron/route.ts",
      "src/app/api/recipes/validate/route.ts",
      "src/app/api/reports/[id]/run/route.ts",
      "src/app/api/cron/report-delivery/route.ts",
    ]) {
      expect(callers).toContain(expected);
    }
  });

  it("every route that builds recipe SQL executes it through executeRecipeQuery", () => {
    const offenders = routes
      .filter((f) => /\bbuildRecipeQuery\s*\(/.test(fs.readFileSync(f, "utf8")))
      .filter((f) => {
        const src = fs.readFileSync(f, "utf8");
        return !/\bexecuteRecipeQuery\s*\(/.test(src) || /statement_timeout/.test(src);
      })
      .map(rel);
    expect(offenders).toEqual([]);
  });

  it("no route calls validateRecipeConfig directly", () => {
    const offenders = routes.filter((f) => /\bvalidateRecipeConfig\b/.test(fs.readFileSync(f, "utf8"))).map(rel);
    expect(offenders).toEqual([]);
  });
});
