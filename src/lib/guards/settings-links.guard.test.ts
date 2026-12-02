import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The settings page picks its tab from the URL hash (`/settings#quoting`), not a query
 * parameter, so a `/settings?tab=...` link silently opens the General tab.
 */
const ROOT = join(process.cwd(), "src");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("guard: settings links use the hash", () => {
  it("no source links to /settings?tab=", () => {
    const offenders = sources(ROOT)
      .filter((path) => readFileSync(path, "utf8").includes("/settings?tab="))
      .map((path) => relative(process.cwd(), path));
    expect(offenders).toEqual([]);
  });
});
