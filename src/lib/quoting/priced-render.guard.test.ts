/**
 * Guard: a quote is rendered, hashed and totalled from the deal as pricing restates it.
 * Any quoting module that reads a live deal context for rendering must pass it through
 * pricedDealContext; pricing.ts itself reads the raw deal because it is what prices it.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = __dirname;
// staged-pricing.ts and line-push.ts price staged lines and reprice after a push, and price-book-admin.ts
// prices deals for the impact preview, so they read the raw deal too.
const PRICING_SOURCES = new Set(["pricing.ts", "staged-pricing.ts", "line-push.ts", "price-book-admin.ts"]);

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "__fixtures__" ? [] : sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("guard: rendered deal context is priced", () => {
  it("every live deal read outside pricing.ts is followed by pricedDealContext", () => {
    const offenders = sources(ROOT)
      .filter((path) => !PRICING_SOURCES.has(relative(ROOT, path)) && relative(ROOT, path) !== "context.ts")
      .filter((path) => {
        const source = readFileSync(path, "utf8");
        return /fetchLiveDealContext\(/.test(source) && !/pricedDealContext\(/.test(source);
      })
      .map((path) => relative(ROOT, path));
    expect(offenders).toEqual([]);
  });
});
