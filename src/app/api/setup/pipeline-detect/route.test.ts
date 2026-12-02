import { describe, it, expect, vi, beforeEach } from "vitest";

const withTenantMock = vi.fn();
const clientUnsafeMock = vi.fn();
const logAuditEventMock = vi.fn();

vi.mock("@/lib/auth/with-tenant", () => ({
  withTenant: withTenantMock,
}));

vi.mock("@/lib/db", () => ({
  client: { unsafe: clientUnsafeMock },
}));

vi.mock("@/lib/audit", () => ({
  logAuditEvent: logAuditEventMock,
  AUDIT_ACTIONS: { PIPELINE_CONFIG_UPDATE: "pipeline_config.update" },
}));

const { GET } = await import("./route");

const adminCtx = {
  orgId: "org-1",
  userId: "user-1",
  hubId: "hub-1",
  role: "admin" as const,
  ownerHubspotId: null,
};

beforeEach(() => {
  withTenantMock.mockReset();
  withTenantMock.mockResolvedValue(adminCtx);
  clientUnsafeMock.mockReset();
  logAuditEventMock.mockReset();
});

describe("GET /api/setup/pipeline-detect — suggestedOutcome", () => {
  it("suggests won/lost from schemaSnapshot stage probability when available", async () => {
    clientUnsafeMock.mockImplementation((sql: string) => {
      if (sql.includes("FROM crm_objects")) {
        return Promise.resolve([
          { pipeline_id: "default", stage_id: "won_stage_id", deal_count: 5 },
          { pipeline_id: "default", stage_id: "lost_stage_id", deal_count: 2 },
          { pipeline_id: "default", stage_id: "open_stage_id", deal_count: 3 },
        ]);
      }
      if (sql.includes("FROM organizations")) {
        return Promise.resolve([
          {
            org_config: {},
            schema_snapshot: {
              pipelines: [
                {
                  id: "default",
                  label: "Default",
                  stages: [
                    { id: "won_stage_id", label: "Closed Won", displayOrder: 0, probability: 1, pipelineId: "default" },
                    { id: "lost_stage_id", label: "Closed Lost", displayOrder: 1, probability: 0, pipelineId: "default" },
                    { id: "open_stage_id", label: "Discovery", displayOrder: 2, probability: 0.2, pipelineId: "default" },
                  ],
                },
              ],
            },
          },
        ]);
      }
      throw new Error(`Unexpected query: ${sql}`);
    });

    const res = await GET();
    const body = await res.json();
    const stages = body.pipelines[0].stages as Array<{ id: string; suggestedOutcome: string }>;
    const byId = new Map(stages.map((s) => [s.id, s.suggestedOutcome]));

    expect(byId.get("won_stage_id")).toBe("won");
    expect(byId.get("lost_stage_id")).toBe("lost");
    expect(byId.get("open_stage_id")).toBe("open");
  });

  it("falls back to substring pattern matching when schemaSnapshot has no matching stage", async () => {
    clientUnsafeMock.mockImplementation((sql: string) => {
      if (sql.includes("FROM crm_objects")) {
        return Promise.resolve([
          { pipeline_id: "default", stage_id: "closedwon", deal_count: 5 },
          { pipeline_id: "default", stage_id: "closedlost", deal_count: 2 },
          { pipeline_id: "default", stage_id: "discovery", deal_count: 3 },
        ]);
      }
      if (sql.includes("FROM organizations")) {
        return Promise.resolve([{ org_config: {}, schema_snapshot: null }]);
      }
      throw new Error(`Unexpected query: ${sql}`);
    });

    const res = await GET();
    const body = await res.json();
    const stages = body.pipelines[0].stages as Array<{ id: string; suggestedOutcome: string }>;
    const byId = new Map(stages.map((s) => [s.id, s.suggestedOutcome]));

    expect(byId.get("closedwon")).toBe("won");
    expect(byId.get("closedlost")).toBe("lost");
    expect(byId.get("discovery")).toBe("open");
  });

  it("existing response fields (id, label, dealCount, displayOrder) are unchanged by adding suggestedOutcome", async () => {
    clientUnsafeMock.mockImplementation((sql: string) => {
      if (sql.includes("FROM crm_objects")) {
        return Promise.resolve([{ pipeline_id: "default", stage_id: "closedwon", deal_count: 5 }]);
      }
      if (sql.includes("FROM organizations")) {
        return Promise.resolve([{ org_config: {}, schema_snapshot: null }]);
      }
      throw new Error(`Unexpected query: ${sql}`);
    });

    const res = await GET();
    const body = await res.json();
    expect(body.pipelines[0]).toMatchObject({
      id: "default",
      dealCount: 5,
    });
    expect(body.pipelines[0].stages[0]).toMatchObject({
      id: "closedwon",
      displayOrder: 0,
    });
  });
});

describe("GET /api/setup/pipeline-detect — object_type filter", () => {
  it("queries deals with object_type = 'deals' (plural) so synced deals are detected", async () => {
    let crmSql = "";
    clientUnsafeMock.mockImplementation((sql: string) => {
      if (sql.includes("FROM crm_objects")) {
        crmSql = sql;
        // Synced deals across two pipelines (as stored: object_type = 'deals').
        return Promise.resolve([
          { pipeline_id: "pipeline-a", stage_id: "appointmentscheduled", deal_count: 300 },
          { pipeline_id: "pipeline-b", stage_id: "qualifiedtobuy", deal_count: 50 },
        ]);
      }
      if (sql.includes("FROM organizations")) {
        return Promise.resolve([{ org_config: {}, schema_snapshot: null }]);
      }
      throw new Error(`Unexpected query: ${sql}`);
    });

    const res = await GET();
    const body = await res.json();

    // The exact bug this guards: the crm_objects filter must be the plural
    // 'deals' that crm_objects actually stores, never the singular 'deal'
    // (which silently matched zero rows for every org with real data).
    expect(crmSql).toContain("object_type = 'deals'");
    expect(crmSql).not.toMatch(/object_type = 'deal'/);

    // Pipelines are actually detected from the deal rows.
    expect(body.pipelines).toHaveLength(2);
    const byId = new Map(
      (body.pipelines as Array<{ id: string; dealCount: number }>).map((p) => [p.id, p.dealCount])
    );
    expect(byId.get("pipeline-a")).toBe(300);
    expect(byId.get("pipeline-b")).toBe(50);
  });
});

describe("GET /api/setup/pipeline-detect — stage and pipeline names", () => {
  it("names numeric stage and pipeline ids from the schema snapshot, in HubSpot's stage order", async () => {
    clientUnsafeMock.mockImplementation((sql: string) => {
      if (sql.includes("FROM crm_objects")) {
        // Ordered by deal count, as the query returns them; one stage is missing from the snapshot.
        return Promise.resolve([
          { pipeline_id: "700001", stage_id: "1000002", deal_count: 40 },
          { pipeline_id: "700001", stage_id: "1000001", deal_count: 25 },
          { pipeline_id: "700001", stage_id: "legacy_stage", deal_count: 3 },
        ]);
      }
      if (sql.includes("FROM organizations")) {
        return Promise.resolve([
          {
            org_config: {},
            schema_snapshot: {
              pipelines: [
                {
                  id: "700001",
                  label: "Renewals",
                  stages: [
                    { id: "1000001", label: "Renewal Proposal", displayOrder: 0, probability: 0.5, pipelineId: "700001" },
                    { id: "1000002", label: "Renewal Signed", displayOrder: 1, probability: 1, pipelineId: "700001" },
                  ],
                },
              ],
            },
          },
        ]);
      }
      throw new Error(`Unexpected query: ${sql}`);
    });

    const body = await (await GET()).json();
    const [pipeline] = body.pipelines as Array<{ label: string; stages: Array<{ id: string; label: string; displayOrder: number }> }>;

    expect(pipeline.label).toBe("Renewals");
    expect(pipeline.stages.map((s) => [s.id, s.label, s.displayOrder])).toEqual([
      ["1000001", "Renewal Proposal", 0],
      ["1000002", "Renewal Signed", 1],
      ["legacy_stage", "Legacy Stage", 2],
    ]);
  });
});
