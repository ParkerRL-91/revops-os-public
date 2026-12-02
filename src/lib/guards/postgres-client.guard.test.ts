import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * Postgres client construction guard.
 *
 * Under `next dev`, a module that calls `postgres(...)` at import time opens a new pool on every
 * hot reload and never closes the old one; after hours the server holds all 100 connections and
 * every API returns 500 ("too many clients"). The app's one client lives in src/lib/db/index.ts,
 * cached on globalThis in development. Any other runtime module that constructs its own client
 * repeats the leak, so construction is limited to the approved files below.
 *
 * Test files and src/test/** are exempt: they own short-lived clients that close with the suite.
 */

const SCAN_ROOTS = ["src", "scripts"];

const APPROVED: Record<string, string> = {
  "src/lib/db/index.ts": "the app's single client, cached on globalThis in development",
};

const CONSTRUCTION = /(?<![\w.])postgres\s*\(/;

function walk(target: string, out: string[] = []): string[] {
  const stat = fs.statSync(target);
  if (stat.isDirectory()) {
    for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === ".next") continue;
      walk(path.join(target, entry.name), out);
    }
  } else if (/\.(ts|tsx|mjs|js)$/.test(target)) {
    out.push(target);
  }
  return out;
}

const isTestFile = (rel: string) => /\.test\.(ts|tsx)$/.test(rel) || rel.startsWith("src/test/");

function constructors(): string[] {
  const cwd = process.cwd();
  const hits: string[] = [];
  for (const root of SCAN_ROOTS) {
    const abs = path.join(cwd, root);
    if (!fs.existsSync(abs)) continue;
    for (const file of walk(abs)) {
      const rel = path.relative(cwd, file).split(path.sep).join("/");
      if (isTestFile(rel)) continue;
      const src = fs.readFileSync(file, "utf8");
      if (!/from\s+["']postgres["']/.test(src)) continue;
      if (src.split("\n").some((l) => !l.trim().startsWith("//") && !l.trim().startsWith("*") && CONSTRUCTION.test(l))) hits.push(rel);
    }
  }
  return hits.sort();
}

describe("postgres() is constructed only in approved modules", () => {
  it("has no unapproved client construction in runtime code", () => {
    const unapproved = constructors().filter((f) => !(f in APPROVED));
    expect(
      unapproved,
      `Construct a Postgres client only in an approved module (src/lib/db/index.ts caches it on globalThis). Found: ${unapproved.join(", ")}`
    ).toEqual([]);
  });

  it("keeps every approved module constructing a client, so the list does not rot", () => {
    const found = constructors();
    expect(Object.keys(APPROVED).filter((f) => !found.includes(f))).toEqual([]);
  });

  it("caches the app client on globalThis outside production", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src/lib/db/index.ts"), "utf8");
    expect(src).toMatch(/globalThis/);
    expect(src).toMatch(/NODE_ENV\s*!==\s*"production"/);
  });
});
