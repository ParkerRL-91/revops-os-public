import { describe, it, expect, vi, beforeEach } from "vitest";

const withTenantMock = vi.fn();
const findFirstMock = vi.fn();
const insertMock = vi.fn();
const valuesMock = vi.fn();
const onConflictDoUpdateMock = vi.fn();
const onConflictDoNothingMock = vi.fn();
const appConfigFindFirstMock = vi.fn();
const logAuditEventMock = vi.fn();

vi.mock("@/lib/auth/with-tenant", () => ({
  withTenant: withTenantMock,
}));

vi.mock("@/lib/audit", () => ({
  logAuditEvent: logAuditEventMock,
  AUDIT_ACTIONS: { ORG_METRICS_CONFIG_UPDATE: "org_metrics_config.update" },
}));

vi.mock("@/lib/db", () => ({
  db: {
    query: {
      orgMetricConfig: { findFirst: findFirstMock },
      appConfig: { findFirst: appConfigFindFirstMock },
    },
    insert: insertMock,
  },
  schema: {
    orgMetricConfig: { orgId: "org_id", _name: "org_metric_config" },
    appConfig: { key: "key", _name: "app_config" },
  },
}));

const { GET, POST } = await import("./route");

const ctx = {
  orgId: "org-1",
  userId: "user-1",
  hubId: "hub-1",
  role: "admin" as const,
  ownerHubspotId: null,
};

beforeEach(() => {
  withTenantMock.mockReset();
  findFirstMock.mockReset();
  appConfigFindFirstMock.mockReset();
  insertMock.mockReset();
  valuesMock.mockReset();
  onConflictDoUpdateMock.mockReset();
  onConflictDoNothingMock.mockReset();
  logAuditEventMock.mockReset();

  withTenantMock.mockResolvedValue(ctx);
  appConfigFindFirstMock.mockResolvedValue(undefined);
  logAuditEventMock.mockResolvedValue(undefined);

  insertMock.mockReturnValue({ values: valuesMock });
  valuesMock.mockReturnValue({
    onConflictDoUpdate: onConflictDoUpdateMock,
    onConflictDoNothing: onConflictDoNothingMock,
  });
  onConflictDoUpdateMock.mockResolvedValue(undefined);
  onConflictDoNothingMock.mockResolvedValue(undefined);
});

describe("GET /api/org/metrics", () => {
  it("returns an empty object when no config row exists and no legacy row exists", async () => {
    findFirstMock.mockResolvedValue(undefined);

    const res = await GET();
    const body = await res.json();

    expect(body).toEqual({});
  });

  it("returns the org's saved config", async () => {
    findFirstMock.mockResolvedValue({
      orgId: "org-1",
      value: JSON.stringify({ pipelineMetricCards: [{ id: "1", title: "Custom" }] }),
    });

    const res = await GET();
    const body = await res.json();

    expect(body.pipelineMetricCards).toEqual([{ id: "1", title: "Custom" }]);
  });
});

describe("POST /api/org/metrics", () => {
  // Regression fixture for cleanup: the old mergeMetricMappingsConfig
  // helper only whitelisted retentionMappings/velocityMappings/currencyConfig,
  // so saving pipelineMetricCards (the only field this route still needs to
  // persist) silently dropped it. The merge must now round-trip any key.
  it("persists pipelineMetricCards through a save", async () => {
    findFirstMock.mockResolvedValue(undefined);

    const cards = [{ id: "1", title: "Total Pipeline", field: "amount", aggregation: "sum", filters: [] }];
    const req = new Request("http://localhost/api/org/metrics", {
      method: "POST",
      body: JSON.stringify({ pipelineMetricCards: cards }),
    });

    await POST(req);

    expect(valuesMock).toHaveBeenCalledTimes(1);
    const savedValue = JSON.parse(valuesMock.mock.calls[0][0].value);
    expect(savedValue.pipelineMetricCards).toEqual(cards);
  });

  it("merges a new save onto existing config without dropping other keys", async () => {
    findFirstMock.mockResolvedValue({
      orgId: "org-1",
      value: JSON.stringify({ pipelineMetricCards: [{ id: "1", title: "Old" }] }),
    });

    const req = new Request("http://localhost/api/org/metrics", {
      method: "POST",
      body: JSON.stringify({ someOtherKey: "value" }),
    });

    await POST(req);

    const savedValue = JSON.parse(valuesMock.mock.calls[0][0].value);
    expect(savedValue.pipelineMetricCards).toEqual([{ id: "1", title: "Old" }]);
    expect(savedValue.someOtherKey).toBe("value");
  });
});
