import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * Home-currency guard.
 *
 * A deal's `amount` is stored in its own transaction currency. Summing it at
 * face value across a multi-currency portal understates the total. The correct home-
 * currency amount is
 *   COALESCE(amount_in_home_currency, amount × COALESCE(hs_exchange_rate, 1))
 * and it lives in exactly one place: dealAmountHomeCurrencySql() in
 * src/lib/metrics/home-currency.ts.
 *
 * This scan fails when a source file under src/lib or src/app/api builds that
 * math inline instead of importing the helper. Two shapes are flagged:
 *   1. `amount × COALESCE(... hs_exchange_rate ...)` — the pre-fix pattern,
 *      which multiplied by 1 (hs_exchange_rate is blank on non-multi-currency
 *      portals) and summed mixed currencies as home currency.
 *   2. any read of `amount_in_home_currency` in SQL — the new home field must
 *      only be assembled by the helper, never hand-rolled at a call site.
 *
 * A file is EXEMPT only when it is on the allowlist below with a verified
 * justification. Importing the helper is NOT a blanket exemption: a file that
 * delegates via `${dealAmountHomeCurrencySql()}` never contains the literal
 * inline pattern in source, so a match means a real hand-rolled regression
 * even if the file also uses the helper elsewhere.
 */

// The pre-fix inline expression: an `amount` numeric read multiplied by a
// COALESCE that references hs_exchange_rate. Tolerates an optional table-alias
// prefix and arbitrary whitespace/newlines between the two operands.
const AMOUNT_TIMES_FX_RE =
  /NULLIF\(\s*(?:[A-Za-z_][A-Za-z0-9_]*\.)?properties\s*->>\s*'amount'\s*,\s*''\)\s*::numeric\s*\*\s*COALESCE\(\s*NULLIF\(\s*(?:[A-Za-z_][A-Za-z0-9_]*\.)?properties\s*->>\s*'hs_exchange_rate'/g;

// Any SQL read of the precomputed home-currency amount field.
const HOME_FIELD_RE = /properties\s*->>\s*'amount_in_home_currency'/g;

// Every entry states WHY the raw match is legitimate here. An entry that no
// longer matches any occurrence fails the stale-allowlist check.
// (Note: the rev-rec/ARR family reads `hs_closed_amount_in_home_currency`, a
// distinct field that matches NEITHER regex, so it needs no entry. Files that
// import and delegate to the helper are exempt via HELPER_IMPORT_RE below.)
const ALLOWLIST: Record<string, string> = {
  // (The helper's own definition, src/lib/metrics/home-currency.ts, builds the
  // expression with a `${accessor}` template variable rather than the literal
  // `properties->>'amount_in_home_currency'`, so it matches neither regex and
  // needs no entry.)
  // LLM prompt guidance strings, not executed SQL — they instruct the model to
  // use the home-currency expression and are never run against the DB. nlq's
  // executable path (AMOUNT_HOME_SQL) already uses the helper; the match here
  // is prompt text describing amount_in_home_currency to the model.
  "src/lib/nlq/engine.ts":
    "LLM prompt guidance text names amount_in_home_currency; executable AMOUNT_HOME_SQL uses the helper",
  "src/lib/ai/query-translator.ts":
    "LLM prompt guidance text describing the home-currency expression, never executed",
};

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function lineOf(src: string, idx: number): number {
  return src.slice(0, idx).split("\n").length;
}

interface Violation {
  file: string;
  line: number;
  kind: string;
  context: string;
}

function scan(): { violations: Violation[]; allowlistHits: Set<string> } {
  const roots = [
    path.join(process.cwd(), "src", "lib"),
    path.join(process.cwd(), "src", "app", "api"),
  ];
  const files = roots.flatMap((r) => (fs.existsSync(r) ? walk(r) : []));
  const violations: Violation[] = [];
  const allowlistHits = new Set<string>();

  for (const file of files) {
    const src = fs.readFileSync(file, "utf8");
    AMOUNT_TIMES_FX_RE.lastIndex = 0;
    HOME_FIELD_RE.lastIndex = 0;
    const hasInlineMath = AMOUNT_TIMES_FX_RE.test(src);
    const hasHomeField = HOME_FIELD_RE.test(src);
    if (!hasInlineMath && !hasHomeField) continue;

    const rel = path.relative(process.cwd(), file).split(path.sep).join("/");

    if (ALLOWLIST[rel]) {
      allowlistHits.add(rel);
      continue;
    }

    const collect = (re: RegExp, kind: string) => {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(src)) !== null) {
        violations.push({
          file: rel,
          line: lineOf(src, m.index),
          kind,
          context: src.slice(Math.max(0, m.index - 40), m.index + 60).replace(/\n/g, " "),
        });
      }
    };
    collect(AMOUNT_TIMES_FX_RE, "amount × hs_exchange_rate");
    collect(HOME_FIELD_RE, "inline amount_in_home_currency read");
  }

  return { violations, allowlistHits };
}

describe("home-currency guard", () => {
  const { violations, allowlistHits } = scan();

  it("every deal-amount home-currency expression routes through dealAmountHomeCurrencySql", () => {
    const report = violations
      .map((v) => `${v.file}:${v.line} [${v.kind}]\n    ...${v.context}...`)
      .join("\n");
    expect(
      violations,
      `Found inline deal-amount home-currency math. Import and use ` +
        `dealAmountHomeCurrencySql() from src/lib/metrics/home-currency.ts, or ` +
        `allowlist the file with a verified justification.\n${report}`,
    ).toEqual([]);
  });

  it("allowlist entries are still exercised (no stale exemptions)", () => {
    const stale = Object.keys(ALLOWLIST).filter((f) => !allowlistHits.has(f));
    expect(
      stale,
      `Allowlist entries no longer match any flagged occurrence — remove them: ${stale.join(", ")}`,
    ).toEqual([]);
  });
});
