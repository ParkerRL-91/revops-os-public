import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * FX-conversion guard.
 *
 * This guards a recurring defect class: SQL that reads a
 * currency-shaped deal/line-item property (amount, hs_mrr, hs_arr, hs_tcv,
 * hs_acv) into a numeric context WITHOUT converting to the home currency.
 * The platform convention is to
 * multiply by COALESCE(NULLIF(properties->>'hs_exchange_rate', '')::numeric, 1);
 * the rev-rec/ARR side instead derives FX as
 * hs_closed_amount_in_home_currency / amount.
 *
 * This test scans every non-test source file under src/ and fails when a
 * currency field is read inside a SQL string whose statement carries neither
 * conversion signal. It makes the recurring class fail CI instead of waiting
 * for a reviewer to find the next unconverted surface.
 *
 * An occurrence is EXEMPT when:
 *  - the enclosing SQL template literal (or, for string-built SQL, the file)
 *    mentions hs_exchange_rate or hs_closed_amount_in_home_currency — i.e.
 *    conversion happens in the same statement or is derived downstream from
 *    columns selected alongside; or
 *  - the field is only presence/sign-checked (IS [NOT] NULL, = '', = '0',
 *    > 0, < 0) — those comparisons are currency-scale-invariant; or
 *  - the file is in the allowlist below with a verified justification.
 *
 * A FOURTH round found the literal-field regex is blind to SQL
 * built from a *variable* field name — `` properties->>'${f}' `` inside a
 * numeric cast, where `f` comes from a caller-supplied field list that can
 * include a currency field. The `DYNAMIC_NUMERIC_FIELD_RE` check below flags
 * that shape (dynamic interpolation immediately cast `::numeric`, or wrapped
 * in SUM/AVG/MIN/MAX) with the same conversion-signal and allowlist rules,
 * scoped to files that read a caller/config-supplied field name rather than
 * one of a small fixed literal set (those are covered by the literal check).
 */

const CURRENCY_FIELD_RE = /properties\s*->>\s*'(amount|hs_mrr|hs_arr|hs_tcv|hs_acv)'/g;
// dealAmountHomeCurrencySql() is the shared home-currency conversion
// for deal `amount` (prefers amount_in_home_currency, falls back to
// amount × hs_exchange_rate). A statement that interpolates it — or reads the
// precomputed amount_in_home_currency field directly — is already converted.
const CONVERSION_SIGNALS =
  /hs_exchange_rate|hs_closed_amount_in_home_currency|amount_in_home_currency|dealAmountHomeCurrencySql/;
// Allows closing parens / NULLIF tails / casts between the field read and a
// scale-invariant comparison, but no identifiers (so "AS amount" or "> $4"
// threshold params stay flagged).
const PRESENCE_OR_SIGN_RE =
  /^[^A-Za-z]*(?:::numeric)?[^A-Za-z]*(IS\s+NOT\s+NULL|IS\s+NULL|!=\s*''|=\s*''|<>\s*''|=\s*'0'|>\s*0(?![\d.])|<\s*0(?![\d.]))/i;

// Dynamic interpolation `properties->>'${expr}'` immediately cast to
// ::numeric, or immediately wrapped in SUM(/AVG(/MIN(/MAX(— the shape a
// numeric-field-expr-style helper produces for a caller-supplied field name.
// Group 1 captures the interpolated expression for the allowlist/exemption checks.
const DYNAMIC_NUMERIC_FIELD_RE =
  /(?:SUM|AVG|MIN|MAX)\s*\(\s*(?:NULLIF\s*\(\s*)?properties\s*->>\s*'\$\{([^}]+)\}'|properties\s*->>\s*'\$\{([^}]+)\}'[^)]{0,20}\)?\s*::numeric/g;

// Every entry must state WHY the raw read is legitimate. Entries for files
// that no longer contain a flagged occurrence fail the stale-allowlist check.
const ALLOWLIST: Record<string, string> = {
  // The deal-amount-outlier check compares each deal's raw entered amount to
  // 10x the median of raw amounts. It is a data-entry-error heuristic that
  // intentionally operates on values as typed; FX (max ~1.7x in this org)
  // cannot produce the 10x outliers it hunts for.
  "src/lib/data-quality/built-in-checks.ts":
    "outlier check compares raw entered values to 10x median by design",
  // Static example SQL rendered as a textarea placeholder in the recipe
  // builder UI. It is documentation shown to the user, never executed.
  "src/components/recipe-builder/recipe-wizard.tsx":
    "placeholder example SQL in the recipe editor UI, never executed",
  // revRec.leakage.basis: "deal_currency" is an explicit
  // admin opt-in to compare leakage in the deal's own transaction currency
  // instead of home currency — the raw `amount` read here IS the feature,
  // not an accidental omission of FX conversion. Default basis remains
  // "home_currency" (DEAL_AMOUNT_HOME_CURRENCY_SQL, already FX-converted).
  "src/app/api/rev-rec/leakage/route.ts":
    "revRec.leakage.basis: 'deal_currency' intentionally compares raw transaction-currency amounts, opt-in only",
  // the GTM seed-deal picker labels each won deal with its
  // amount in the deal's own currency (returned alongside deal_currency_code
  // and formatted with that code). Amounts are never summed, compared or
  // ranked, so no cross-currency arithmetic happens; showing the transaction
  // currency lets the user recognize the deal as sold.
  "src/lib/gtm/plays/seed.ts":
    "won-deal picker displays each amount with its own currency code; never aggregated or compared",
};

// Same contract as ALLOWLIST, for the dynamic-field-interpolation check.
// (src/lib/filters/numeric-field-expr.ts's own ::numeric cast is exempted by
// the file-level hs_exchange_rate conversion signal, same as the literal
// check — it never needs an allowlist entry.)
const DYNAMIC_ALLOWLIST: Record<string, string> = {
  // (empty — src/lib/dashboard/aggregations.ts, the one former entry, was
  // dead code with zero callers and has been deleted per the project's
  // delete-unused-code rule,)
};

interface Violation {
  file: string;
  line: number;
  field: string;
  context: string;
}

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

/**
 * Minimal TS tokenizer: locates template-literal content ranges (so each SQL
 * statement can be checked for a conversion signal in isolation) and comment
 * ranges (so commented-out SQL is ignored). Handles escapes and ${} nesting.
 */
function tokenize(src: string): { templates: Array<[number, number]>; comments: Array<[number, number]> } {
  const templates: Array<[number, number]> = [];
  const comments: Array<[number, number]> = [];
  let i = 0;
  const n = src.length;
  let inString: string | null = null;
  while (i < n) {
    const c = src[i];
    const next = src[i + 1];
    if (inString) {
      if (c === "\\") { i += 2; continue; }
      if (c === inString) inString = null;
      i++;
      continue;
    }
    if (c === "/" && next === "/") {
      const start = i;
      while (i < n && src[i] !== "\n") i++;
      comments.push([start, i]);
      continue;
    }
    if (c === "/" && next === "*") {
      const start = i;
      i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) i++;
      i += 2;
      comments.push([start, i]);
      continue;
    }
    if (c === '"' || c === "'") { inString = c; i++; continue; }
    if (c === "`") {
      const start = i + 1;
      i++;
      let depth = 0;
      while (i < n) {
        const t = src[i];
        const tn = src[i + 1];
        if (t === "\\") { i += 2; continue; }
        if (depth === 0 && t === "`") break;
        if (t === "$" && tn === "{") { depth++; i += 2; continue; }
        if (depth > 0 && t === "}") { depth--; i++; continue; }
        i++;
      }
      templates.push([start, i]);
      i++;
      continue;
    }
    i++;
  }
  return { templates, comments };
}

function lineOf(src: string, idx: number): number {
  return src.slice(0, idx).split("\n").length;
}

function scan(): { violations: Violation[]; allowlistHits: Set<string> } {
  const srcRoot = path.join(process.cwd(), "src");
  const files = walk(srcRoot);
  const violations: Violation[] = [];
  const allowlistHits = new Set<string>();

  for (const file of files) {
    const src = fs.readFileSync(file, "utf8");
    CURRENCY_FIELD_RE.lastIndex = 0;
    if (!CURRENCY_FIELD_RE.test(src)) continue;
    const rel = path.relative(process.cwd(), file).split(path.sep).join("/");
    const { templates, comments } = tokenize(src);

    CURRENCY_FIELD_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = CURRENCY_FIELD_RE.exec(src)) !== null) {
      const idx = m.index;
      if (comments.some(([s, e]) => idx >= s && idx < e)) continue;
      const range = templates.find(([s, e]) => idx >= s && idx < e);
      // String-concatenated SQL falls back to file scope: coarser, but still
      // catches files with no conversion anywhere.
      const scope = range ? src.slice(range[0], range[1]) : src;
      if (CONVERSION_SIGNALS.test(scope)) continue;
      const after = src.slice(idx + m[0].length, idx + m[0].length + 80);
      if (PRESENCE_OR_SIGN_RE.test(after)) continue;
      if (ALLOWLIST[rel]) {
        allowlistHits.add(rel);
        continue;
      }
      violations.push({
        file: rel,
        line: lineOf(src, idx),
        field: m[1],
        context: src.slice(Math.max(0, idx - 70), idx + m[0].length + 70).replace(/\n/g, " "),
      });
    }
  }

  return { violations, allowlistHits };
}

/**
 * Second pass: dynamic `properties->>'${expr}'` interpolation read straight
 * into a numeric context (::numeric cast, or wrapped in SUM/AVG/MIN/MAX) with
 * no FX conversion signal anywhere in the file. Unlike the literal-field
 * check, this can't compare the interpolated name against the currency-field
 * list statically — `expr` is a runtime value — so it flags the *shape*
 * (any caller-supplied field cast straight to numeric) rather than proving a
 * currency field specifically reaches it. That shape is exactly how the
 * fields= branch bug looked before the fix, and it's cheap for a legitimate
 * non-currency dynamic-numeric site to add a comment and an allowlist entry.
 */
function scanDynamic(): { violations: Violation[]; allowlistHits: Set<string> } {
  const srcRoot = path.join(process.cwd(), "src");
  const files = walk(srcRoot);
  const violations: Violation[] = [];
  const allowlistHits = new Set<string>();

  for (const file of files) {
    const src = fs.readFileSync(file, "utf8");
    DYNAMIC_NUMERIC_FIELD_RE.lastIndex = 0;
    if (!DYNAMIC_NUMERIC_FIELD_RE.test(src)) continue;
    const rel = path.relative(process.cwd(), file).split(path.sep).join("/");
    const { templates, comments } = tokenize(src);

    DYNAMIC_NUMERIC_FIELD_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = DYNAMIC_NUMERIC_FIELD_RE.exec(src)) !== null) {
      const idx = m.index;
      if (comments.some(([s, e]) => idx >= s && idx < e)) continue;
      const range = templates.find(([s, e]) => idx >= s && idx < e);
      const scope = range ? src.slice(range[0], range[1]) : src;
      if (CONVERSION_SIGNALS.test(scope)) continue;
      if (CONVERSION_SIGNALS.test(src)) continue;
      if (DYNAMIC_ALLOWLIST[rel]) {
        allowlistHits.add(rel);
        continue;
      }
      violations.push({
        file: rel,
        line: lineOf(src, idx),
        field: m[1] ?? m[2] ?? "?",
        context: src.slice(Math.max(0, idx - 70), idx + m[0].length + 70).replace(/\n/g, " "),
      });
    }
  }

  return { violations, allowlistHits };
}

describe("FX conversion guard", () => {
  const { violations, allowlistHits } = scan();

  it("every SQL read of a currency field converts to home currency (or is a scale-invariant check)", () => {
    const report = violations
      .map((v) => `${v.file}:${v.line} [${v.field}]\n    ...${v.context}...`)
      .join("\n");
    expect(
      violations,
      `Found currency-field SQL reads without an FX conversion in the same statement.\n` +
        `Multiply by COALESCE(NULLIF(properties->>'hs_exchange_rate', '')::numeric, 1) ` +
        `, select hs_closed_amount_in_home_currency ` +
        `for downstream derivation, or allowlist with a verified justification.\n${report}`
    ).toEqual([]);
  });

  it("allowlist entries are still exercised (no stale exemptions)", () => {
    const stale = Object.keys(ALLOWLIST).filter((f) => !allowlistHits.has(f));
    expect(
      stale,
      `Allowlist entries no longer match any flagged occurrence — remove them: ${stale.join(", ")}`
    ).toEqual([]);
  });
});

describe("FX conversion guard — dynamic field interpolation", () => {
  const { violations, allowlistHits } = scanDynamic();

  it("every caller-supplied field cast to numeric converts to home currency (or is allowlisted)", () => {
    const report = violations
      .map((v) => `${v.file}:${v.line} [${v.field}]\n    ...${v.context}...`)
      .join("\n");
    expect(
      violations,
      `Found a dynamic properties->>'\${...}' interpolation cast straight to numeric ` +
        `(or wrapped in SUM/AVG/MIN/MAX) with no hs_exchange_rate conversion anywhere in the ` +
        `file. If the interpolated field can be a currency field (amount/hs_mrr/hs_arr/hs_tcv/` +
        `hs_acv), route it through numericFieldExpr() (src/lib/filters/numeric-field-expr.ts). ` +
        `If it genuinely can't be a currency field, allowlist it with a verified justification.\n${report}`
    ).toEqual([]);
  });

  it("dynamic allowlist entries are still exercised (no stale exemptions)", () => {
    const stale = Object.keys(DYNAMIC_ALLOWLIST).filter((f) => !allowlistHits.has(f));
    expect(
      stale,
      `Dynamic allowlist entries no longer match any flagged occurrence — remove them: ${stale.join(", ")}`
    ).toEqual([]);
  });
});
