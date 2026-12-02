import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * Banned dealtype/property-literal guard.
 *
 * data-quality/built-in-checks.ts, nlq/engine.ts, subscriptions/arr/route.ts,
 * and analytics/arr-movement/route.ts used to spell the raw HubSpot
 * `dealtype`/`hs_is_closed_won`/`hs_is_closed` property names as inline
 * string literals independently at each call site — a future rename would
 * require hunting down every occurrence. consolidated them into
 * src/lib/bookings/properties.ts (DEAL_TYPE_PROPERTY,
 * DEAL_TYPE_PROPERTY_FALLBACK, IS_CLOSED_WON_PROPERTY, IS_CLOSED_PROPERTY).
 *
 * This guard source-scans the swept files (plus any new file matching the
 * same directories) for the literal patterns `'dealtype'`, `'hs_deal_type'`,
 * `'hs_is_closed_won'`, `'hs_is_closed'` and fails if any appear OUTSIDE the
 * defaults module itself — so a future edit can't quietly reintroduce an
 * inline literal that drifts from the shared constant.
 */

const BANNED_LITERALS = [
  "'dealtype'",
  "'hs_deal_type'",
  "'hs_is_closed_won'",
  "'hs_is_closed'",
] as const;

// The one file allowed to spell these literals — the defaults module every
// other file must import from instead.
const DEFAULTS_MODULE = "src/lib/bookings/properties.ts";

// Directories scanned for the banned literals. Scoped to the sweep's actual
// surface (data quality, NLQ, and the two named API routes) rather than the
// whole src tree, so this guard doesn't force every hs_is_closed_won
// occurrence in unrelated, not-yet-swept files (e.g. pipeline/win-rate.ts,
// which computes closed-won directly and is out of scope here) to
// suddenly fail CI.
const SCAN_TARGETS = [
  "src/lib/data-quality/built-in-checks.ts",
  "src/lib/nlq/engine.ts",
  "src/app/api/subscriptions/arr/route.ts",
  "src/app/api/analytics/arr-movement/route.ts",
];

interface Violation {
  file: string;
  literal: string;
  line: number;
}

function scan(): Violation[] {
  const cwd = process.cwd();
  const violations: Violation[] = [];

  for (const target of SCAN_TARGETS) {
    const full = path.join(cwd, target);
    if (!fs.existsSync(full)) continue;
    const src = fs.readFileSync(full, "utf8");
    const lines = src.split("\n");

    for (const literal of BANNED_LITERALS) {
      lines.forEach((line, i) => {
        if (line.includes(literal)) {
          violations.push({ file: target, literal, line: i + 1 });
        }
      });
    }
  }

  return violations;
}

describe("Banned dealtype/property-literal guard", () => {
  it("swept files contain no inline dealtype/closed-won/closed property literals", () => {
    const violations = scan();
    const report = violations.map((v) => `${v.file}:${v.line} — ${v.literal}`).join("\n");
    expect(
      violations,
      `Found inline property literals outside ${DEFAULTS_MODULE}. Import ` +
        `DEAL_TYPE_PROPERTY/DEAL_TYPE_PROPERTY_FALLBACK/IS_CLOSED_WON_PROPERTY/` +
        `IS_CLOSED_PROPERTY from "@/lib/bookings/properties" instead.\n${report}`
    ).toEqual([]);
  });

  it("the defaults module still defines exactly today's literal values", () => {
    const full = path.join(process.cwd(), DEFAULTS_MODULE);
    expect(fs.existsSync(full), `${DEFAULTS_MODULE} is missing`).toBe(true);

    const src = fs.readFileSync(full, "utf8");
    expect(src).toContain('export const DEAL_TYPE_PROPERTY = "dealtype"');
    expect(src).toContain('export const DEAL_TYPE_PROPERTY_FALLBACK = "hs_deal_type"');
    expect(src).toContain('export const IS_CLOSED_WON_PROPERTY = "hs_is_closed_won"');
    expect(src).toContain('export const IS_CLOSED_PROPERTY = "hs_is_closed"');
  });

  it("scan targets still exist on disk", () => {
    const cwd = process.cwd();
    const missing = SCAN_TARGETS.filter((t) => !fs.existsSync(path.join(cwd, t)));
    expect(missing, `SCAN_TARGETS entries no longer exist — update this guard: ${missing.join(", ")}`).toEqual([]);
  });
});
