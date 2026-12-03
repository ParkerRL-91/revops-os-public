/**
 * Narrowing engine and the generated catalog doc.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { METRIC_TEMPLATES } from "./catalog";
import { renderCatalogMarkdown, catalogStats } from "./catalog-doc";
import { linkedForGoal, questionsFor, reportTypes, searchMetrics, suggestMetrics, templatesForGoal, FOCUS_TEMPLATES } from "./narrowing";
import { GOALS } from "./vocabulary";
import type { ReadinessStatus } from "./types";

const allReady = () => "ready" as ReadinessStatus;

describe("narrowing", () => {
  it("asks at most three questions after the goal, every focus option leads to metrics", () => {
    for (const goal of GOALS) {
      const questions = questionsFor(goal.id);
      expect(questions.length).toBeLessThanOrEqual(3);
      expect(questions[0].id).toBe("focus");
      for (const option of goal.focus.options) {
        const suggestions = suggestMetrics({ goal: goal.id, focus: option.id }, allReady);
        expect(suggestions.length, `${goal.id}/${option.id}`).toBeGreaterThan(0);
      }
      expect(templatesForGoal(goal.id).length).toBeGreaterThanOrEqual(4);
    }
  });

  it("every focus tag points only at real templates", () => {
    const ids = new Set(METRIC_TEMPLATES.map((t) => t.id));
    for (const [tag, list] of Object.entries(FOCUS_TEMPLATES)) for (const id of list) expect(ids.has(id), `${tag}: ${id}`).toBe(true);
    for (const goal of GOALS) for (const o of goal.focus.options) for (const tag of o.tags) expect(FOCUS_TEMPLATES[tag], tag).toBeDefined();
  });

  it("puts the focus's best metric first and applies the chosen view and window", () => {
    const [first] = suggestMetrics({ goal: "hit_number", focus: "coverage", view: "number", window: "this_quarter" }, allReady);
    expect(first.templateId).toBe("pipeline_coverage");
    expect(first.breakdown).toBe("none");
    expect(first.window).toBe("this_quarter");
    const reps = suggestMetrics({ goal: "reps_help", focus: "results", view: "rep" }, allReady);
    expect(reps.every((s) => s.breakdown === "rep")).toBe(true);
    const trend = suggestMetrics({ goal: "revenue_trend", focus: "bookings", view: "time" }, allReady);
    expect(trend[0]).toMatchObject({ templateId: "bookings", breakdown: "month" });
  });

  it("orders Ready, then Needs a quick answer, then Unavailable", () => {
    const status: Record<string, ReadinessStatus> = { pipeline_coverage: "needs_answer", open_pipeline: "unavailable", weighted_pipeline: "ready", commit_pipeline: "ready" };
    const out = suggestMetrics({ goal: "hit_number", focus: "coverage" }, (id) => status[id] ?? "ready");
    const ranks = out.map((s) => ["ready", "needs_answer", "unavailable"].indexOf(s.status));
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    expect(out.at(-2)?.templateId).toBe("pipeline_coverage");
    expect(out.at(-1)?.templateId).toBe("open_pipeline");
  });

  it("lists linked metrics for their goals", () => {
    expect(linkedForGoal("reps_help").map((m) => m.id)).toContain("rep_quota_attainment");
    expect(linkedForGoal("trust_data").map((m) => m.id)).toContain("forecast_vs_actual");
  });
});

describe("search", () => {
  it("finds metrics in any area by name, keyword and description, regardless of goal", () => {
    expect(searchMetrics("win rate")[0].templateId).toBe("win_rate");
    expect(searchMetrics("NRR")[0].templateId).toBe("nrr");
    expect(searchMetrics("missing close date")[0].templateId).toBe("missing_close_date");
    expect(searchMetrics("meetings").map((h) => h.templateId)).toContain("meetings_logged");
    expect(searchMetrics("MQL").map((h) => h.templateId)).toContain("new_mqls");
    expect(searchMetrics("x")).toEqual([]);
  });

  it("reads a breakdown word in the query", () => {
    const [hit] = searchMetrics("win rate by rep");
    expect(hit).toMatchObject({ templateId: "win_rate", breakdown: "rep", title: "Win rate by rep" });
    expect(searchMetrics("bookings by month")[0]).toMatchObject({ templateId: "bookings", breakdown: "month" });
    // "marketing" must not be read as a market segment.
    expect(searchMetrics("marketing sourced")[0].breakdown).not.toBe("segment");
  });
});

describe("generated catalog doc", () => {
  it("docs/guided-metrics-catalog.md matches the catalog (regenerate with scripts/write-guided-metrics-catalog.ts)", () => {
    const committed = readFileSync(join(process.cwd(), "docs/guided-metrics-catalog.md"), "utf8");
    expect(committed).toBe(renderCatalogMarkdown());
  });

  it("counts report types the same way the narrowing engine does", () => {
    expect(catalogStats().reportTypes).toBe(reportTypes().length);
  });
});
