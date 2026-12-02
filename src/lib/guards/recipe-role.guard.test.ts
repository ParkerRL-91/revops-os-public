import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * Recipe role guard. Previously the
 * recipe routes checked only org membership, so a viewer or an API key could
 * delete recipes (breaking every bound widget) or start expensive runs; the dashboard seed route did the same from outside
 * /api/recipes. Every mutating handler under src/app/api/recipes, and in any
 * other route that runs or writes recipes, must call requireRole() inside its
 * own body, or the line above its export must carry
 * `// role-exempt: <reason>` (for example cron routes authenticated by
 * CRON_SECRET rather than a user session). The scope also covers
 * every mutating handler under src/app/api/reports, because a report links
 * to a recipe and its schedule runs that recipe.
 */

const ROOT = process.cwd();
const API = path.join(ROOT, "src/app/api");
const RECIPES_API = path.join(API, "recipes");
const REPORTS_API = path.join(API, "reports");
// A route outside /api/recipes is in scope when it runs or writes recipes
// (POST /api/dashboards/seed created, overwrote and ran recipes
// with no role check).
const RECIPE_TOUCH_RE =
  /\b(executeRecipeQuery|buildRecipeQuery|seedDefaultDashboards|createDefaultRecipes|computeMetric)\s*\(|\.(insert|update|delete)\(\s*(?:schema\.)?(recipes|recipeResults|recipeRuns)\b/;
const HANDLER_RE = /export\s+async\s+function\s+(POST|PUT|PATCH|DELETE)\s*\(/g;

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name === "route.ts") out.push(full);
  }
  return out;
}

/** Mutating handlers in `src` that neither call requireRole nor carry a role-exempt comment. */
export function unguardedHandlers(src: string): string[] {
  const starts = [...src.matchAll(/export\s+async\s+function\s+\w+\s*\(/g)].map((m) => m.index!);
  const missing: string[] = [];
  for (const m of src.matchAll(HANDLER_RE)) {
    const start = m.index!;
    const end = starts.find((s) => s > start) ?? src.length;
    const body = src.slice(start, end);
    const preceding = src.slice(0, start).trimEnd().split("\n").slice(-3).join("\n");
    if (!/\brequireRole\s*\(/.test(body) && !/\/\/\s*role-exempt:\s*\S/.test(preceding)) {
      missing.push(m[1]);
    }
  }
  return missing;
}

describe("recipe role guard", () => {
  const files = walk(API).filter(
    (f) =>
      f.startsWith(RECIPES_API + path.sep) ||
      f.startsWith(REPORTS_API + path.sep) ||
      RECIPE_TOUCH_RE.test(fs.readFileSync(f, "utf8"))
  );

  it("scans the recipe and report routes and every other route that runs or writes recipes", () => {
    const scanned = files.map((f) => path.relative(ROOT, f));
    expect(scanned).toContain("src/app/api/reports/route.ts");
    expect(scanned).toContain("src/app/api/reports/[id]/route.ts");
    expect(scanned).toContain("src/app/api/recipes/[id]/route.ts");
    expect(scanned).toContain("src/app/api/dashboards/seed/route.ts");
    expect(scanned).toContain("src/app/api/reports/[id]/run/route.ts");
    expect(scanned).toContain("src/app/api/metrics/route.ts");
  });

  it("every mutating recipe handler calls requireRole or documents why it is exempt", () => {
    const offenders = files.flatMap((file) =>
      unguardedHandlers(fs.readFileSync(file, "utf8")).map((method) => `${path.relative(ROOT, file)} ${method}`)
    );
    expect(offenders).toEqual([]);
  });

  it("detects a handler with no role check (break-proof)", () => {
    const src = `export async function POST() {\n  const ctx = await withTenant();\n}\nexport async function GET() {\n  requireRole(ctx, "admin");\n}\n`;
    expect(unguardedHandlers(src)).toEqual(["POST"]);
  });

  it("does not let one handler's check cover another", () => {
    const src = `export async function PUT() {\n  requireRole(ctx, "manager");\n}\nexport async function DELETE() {\n  return ok;\n}\n`;
    expect(unguardedHandlers(src)).toEqual(["DELETE"]);
  });
});
