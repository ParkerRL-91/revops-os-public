import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/db", () => ({
  db: {
    query: {
      metricDefinitions: {
        findMany: vi.fn(),
        findFirst: vi.fn(),
      },
    },
  },
  schema: {
    metricDefinitions: { orgId: "metric_definitions.org_id", key: "metric_definitions.key" },
  },
  client: {
    unsafe: vi.fn(),
    begin: vi.fn(),
  },
}));

import { db, client } from "@/lib/db";
import { BUILTIN_METRICS, getEffectiveMetrics, getEffectiveMetric, computeMetric } from "./registry";

const mockFindMany = db.query.metricDefinitions.findMany as ReturnType<typeof vi.fn>;
const mockFindFirst = db.query.metricDefinitions.findFirst as ReturnType<typeof vi.fn>;
const mockUnsafe = client.unsafe as unknown as ReturnType<typeof vi.fn>;
const forwardUnsafe = client.unsafe as unknown as (q: string, p?: unknown[]) => Promise<unknown>;
const mockBegin = client.begin as unknown as ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  // Metric queries run through executeRecipeQuery: a transaction
  // that sets the statement timeout, then runs the query. Forward the query
  // to mockUnsafe so the assertions below still see exactly one call per query.
  mockBegin.mockImplementation(async (cb: (tx: { unsafe: (q: string, p?: unknown[]) => unknown }) => unknown) =>
    cb({ unsafe: (q: string, p?: unknown[]) => (q.startsWith("SET ") ? Promise.resolve([]) : forwardUnsafe(q, p)) })
  );
});

describe("BUILTIN_METRICS — backward-compat guard", () => {
  it("ships exactly revenue, win_rate, weighted_pipeline", () => {
    expect(Object.keys(BUILTIN_METRICS).sort()).toEqual(["revenue", "weighted_pipeline", "win_rate"]);
  });

  it("revenue mirrors DEFAULT_CARDS' sum:amount over closed-won deals", () => {
    expect(BUILTIN_METRICS.revenue.definition.aggregation).toEqual({ field: "amount", function: "SUM" });
    expect(BUILTIN_METRICS.revenue.definition.objectType).toBe("deals");
  });

  it("weighted_pipeline scopes to open (not closed) deals, matching use-pipeline-metrics.ts DEFAULT_CARDS", () => {
    expect(BUILTIN_METRICS.weighted_pipeline.definition.filters?.rules).toEqual([
      { field: "deals.hs_is_closed", op: "eq", value: "false" },
    ]);
  });
});

describe("getEffectiveMetrics — backward-compat guard", () => {
  it("resolves to exactly BUILTIN_METRICS for a zero-row org", async () => {
    mockFindMany.mockResolvedValue([]);
    const effective = await getEffectiveMetrics("org-1");
    expect(Object.keys(effective).sort()).toEqual(Object.keys(BUILTIN_METRICS).sort());
    for (const key of Object.keys(BUILTIN_METRICS)) {
      expect(effective[key]).toEqual(BUILTIN_METRICS[key]);
    }
  });
});

describe("getEffectiveMetrics — round-trip / override guard", () => {
  it("an org row sharing a built-in key overrides it", async () => {
    mockFindMany.mockResolvedValue([
      {
        key: "revenue",
        name: "Custom Revenue",
        description: "ARR only",
        format: "currency",
        objectType: "deals",
        definition: { objectType: "deals", aggregation: { field: "hs_arr", function: "SUM" } },
        status: "active",
      },
    ]);
    const effective = await getEffectiveMetrics("org-1");
    expect(effective.revenue.name).toBe("Custom Revenue");
    expect(effective.revenue.builtin).toBe(false);
    expect(effective.revenue.definition.aggregation.field).toBe("hs_arr");
    // Other built-ins are untouched by the override.
    expect(effective.win_rate).toEqual(BUILTIN_METRICS.win_rate);
  });

  it("an org row with a new key is additive", async () => {
    mockFindMany.mockResolvedValue([
      {
        key: "my_custom_metric",
        name: "Custom",
        description: null,
        format: "number",
        objectType: "contacts",
        definition: { objectType: "contacts", aggregation: { field: "amount", function: "COUNT" } },
        status: "active",
      },
    ]);
    const effective = await getEffectiveMetrics("org-1");
    expect(Object.keys(effective).sort()).toEqual(["my_custom_metric", "revenue", "weighted_pipeline", "win_rate"].sort());
  });

  it("getEffectiveMetric falls back to a built-in when no org row exists", async () => {
    mockFindFirst.mockResolvedValue(undefined);
    const metric = await getEffectiveMetric("org-1", "revenue");
    expect(metric).toEqual(BUILTIN_METRICS.revenue);
  });

  it("getEffectiveMetric returns null for an unknown key with no org row", async () => {
    mockFindFirst.mockResolvedValue(undefined);
    const metric = await getEffectiveMetric("org-1", "nonexistent");
    expect(metric).toBeNull();
  });
});

describe("getEffectiveMetrics — validation / degrade-safety guard", () => {
  it("a status other than 'archived' resolves to 'active', never throws", async () => {
    mockFindMany.mockResolvedValue([
      {
        key: "weird_status",
        name: "Weird",
        description: null,
        format: "number",
        objectType: "deals",
        definition: { objectType: "deals", aggregation: { field: "amount", function: "COUNT" } },
        status: "some-garbage-value",
      },
    ]);
    const effective = await getEffectiveMetrics("org-1");
    expect(effective.weird_status.status).toBe("active");
  });

  it("a null description resolves to an empty string, never throws", async () => {
    mockFindMany.mockResolvedValue([
      {
        key: "no_desc",
        name: "No Desc",
        description: null,
        format: "number",
        objectType: "deals",
        definition: { objectType: "deals", aggregation: { field: "amount", function: "COUNT" } },
        status: "active",
      },
    ]);
    const effective = await getEffectiveMetrics("org-1");
    expect(effective.no_desc.description).toBe("");
  });
});

describe("computeMetric — execution via buildRecipeQuery", () => {
  it("resolves a plain aggregation metric to a numeric scalar", async () => {
    mockUnsafe.mockResolvedValue([{ value: "42000" }]);
    const value = await computeMetric("org-1", BUILTIN_METRICS.revenue);
    expect(value).toBe(42000);
    expect(mockUnsafe).toHaveBeenCalledTimes(1);
    const [sql, params] = mockUnsafe.mock.calls[0];
    expect(sql).toContain("FROM crm_objects AS base");
    expect(params[0]).toBe("org-1");
    expect(params[1]).toBe("deals");
  });

  it("resolves a ratio metric (win_rate) as numerator / denominator", async () => {
    mockUnsafe.mockResolvedValueOnce([{ value: "3" }]).mockResolvedValueOnce([{ value: "10" }]);
    const value = await computeMetric("org-1", BUILTIN_METRICS.win_rate);
    expect(value).toBeCloseTo(0.3);
  });

  it("a zero-denominator ratio metric resolves to 0, never NaN/throw", async () => {
    mockUnsafe.mockResolvedValueOnce([{ value: "0" }]).mockResolvedValueOnce([{ value: "0" }]);
    const value = await computeMetric("org-1", BUILTIN_METRICS.win_rate);
    expect(value).toBe(0);
  });

  it("weighted_pipeline splices the dedicated probability-weighted SQL after the FROM marker", async () => {
    mockUnsafe.mockResolvedValue([{ value: "12345" }]);
    const value = await computeMetric("org-1", BUILTIN_METRICS.weighted_pipeline);
    expect(value).toBe(12345);
    const [sql] = mockUnsafe.mock.calls[0];
    expect(sql).toContain("hs_deal_stage_probability");
    expect(sql).toContain("FROM crm_objects AS base");
  });

  it("an empty/malformed unsafe() result resolves to 0, never throws", async () => {
    mockUnsafe.mockResolvedValue([]);
    const value = await computeMetric("org-1", BUILTIN_METRICS.revenue);
    expect(value).toBe(0);
  });
});
