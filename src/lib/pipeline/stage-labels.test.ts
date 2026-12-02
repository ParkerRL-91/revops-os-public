import { describe, it, expect } from "vitest";
import { createStageLabelResolver, humanizeId } from "./stage-labels";

const snapshot = {
  pipelines: [
    {
      id: "default",
      label: "Sales Pipeline",
      stages: [
        { id: "appointmentscheduled", label: "Discovery", displayOrder: 0, probability: 0.2, pipelineId: "default" },
        { id: "closedwon", label: "Closed Won", displayOrder: 5, probability: 1, pipelineId: "default" },
      ],
    },
    {
      id: "700001",
      label: "Renewals",
      stages: [
        { id: "1000001", label: "Renewal Proposal", displayOrder: 1, probability: 0.6, pipelineId: "700001" },
        { id: "appointmentscheduled", label: "Renewal Kickoff", displayOrder: 0, probability: 0.1, pipelineId: "700001" },
      ],
    },
  ],
};

describe("createStageLabelResolver", () => {
  it("names numeric custom stage and pipeline ids from the schema snapshot", () => {
    const r = createStageLabelResolver({ schemaSnapshot: snapshot });
    expect(r.stageLabel("1000001", "700001")).toBe("Renewal Proposal");
    expect(r.pipelineLabel("700001")).toBe("Renewals");
  });

  it("uses the pipeline-scoped label when a default stage id repeats across pipelines", () => {
    const r = createStageLabelResolver({ schemaSnapshot: snapshot });
    expect(r.stageLabel("appointmentscheduled", "default")).toBe("Discovery");
    expect(r.stageLabel("appointmentscheduled", "700001")).toBe("Renewal Kickoff");
  });

  it("falls back to the first portal-wide match when the pipeline is unknown or omitted", () => {
    const r = createStageLabelResolver({ schemaSnapshot: snapshot });
    expect(r.stageLabel("1000001")).toBe("Renewal Proposal");
    expect(r.stageLabel("1000001", "unknown-pipeline")).toBe("Renewal Proposal");
  });

  it("prefers the snapshot over org-config label maps, and uses the maps when the snapshot lacks the id", () => {
    const r = createStageLabelResolver({
      schemaSnapshot: snapshot,
      stageLabels: { closedwon: "Won (legacy)", custom_stage: "Legal Review" },
      pipelineLabels: { default: "Old name", other: "Partner Pipeline" },
    });
    expect(r.stageLabel("closedwon", "default")).toBe("Closed Won");
    expect(r.stageLabel("custom_stage", "default")).toBe("Legal Review");
    expect(r.pipelineLabel("default")).toBe("Sales Pipeline");
    expect(r.pipelineLabel("other")).toBe("Partner Pipeline");
  });

  it("humanizes the id when no source knows it, including with no snapshot at all", () => {
    const r = createStageLabelResolver({ schemaSnapshot: null });
    expect(r.stageLabel("contract_sent")).toBe("Contract Sent");
    expect(r.stageLabel("99887766")).toBe("99887766");
    expect(r.pipelineLabel("default")).toBe("Default");
  });

  it("reports HubSpot display order from the snapshot and null when unknown", () => {
    const r = createStageLabelResolver({ schemaSnapshot: snapshot });
    expect(r.stageOrder("closedwon", "default")).toBe(5);
    expect(r.stageOrder("appointmentscheduled", "700001")).toBe(0);
    expect(r.stageOrder("missing", "default")).toBeNull();
  });

  it("ignores malformed snapshot entries instead of throwing", () => {
    const r = createStageLabelResolver({
      schemaSnapshot: { pipelines: [{ id: "p1", label: "", stages: [{ id: "s1", label: "", displayOrder: 0, probability: 0, pipelineId: "p1" }] }] },
    });
    expect(r.pipelineLabel("p1")).toBe("P1");
    expect(r.stageLabel("s1", "p1")).toBe("S1");
  });
});

describe("humanizeId", () => {
  it("turns separators into spaces and capitalizes words", () => {
    expect(humanizeId("closed-lost_reason")).toBe("Closed Lost Reason");
  });
});
