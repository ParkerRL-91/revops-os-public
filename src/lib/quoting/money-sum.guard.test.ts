// @vitest-environment node
/**
 * Guard: quote money is summed in integer cents. A float sum of line amounts drifts over
 * many lines (60 lines summed to 19319.700000000004, not 19319.70), and the quote total feeds the
 * approval threshold's strict comparison, so every money total goes through sumMoney (or sums
 * Math.round(x * 100) cents). This scans every Quoting surface for a float accumulation of a money
 * field. The parity-locked evaluator (rules/) is out of scope.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { sumMoney } from "./render-doc";

const ROOTS = ["src/lib/quoting", "src/components/quoting", "src/components/settings/quoting", "src/app/api/quoting", "src/app/(dashboard)/quoting"];
const SKIP = [/\/rules\//, /__fixtures__/, /\.test\.tsx?$/];
const FLOAT_SUM = /reduce\(\s*\(\s*(\w+)\s*,\s*(\w+)\s*\)\s*=>\s*\1\s*\+[^,]*\b(amount|price|total|computedAmount)\b/i;
const FLOAT_ACCUMULATE = /\+=\s*(Number\()?[\w.?]*\.(amount|price|computedAmount)\b/;
const CENTS = /Math\.round\(|sumMoney\(/;
const floatMoneySum = (text: string) => (FLOAT_SUM.test(text) || FLOAT_ACCUMULATE.test(text)) && !CENTS.test(text);

function files(dir: string): string[] {
  const abs = path.resolve(process.cwd(), dir);
  let entries: string[];
  try {
    entries = readdirSync(abs);
  } catch {
    return [];
  }
  return entries.flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(path.resolve(process.cwd(), full)).isDirectory()) return files(full);
    return /\.tsx?$/.test(name) && !SKIP.some((re) => re.test(full)) ? [full] : [];
  });
}

describe("money is summed in cents across Quoting", () => {
  it("no Quoting source accumulates a money field as a float", () => {
    const offenders: string[] = [];
    for (const file of ROOTS.flatMap(files)) {
      readFileSync(path.resolve(process.cwd(), file), "utf8")
        .split("\n")
        .forEach((text, i) => {
          if (floatMoneySum(text)) offenders.push(`${file}:${i + 1}: ${text.trim()}`);
        });
    }
    expect(offenders).toEqual([]);
  });

  it("the scan would catch the pattern it guards against", () => {
    expect(floatMoneySum("const t = items.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);")).toBe(true);
    expect(floatMoneySum("total += line.amount;")).toBe(true);
    expect(floatMoneySum("lines.reduce((sum, line) => sum + Math.round(line.computedAmount * 100), 0)")).toBe(false);
  });

  it("sumMoney adds 60 awkward amounts to the exact cent", () => {
    const amounts = Array.from({ length: 60 }, (_, i) => [19.99, 0.1, 33.33, 1234.56][i % 4]);
    expect(amounts.reduce((s, x) => s + x, 0)).not.toBe(19319.7);
    expect(sumMoney(amounts)).toBe(19319.7);
    expect(sumMoney(["0.10", "0.20", null, undefined, "x"])).toBe(0.3);
  });
});
