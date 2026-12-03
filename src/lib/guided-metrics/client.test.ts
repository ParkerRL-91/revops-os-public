/**
 * Inline answer persistence plans and dashboard widgets.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { addWidgetToDashboard, dashboardWidgetFor, persistAnswer, persistPlan, upsertFieldMapping } from "./client";

describe("persisting inline answers", () => {
  it("keeps every other explicit mapping when it sets one (the PUT replaces the list)", () => {
    const existing = [
      { modelField: "deal_amount", crmObjectType: "deals", crmPropertyName: "amount_net", transformExpression: "value / 100" },
      { modelField: "deal_owner", crmObjectType: "deals", crmPropertyName: "old_owner", transformExpression: null },
    ];
    expect(upsertFieldMapping(existing, "deal_owner", "deals", "account_executive")).toEqual([
      { modelField: "deal_amount", crmObjectType: "deals", crmPropertyName: "amount_net", transformExpression: "value / 100" },
      { modelField: "deal_owner", crmObjectType: "deals", crmPropertyName: "account_executive" },
    ]);
  });

  it("follows each route's role gate: field mappings for managers, settings sections for admins", () => {
    expect(persistPlan("ownerProperty", "manager")).toMatchObject({ save: true, target: { kind: "field_mapping", modelField: "deal_owner" } });
    expect(persistPlan("ownerProperty", "viewer")).toMatchObject({ save: false });
    expect(persistPlan("pipeline", "manager")).toMatchObject({ save: false, reason: expect.stringMatching(/this report only/) });
    expect(persistPlan("pipeline", "admin")).toMatchObject({ save: true, target: { kind: "default_pipeline" } });
    expect(persistPlan("renewalValues", "admin")).toMatchObject({ save: true, target: { kind: "renewal_deal_type_value" } });
    expect(persistPlan("staleDays", "admin")).toMatchObject({ save: false, reason: "This answer is saved with the report." });
  });

  afterEach(() => vi.unstubAllGlobals());

  it("writes through the existing routes", async () => {
    const calls: { url: string; method: string; body?: unknown }[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return new Response(JSON.stringify(url.includes("field-mappings") && !init?.method ? { mappings: [] } : { ok: true }), { status: 200 });
    });
    await persistAnswer("segmentProperty", "region", "manager");
    await persistAnswer("renewalValues", "existingbusiness,renewal", "admin");
    await persistAnswer("pipeline", "default", "admin");
    expect(calls).toEqual([
      { url: "/api/forecast/field-mappings", method: "GET", body: undefined },
      { url: "/api/forecast/field-mappings", method: "PUT", body: { mappings: [{ modelField: "market_segment", crmObjectType: "deals", crmPropertyName: "region" }] } },
      { url: "/api/settings/section/bookingsConfig", method: "PUT", body: { renewalDealTypeValue: "existingbusiness" } },
      { url: "/api/settings/section/orgSettings", method: "PUT", body: { defaultPipeline: "default" } },
    ]);
  });

  it("surfaces a failed save instead of pretending it worked", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: "Admin access required" }), { status: 403 }));
    await expect(persistAnswer("pipeline", "default", "admin")).rejects.toThrow("Admin access required");
  });
});

describe("dashboard widgets", () => {
  it("maps the visualization to the widget and places it below existing widgets", () => {
    const w = dashboardWidgetFor({ type: "bar_chart", xField: "hubspot_owner_id", yField: "win_rate", formatting: { suffix: "%" } }, "ds-1", "Win rate by rep", [
      { id: "a", type: "metric_card", title: "x", row: 0, height: 2 },
      { id: "b", type: "bar_chart", title: "y", row: 2, height: 4 },
    ], "w-1");
    expect(w).toEqual({
      id: "w-1",
      type: "bar_chart",
      title: "Win rate by rep",
      dataSource: "dataset",
      datasetId: "ds-1",
      xField: "hubspot_owner_id",
      yField: "win_rate",
      dataAggregation: "sum",
      formatting: { suffix: "%" },
      col: 0,
      row: 6,
      width: 6,
      height: 4,
    });
    expect(dashboardWidgetFor({ type: "metric_card", yField: "won_value" }, "ds", "Bookings", [], "w").height).toBe(2);
  });

  afterEach(() => vi.unstubAllGlobals());

  it("creates a dashboard when none is picked, then appends the widget", async () => {
    const calls: { url: string; method: string; body?: Record<string, unknown> }[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url === "/api/dashboards") return new Response(JSON.stringify({ dashboard: { id: "new-d", config: { widgets: [] } } }), { status: 201 });
      return new Response(JSON.stringify({ dashboard: { id: "new-d" } }), { status: 200 });
    });
    const out = await addWidgetToDashboard({ dashboardId: null, newDashboardName: "Board", spec: { type: "line_chart", xField: "period", yField: "won_value", dateGranularity: "month" }, datasetId: "ds", title: "Bookings by month" });
    expect(out.dashboardId).toBe("new-d");
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(["POST /api/dashboards", "PUT /api/dashboards/new-d"]);
    const widgets = (calls[1].body?.config as { widgets: Record<string, unknown>[] }).widgets;
    expect(widgets[0]).toMatchObject({ type: "line_chart", datasetId: "ds", dateGranularity: "month" });
  });
});
