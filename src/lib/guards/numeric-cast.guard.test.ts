import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * Numeric-cast guard.
 *
 * `GET /api/rev-rec/leakage` returned a hard HTTP 500 against real data:
 * `(co.properties->>'hs_closed_amount_in_home_currency')::numeric` throws
 * `invalid input syntax for type numeric: ""` when the JSONB text property
 * is an empty string. `COALESCE(...::numeric, 0)` does NOT protect against
 * this — the cast throws before COALESCE ever evaluates — so every unguarded
 * `(properties->>'x')::numeric` cast is a latent 500 for any org whose data
 * has a blank in that column.
 *
 * The house-style safe pattern (already used in src/lib/pipeline/probability.ts,
 * src/app/api/rev-rec/generate/route.ts, and the filter engine's
 * filterRuleToSql) is `NULLIF(properties->>'x', '')::numeric` — an empty
 * string becomes NULL, so SUM/AVG ignore it, COALESCE fallbacks apply, and
 * comparisons exclude the row. No crash.
 *
 * This test scans every non-test source file under src/ and fails when a
 * `properties->>'...'` read is cast straight to `::numeric` without an
 * immediately preceding `NULLIF(`. It makes the recurring class fail CI
 * instead of waiting for the next org's blank field to find the next
 * unguarded cast site.
 */

const UNGUARDED_CAST_RE = /properties\s*->>\s*'[^']*'\s*\)?\s*::numeric/g;
const NULLIF_LOOKBACK = 25;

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

interface Violation {
  file: string;
  line: number;
  context: string;
}

function lineOf(src: string, idx: number): number {
  return src.slice(0, idx).split("\n").length;
}

function scan(): Violation[] {
  const srcRoot = path.join(process.cwd(), "src");
  const files = walk(srcRoot);
  const violations: Violation[] = [];

  for (const file of files) {
    const src = fs.readFileSync(file, "utf8");
    UNGUARDED_CAST_RE.lastIndex = 0;
    if (!UNGUARDED_CAST_RE.test(src)) continue;
    const rel = path.relative(process.cwd(), file).split(path.sep).join("/");

    UNGUARDED_CAST_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = UNGUARDED_CAST_RE.exec(src)) !== null) {
      const idx = m.index;
      const before = src.slice(Math.max(0, idx - NULLIF_LOOKBACK), idx);
      if (before.includes("NULLIF(")) continue;
      violations.push({
        file: rel,
        line: lineOf(src, idx),
        context: src.slice(Math.max(0, idx - 40), idx + m[0].length + 20).replace(/\n/g, " "),
      });
    }
  }

  return violations;
}

// Template-built cast scan.
//
// The literal-regex scan above matches only `properties->>'literal'::numeric`
// in source. The recipe engine builds its casts from template strings
// `(${fieldExpr})::numeric`, where `fieldExpr` is a `properties->>'x'` read
// stitched in at runtime — so the literal never appears and the scan is blind
// to it. That blind spot is exactly where the filter/date casts hid.
//
// This scan targets the file(s) that build casts from templates, finds every
// `)::numeric` / `)::timestamp` close, resolves the parenthesized group it
// closes, and flags it unless that group is a NULLIF(...) call (either the
// group itself is `NULLIF(...)` or it wraps one: `(NULLIF(...))`).
//
// Scope note: this is deliberately restricted to the recipe engine, the only
// site that emits template-built JSONB casts. Broadening it repo-wide would
// re-flag pre-existing literal casts already covered by the scan above and
// unrelated hand-written SQL owned by other tasks.
const TEMPLATE_CAST_FILES = ["src/lib/recipes/engine.ts"];
const TEMPLATE_CAST_RE = /\)::(?:numeric|timestamp)/g;

// Legitimately-guarded or non-JSONB template casts. Each entry documents WHY
// the site is safe. `reason` is a substring that must appear in the cast's
// surrounding context for the entry to apply.
// removed the last entry: DATE_DIFF now reads its argument through
// the guarded timestamp reader like every other cast.
const TEMPLATE_CAST_ALLOWLIST: { file: string; reason: string }[] = [];

// A SQL CAST(<template> AS <type>) to anything but text throws on values it
// cannot read, the same class as an unguarded ::numeric. The
// recipe engine casts through its guarded readers instead.
const DYNAMIC_CAST_RE = /CAST\(\$\{[^}]+\}\s+AS\s+(?!text\))/g;

export function unguardedSqlCasts(src: string): string[] {
  return [...src.matchAll(DYNAMIC_CAST_RE)].map((m) => src.slice(m.index!, m.index! + 60));
}

function matchingOpenIndex(src: string, closeIdx: number): number {
  // closeIdx points at the ')' char. Walk back tracking paren depth.
  let depth = 0;
  for (let i = closeIdx; i >= 0; i--) {
    const ch = src[i];
    if (ch === ")") depth++;
    else if (ch === "(") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function scanTemplateCasts(): Violation[] {
  const violations: Violation[] = [];

  for (const rel of TEMPLATE_CAST_FILES) {
    const full = path.join(process.cwd(), rel);
    if (!fs.existsSync(full)) continue;
    const src = fs.readFileSync(full, "utf8");
    TEMPLATE_CAST_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = TEMPLATE_CAST_RE.exec(src)) !== null) {
      const closeIdx = m.index; // position of ')'
      const openIdx = matchingOpenIndex(src, closeIdx);
      if (openIdx === -1) continue;
      // Guarded if the group is a NULLIF(...) call, or wraps one immediately.
      const before = src.slice(Math.max(0, openIdx - 8), openIdx);
      const inner = src.slice(openIdx + 1, openIdx + 8);
      if (/NULLIF$/.test(before) || /^\s*NULLIF/.test(inner)) continue;
      const context = src.slice(Math.max(0, closeIdx - 45), closeIdx + m[0].length + 5).replace(/\n/g, " ");
      if (TEMPLATE_CAST_ALLOWLIST.some((a) => a.file === rel && context.includes(a.reason))) continue;
      violations.push({ file: rel, line: lineOf(src, closeIdx), context });
    }
  }

  return violations;
}

describe("Numeric-cast guard", () => {
  it("the recipe engine has no CAST(... AS <non-text>) on a template value", () => {
    for (const file of TEMPLATE_CAST_FILES) {
      expect(unguardedSqlCasts(fs.readFileSync(path.join(process.cwd(), file), "utf8")), file).toEqual([]);
    }
  });

  it("detects the CAST class it guards (break-proof)", () => {
    expect(unguardedSqlCasts("return `CAST(${baseExpr} AS ${validateCastType(raw(0))})`;")).toHaveLength(1);
    expect(unguardedSqlCasts("return `CAST(${baseExpr} AS numeric)`;")).toHaveLength(1);
    expect(unguardedSqlCasts("return `CAST(${baseExpr} AS text)`;")).toHaveLength(0);
  });

  const violations = scan();

  it("every JSONB properties->>'x' read cast to ::numeric is guarded with NULLIF(x, '')", () => {
    const report = violations
      .map((v) => `${v.file}:${v.line}\n    ...${v.context}...`)
      .join("\n");
    expect(
      violations,
      `Found properties->>'...' reads cast straight to ::numeric with no NULLIF('') guard.\n` +
        `An empty-string property value makes Postgres throw "invalid input syntax for type ` +
        `numeric" BEFORE any surrounding COALESCE can apply — a hard 500 on real data (see ` +
        `GET /api/rev-rec/leakage). Wrap the cast operand in NULLIF(x, ''), e.g. ` +
        `(properties->>'amount')::numeric -> NULLIF(properties->>'amount', '')::numeric.\n${report}`
    ).toEqual([]);
  });

  // Template-aware class guard.
  //
  // The literal-source scan above is blind to casts assembled from template
  // strings — e.g. src/lib/recipes/engine.ts builds `(${fieldExpr})::numeric`
  // where `fieldExpr` is a `properties->>'x'` read stitched in at runtime, so
  // the literal `properties->>'...'::numeric` never appears in source. The
  // recipe filter/date operators were exactly this blind spot: the
  // surviving sibling of the class. This check catches the template
  // style by flagging any `)::numeric` / `)::timestamp` close whose immediately
  // preceding parenthesized group is NOT a NULLIF(...) call.
  const templateViolations = scanTemplateCasts();

  it("every template-built ::numeric/::timestamp cast closes a NULLIF(...) group", () => {
    const report = templateViolations
      .map((v) => `${v.file}:${v.line}\n    ...${v.context}...`)
      .join("\n");
    expect(
      templateViolations,
      `Found a template-built ")::numeric" / ")::timestamp" cast whose operand is a bare ` +
        `parenthesized group, not NULLIF(x, ''). The literal-source scan can't see these ` +
        `(the JSONB read is stitched in at runtime), so they slip through as latent 500s on ` +
        `empty-string values — the recipe-filter class. Wrap the cast operand: ` +
        `(${"${expr}"})::numeric -> NULLIF(${"${expr}"}, '')::numeric.\n${report}`
    ).toEqual([]);
  });
});
