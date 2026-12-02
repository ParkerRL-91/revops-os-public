import { describe, expect, it } from "vitest";
import { interleaveByOrg } from "./round-robin";

const at = (iso: string) => new Date(iso);

describe("interleaveByOrg", () => {
  it("takes one item per org in turn, so a large backlog in one org cannot starve another", () => {
    const items = [
      { id: "a1", orgId: "A", nextRunAt: at("2026-11-07T08:00:00Z") },
      { id: "a2", orgId: "A", nextRunAt: at("2026-11-07T08:05:00Z") },
      { id: "a3", orgId: "A", nextRunAt: at("2026-11-07T08:10:00Z") },
      { id: "b1", orgId: "B", nextRunAt: at("2026-11-07T09:00:00Z") },
      { id: "c1", orgId: "C", nextRunAt: at("2026-11-07T08:30:00Z") },
      { id: "c2", orgId: "C", nextRunAt: at("2026-11-07T08:40:00Z") },
    ];
    expect(interleaveByOrg(items).map((i) => i.id)).toEqual(["a1", "c1", "b1", "a2", "c2", "a3"]);
  });

  it("orders each org's items by nextRunAt regardless of input order", () => {
    const items = [
      { id: "a2", orgId: "A", nextRunAt: at("2026-11-07T08:05:00Z") },
      { id: "b1", orgId: "B", nextRunAt: at("2026-11-07T07:00:00Z") },
      { id: "a1", orgId: "A", nextRunAt: at("2026-11-07T08:00:00Z") },
    ];
    expect(interleaveByOrg(items).map((i) => i.id)).toEqual(["b1", "a1", "a2"]);
  });

  it("puts items without a nextRunAt last within their org and keeps every item exactly once", () => {
    const items = [
      { id: "a-null", orgId: "A", nextRunAt: null },
      { id: "a1", orgId: "A", nextRunAt: at("2026-11-07T08:00:00Z") },
      { id: "b1", orgId: "B", nextRunAt: at("2026-11-07T08:01:00Z") },
    ];
    const out = interleaveByOrg(items).map((i) => i.id);
    expect(out).toEqual(["a1", "b1", "a-null"]);
    expect(interleaveByOrg([])).toEqual([]);
  });

  it("breaks nextRunAt ties by id, so the order does not depend on the order rows came back in", () => {
    const tie = at("2026-11-07T08:00:00Z");
    const items = [
      { id: "a-3", orgId: "A", nextRunAt: tie },
      { id: "a-1", orgId: "A", nextRunAt: tie },
      { id: "b-2", orgId: "B", nextRunAt: tie },
      { id: "a-2", orgId: "A", nextRunAt: tie },
      { id: "b-1", orgId: "B", nextRunAt: tie },
    ];
    const expected = ["a-1", "b-1", "a-2", "b-2", "a-3"];
    const permutations = [items, [...items].reverse(), [items[2], items[4], items[0], items[3], items[1]], [items[1], items[3], items[4], items[0], items[2]]];
    for (const input of permutations) {
      expect(interleaveByOrg(input).map((i) => i.id)).toEqual(expected);
    }
  });
});
