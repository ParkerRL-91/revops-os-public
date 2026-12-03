/**
 * Catalog integrity. Every template and breakdown
 * builds a config that passes the same parser every recipe route uses.
 */
import { describe, expect, it } from "vitest";
import { parseRecipeConfig } from "@/lib/recipes/config-schema";
import { buildRecipeQuery } from "@/lib/recipes/engine";
import type { FilterGroup, FilterRule } from "@/types";
import { LINKED_METRICS, METRIC_TEMPLATES } from "./catalog";
import { buildGuidedMetric, paramsFor, windowsFor } from "./build";
import { reportTypes } from "./narrowing";
import { GOALS, BREAKDOWNS, WINDOW_LABELS, AREA_LABELS } from "./vocabulary";
import { PARAMS } from "./params";
import { richContext } from "./test-fixtures";
import type { BreakdownId, MetricArea } from "./types";

function leafRules(group: FilterGroup | null | undefined): FilterRule[] {
  if (!group) return [];
  return group.rules.flatMap((r) => ("rules" in r && Array.isArray((r as FilterGroup).rules) ? leafRules(r as FilterGroup) : [r as FilterRule]));
}

const ctx = richContext();

describe("guided metrics catalog", () => {
  it("reaches at least 100 distinct report types, with every area represented", () => {
    const types = reportTypes();
    const keys = new Set(types.map((t) => `${t.templateId}:${t.breakdown}`));
    expect(keys.size).toBe(types.length);
    expect(types.length).toBeGreaterThanOrEqual(100);
    const byArea = new Map<MetricArea, number>();
    for (const t of METRIC_TEMPLATES) byArea.set(t.area, (byArea.get(t.area) ?? 0) + t.breakdowns.length);
    for (const area of Object.keys(AREA_LABELS) as MetricArea[]) expect(byArea.get(area) ?? 0).toBeGreaterThanOrEqual(20);
  });

  it("gives every template a unique id and every required field", () => {
    const ids = METRIC_TEMPLATES.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const linked of LINKED_METRICS) expect(ids).not.toContain(linked.id);
    for (const t of METRIC_TEMPLATES) {
      expect(t.name.length, t.id).toBeGreaterThan(3);
      expect(t.description, t.id).toMatch(/\.$/);
      expect(t.help.length, t.id).toBeGreaterThan(30);
      expect(t.goals.length, t.id).toBeGreaterThan(0);
      expect(t.keywords.length, t.id).toBeGreaterThan(0);
      expect(t.breakdowns.length, t.id).toBeGreaterThan(0);
      expect(t.requirements.length, t.id).toBeGreaterThan(0);
      expect(new Set(t.breakdowns).size, t.id).toBe(t.breakdowns.length);
      if (t.windowKind !== "none") expect(t.dateProp, t.id).toBeTruthy();
      for (const b of t.breakdowns) {
        const def = BREAKDOWNS[b];
        if (def.kind === "property" && b !== "none") expect(def.property?.[t.object], `${t.id} ${b}`).toBeTruthy();
      }
      for (const goal of t.goals) expect(GOALS.map((g) => g.id)).toContain(goal);
    }
  });

  it("builds a config that passes parseRecipeConfig for every template, breakdown and window", () => {
    let built = 0;
    for (const t of METRIC_TEMPLATES) {
      const windows = windowsFor(t).length > 0 ? windowsFor(t) : ["all_time" as const];
      for (const breakdown of t.breakdowns) {
        for (const window of windows) {
          const metric = buildGuidedMetric(t, { breakdown, window }, ctx);
          const parsed = parseRecipeConfig(JSON.parse(JSON.stringify(metric.config)));
          expect(parsed.ok ? [] : parsed.errors, `${t.id} ${breakdown} ${window}`).toEqual([]);
          expect(() => buildRecipeQuery(metric.config, "00000000-0000-0000-0000-000000000001")).not.toThrow();
          expect(metric.config.sqlMode, t.id).toBeFalsy();
          expect(metric.columns.map((c) => c.key), t.id).toContain(metric.primary);
          built++;
        }
      }
    }
    expect(built).toBeGreaterThan(500);
  });

  it("never filters literal closed-won or closed-lost stage ids; open and won come from the HubSpot flags", () => {
    for (const t of METRIC_TEMPLATES) {
      for (const breakdown of t.breakdowns) {
        const { config } = buildGuidedMetric(t, { breakdown }, ctx);
        const rules = [...leafRules(config.filters), ...config.aggregations.flatMap((a) => leafRules(a.filter))];
        for (const r of rules) {
          expect(r.field.endsWith(".dealstage"), `${t.id}: ${r.field}`).toBe(false);
          expect(String(r.value), `${t.id}: ${r.field}`).not.toMatch(/^closed(won|lost)$/i);
        }
      }
    }
    const winRate = buildGuidedMetric(METRIC_TEMPLATES.find((t) => t.id === "win_rate")!, {}, ctx).config;
    expect(leafRules(winRate.filters)).toContainEqual({ field: "deals.hs_is_closed", op: "eq", value: "true" });
    expect(winRate.aggregations[0].filter?.rules).toContainEqual({ field: "deals.hs_is_closed_won", op: "eq", value: "true" });
  });

  it("asks the breakdown's mapping question only with that breakdown", () => {
    const winRate = METRIC_TEMPLATES.find((t) => t.id === "win_rate")!;
    expect(paramsFor(winRate, "none" as BreakdownId)).toEqual(["pipeline"]);
    expect(paramsFor(winRate, "rep")).toEqual(["pipeline", "ownerProperty"]);
    expect(paramsFor(winRate, "segment")).toEqual(["pipeline", "segmentProperty"]);
  });

  it("follows the fiscal year for quarter and year windows", () => {
    const t = METRIC_TEMPLATES.find((x) => x.id === "bookings")!;
    const fiscal = buildGuidedMetric(t, { window: "this_quarter" }, richContext({ fiscalYearStartMonth: 4 }));
    expect(leafRules(fiscal.config.filters)).toContainEqual({ field: "deals.closedate", op: "this_quarter", value: "4" });
    expect(fiscal.definition.join(" ")).toMatch(/fiscal periods/);
    const calendar = buildGuidedMetric(t, { window: "this_quarter" }, ctx);
    expect(leafRules(calendar.config.filters)).toContainEqual({ field: "deals.closedate", op: "this_quarter", value: "" });
  });

  it("uses plain English with no em dashes in any user-facing copy", () => {
    const copy: string[] = [];
    for (const t of METRIC_TEMPLATES) copy.push(t.name, t.description, t.help);
    for (const l of LINKED_METRICS) copy.push(l.name, l.description, l.help);
    for (const g of GOALS) copy.push(g.label, g.hint, g.focus.question, ...g.focus.options.map((o) => o.label));
    for (const p of Object.values(PARAMS)) copy.push(p.question, p.help, ...(p.choices ?? []).map((c) => c.label));
    for (const b of Object.values(BREAKDOWNS)) copy.push(b.label, b.column);
    copy.push(...Object.values(WINDOW_LABELS));
    for (const t of METRIC_TEMPLATES) for (const b of t.breakdowns) copy.push(...buildGuidedMetric(t, { breakdown: b }, ctx).definition);
    for (const text of copy) {
      expect(text, text).not.toMatch(/[—–]/);
    }
  });

  it("explains jargon where it is used (ACV, NRR, GRR, MQL, SQL, ARR, MRR)", () => {
    const byId = (id: string) => METRIC_TEMPLATES.find((t) => t.id === id)!;
    expect(byId("nrr").name).toMatch(/Net revenue retention/);
    expect(byId("grr").name).toMatch(/Gross revenue retention/);
    expect(byId("new_mqls").name).toMatch(/marketing qualified leads/);
    expect(byId("new_sqls").name).toMatch(/sales qualified leads/);
    expect(byId("arr_won").description).toMatch(/Annual recurring revenue/);
    expect(byId("mrr_won").description).toMatch(/Monthly recurring revenue/);
    expect(byId("avg_arr_per_deal").help).toMatch(/annual contract value \(ACV\)/);
  });
});
