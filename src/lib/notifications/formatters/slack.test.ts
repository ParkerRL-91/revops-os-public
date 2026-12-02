import { describe, it, expect } from "vitest";
import { formatSlackBlocks, formatSlackDigest, formatEventType } from "./slack";

describe("formatSlackBlocks", () => {
  it("generates header block with emoji and title", () => {
    const result = formatSlackBlocks({
      eventType: "deal_lost",
      severity: "error",
      title: "Deal Lost: Acme Corp",
      message: "Acme Corp was lost ($50,000)",
      entityType: "deals",
      entityId: "123",
      details: { dealName: "Acme Corp", fromStage: "Negotiation", toStage: "Closed Lost", amount: 50000 },
    });

    expect(result.blocks[0].type).toBe("header");
    expect(result.blocks[0].text?.text).toContain("Deal Lost: Acme Corp");
    expect(result.blocks[0].text?.text).toContain(":x:");
  });

  it("includes message in section block", () => {
    const result = formatSlackBlocks({
      eventType: "deal_new",
      severity: "info",
      title: "New Deal: Widget Co",
      message: "Widget Co entered the pipeline ($10,000)",
      entityType: "deals",
      entityId: "456",
      details: { dealName: "Widget Co", amount: 10000 },
    });

    expect(result.blocks[1].type).toBe("section");
    expect(result.blocks[1].text?.text).toContain("Widget Co entered the pipeline");
  });

  it("includes context footer with severity and type", () => {
    const result = formatSlackBlocks({
      eventType: "goal_target_miss",
      severity: "error",
      title: "Goal Missed",
      message: "Q1 Revenue: 20% below target",
      entityType: "goals",
      entityId: "g1",
      details: { goalName: "Q1 Revenue", targetValue: 100000, actualValue: 80000, missPercent: 20 },
    });

    const contextBlock = result.blocks.find((b) => b.type === "context");
    expect(contextBlock).toBeDefined();
    expect(contextBlock!.elements![0].text).toContain("ERROR");
    expect(contextBlock!.elements![0].text).toContain("Goal Target Miss");
  });

  it("adds attachment color for severity", () => {
    const result = formatSlackBlocks({
      eventType: "deal_stale",
      severity: "warning",
      title: "Stale Deal",
      message: "No activity",
      entityType: "deals",
      entityId: "789",
      details: { daysSinceUpdate: 21 },
    });

    expect(result.attachments).toBeDefined();
    expect(result.attachments![0].color).toBe("#f59e0b"); // warning amber
  });

  it("adds event-specific fields for deal_amount_change", () => {
    const result = formatSlackBlocks({
      eventType: "deal_amount_change",
      severity: "info",
      title: "Amount increased: Acme",
      message: "Acme amount increased",
      entityType: "deals",
      entityId: "100",
      details: { oldAmount: 50000, newAmount: 75000, changePercent: 50 },
    });

    const fieldBlock = result.blocks.find((b) => b.fields);
    expect(fieldBlock).toBeDefined();
    expect(fieldBlock!.fields!.some((f) => f.text.includes("$50,000"))).toBe(true);
    expect(fieldBlock!.fields!.some((f) => f.text.includes("$75,000"))).toBe(true);
  });

  it("adds close date fields for deal_close_date_slip", () => {
    const result = formatSlackBlocks({
      eventType: "deal_close_date_slip",
      severity: "warning",
      title: "Close Date Slipped: Acme",
      message: "Close date moved",
      entityType: "deals",
      entityId: "200",
      details: { oldCloseDate: "2026-03-15", newCloseDate: "2026-04-15" },
    });

    const fieldBlock = result.blocks.find((b) => b.fields);
    expect(fieldBlock).toBeDefined();
    expect(fieldBlock!.fields!.some((f) => f.text.includes("Old Date"))).toBe(true);
    expect(fieldBlock!.fields!.some((f) => f.text.includes("New Date"))).toBe(true);
  });
});

describe("formatSlackDigest", () => {
  it("generates header with event count", () => {
    const events = [
      { eventType: "deal_lost", severity: "error", title: "Deal Lost", message: "", entityType: "deals", entityId: "1", details: {} },
      { eventType: "deal_new", severity: "info", title: "New Deal", message: "", entityType: "deals", entityId: "2", details: {} },
    ];
    const result = formatSlackDigest(events);

    expect(result.blocks[0].text?.text).toContain("2 events");
  });

  it("groups events by severity", () => {
    const events = [
      { eventType: "deal_lost", severity: "error", title: "Lost 1", message: "", entityType: "deals", entityId: "1", details: {} },
      { eventType: "deal_stale", severity: "warning", title: "Stale 1", message: "", entityType: "deals", entityId: "2", details: {} },
      { eventType: "deal_new", severity: "info", title: "New 1", message: "", entityType: "deals", entityId: "3", details: {} },
    ];
    const result = formatSlackDigest(events);

    const sections = result.blocks.filter((b) => b.type === "section");
    expect(sections.length).toBe(3); // critical, warnings, info
  });

  it("truncates info events at 10", () => {
    const events = Array.from({ length: 15 }, (_, i) => ({
      eventType: "deal_new",
      severity: "info",
      title: `New Deal ${i}`,
      message: "",
      entityType: "deals",
      entityId: String(i),
      details: {},
    }));
    const result = formatSlackDigest(events);

    const infoSection = result.blocks.find((b) => b.text?.text?.includes("Info (15)"));
    expect(infoSection).toBeDefined();
    expect(infoSection!.text!.text).toContain("and 5 more");
  });
});

describe("formatEventType", () => {
  it("converts snake_case to Title Case", () => {
    expect(formatEventType("deal_stage_change")).toBe("Deal Stage Change");
  });

  it("handles single word", () => {
    expect(formatEventType("forecast")).toBe("Forecast");
  });
});
