import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * Single signal insert path.
 *
 * `insertSignals` in src/lib/gtm/signals/assign.ts assigns every signal an owner and a due time in
 * the same transaction. A signal inserted anywhere else would have neither, and its owner would
 * never be told. This scan fails when any non-test source file other than assign.ts inserts into
 * gtm_signals, by drizzle or by raw SQL.
 */

const root = path.resolve(__dirname, "../../..");
const ALLOWED = new Set(["src/lib/gtm/signals/assign.ts"]);
const PATTERNS = [/\.insert\(\s*gtmSignals\s*\)/, /INSERT\s+INTO\s+"?gtm_signals"?/i];

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe("gtm_signals insert path", () => {
  it("only insertSignals inserts into gtm_signals", () => {
    const offenders = sourceFiles(path.join(root, "src"))
      .map((f) => path.relative(root, f))
      .filter((rel) => !ALLOWED.has(rel))
      .filter((rel) => PATTERNS.some((p) => p.test(fs.readFileSync(path.join(root, rel), "utf8"))));
    expect(offenders).toEqual([]);
  });

  it("recognizes both insert shapes (the scan is not vacuous)", () => {
    expect(PATTERNS[0].test("await db.insert(gtmSignals).values(rows)")).toBe(true);
    expect(PATTERNS[1].test("INSERT INTO gtm_signals (org_id) VALUES ($1)")).toBe(true);
    expect(PATTERNS.some((p) => p.test(fs.readFileSync(path.join(root, "src/lib/gtm/signals/assign.ts"), "utf8")))).toBe(true);
  });
});
