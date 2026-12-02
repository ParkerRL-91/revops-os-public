import { describe, it, expect } from "vitest";
import { DASHBOARD_TEMPLATES, instantiateTemplate, getTemplateById } from "./templates";

const VALID_CHART_TYPES = new Set([
  "metric_card", "bar_chart", "bar_chart_horizontal", "line_chart", "area_chart",
  "pie_chart", "stacked_bar", "scatter", "funnel", "data_table", "leaderboard",
]);

const VALID_OBJECT_TYPES = new Set(["deals", "contacts", "companies", "tickets"]);

describe("DASHBOARD_TEMPLATES", () => {
  it("has 10 templates", () => {
    expect(DASHBOARD_TEMPLATES).toHaveLength(10);
  });

  it("all templates have required fields", () => {
    for (const t of DASHBOARD_TEMPLATES) {
      expect(t.id).toBeTruthy();
      expect(t.name).toBeTruthy();
      expect(t.description).toBeTruthy();
      expect(t.category).toBeTruthy();
      expect(t.icon).toBeTruthy();
      expect(Array.isArray(t.widgets)).toBe(true);
      expect(Array.isArray(t.filters)).toBe(true);
    }
  });

  it("all widget types are valid chart types", () => {
    for (const t of DASHBOARD_TEMPLATES) {
      for (const w of t.widgets) {
        expect(VALID_CHART_TYPES.has(w.type)).toBe(true);
      }
    }
  });

  it("all widget object types are valid CRM types", () => {
    for (const t of DASHBOARD_TEMPLATES) {
      for (const w of t.widgets) {
        expect(VALID_OBJECT_TYPES.has(w.objectType)).toBe(true);
      }
    }
  });

  it("all widget dimensions are within bounds", () => {
    for (const t of DASHBOARD_TEMPLATES) {
      for (const w of t.widgets) {
        expect(w.width).toBeGreaterThanOrEqual(1);
        expect(w.width).toBeLessThanOrEqual(12);
        expect(w.height).toBeGreaterThanOrEqual(1);
        expect(w.height).toBeLessThanOrEqual(12);
        expect(w.col).toBeGreaterThanOrEqual(0);
        expect(w.col + w.width).toBeLessThanOrEqual(12);
      }
    }
  });

  it("blank template has no widgets but has filters", () => {
    const blank = DASHBOARD_TEMPLATES.find((t) => t.id === "blank");
    expect(blank).toBeDefined();
    expect(blank!.widgets).toHaveLength(0);
    expect(blank!.filters.length).toBeGreaterThanOrEqual(1);
  });

  it("non-blank templates have 4-8 widgets", () => {
    for (const t of DASHBOARD_TEMPLATES.filter((t) => t.id !== "blank")) {
      expect(t.widgets.length).toBeGreaterThanOrEqual(4);
      expect(t.widgets.length).toBeLessThanOrEqual(8);
    }
  });

  it("includes key templates", () => {
    const ids = DASHBOARD_TEMPLATES.map((t) => t.id);
    expect(ids).toContain("pipeline_health");
    expect(ids).toContain("sales_performance");
    expect(ids).toContain("revenue_overview");
    expect(ids).toContain("forecast_accuracy");
    expect(ids).toContain("qbr");
    expect(ids).toContain("executive_summary");
    expect(ids).toContain("blank");
  });
});

describe("instantiateTemplate", () => {
  it("generates unique widget IDs", () => {
    const template = DASHBOARD_TEMPLATES[0];
    const config = instantiateTemplate(template);
    const ids = config.widgets.map((w) => w.id);
    const uniqueIds = new Set(ids);
    expect(uniqueIds.size).toBe(ids.length);
  });

  it("generates unique filter IDs", () => {
    const template = DASHBOARD_TEMPLATES[0];
    const config = instantiateTemplate(template);
    const ids = config.filters.map((f) => f.id);
    const uniqueIds = new Set(ids);
    expect(uniqueIds.size).toBe(ids.length);
  });

  it("preserves widget properties", () => {
    const template = DASHBOARD_TEMPLATES[0];
    const config = instantiateTemplate(template);
    for (let i = 0; i < template.widgets.length; i++) {
      expect(config.widgets[i].title).toBe(template.widgets[i].title);
      expect(config.widgets[i].type).toBe(template.widgets[i].type);
      expect(config.widgets[i].objectType).toBe(template.widgets[i].objectType);
      expect(config.widgets[i].dataSource).toBe("builtin");
    }
  });

  it("blank template instantiates to empty widgets", () => {
    const blank = DASHBOARD_TEMPLATES.find((t) => t.id === "blank")!;
    const config = instantiateTemplate(blank);
    expect(config.widgets).toHaveLength(0);
    expect(config.filters.length).toBeGreaterThanOrEqual(1);
  });

  it("two instantiations produce different IDs", () => {
    const template = DASHBOARD_TEMPLATES[0];
    const config1 = instantiateTemplate(template);
    const config2 = instantiateTemplate(template);
    expect(config1.widgets[0].id).not.toBe(config2.widgets[0].id);
  });
});

describe("getTemplateById", () => {
  it("finds template by ID", () => {
    const t = getTemplateById("pipeline_health");
    expect(t).toBeDefined();
    expect(t!.name).toBe("Pipeline Health");
  });

  it("returns undefined for non-existent ID", () => {
    expect(getTemplateById("nonexistent")).toBeUndefined();
  });
});
