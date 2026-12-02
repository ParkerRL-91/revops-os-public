import { describe, expect, it } from "vitest";
import { datasetEtag, etagMatches, type DatasetEtagFields } from "./dataset-etag";

const BASE: DatasetEtagFields = {
  id: "11111111-1111-1111-1111-111111111111",
  updatedAt: new Date("2026-11-06T10:00:00.000Z"),
  executedAt: new Date("2026-11-06T09:59:58.000Z"),
  rowCount: 42,
  truncated: false,
  recipeName: "Open pipeline",
  lastRunStatus: "success",
  lastRunError: null,
};

describe("datasetEtag", () => {
  it("is a weak, quoted validator that is stable for the same fields", () => {
    const tag = datasetEtag(BASE);
    expect(tag).toMatch(/^W\/"[0-9a-f]{40}"$/);
    expect(datasetEtag({ ...BASE })).toBe(tag);
  });

  // Every field the full payload serves outside `data` must change the tag, or a
  // 304 would replay a stale banner (e.g. "the most recent run failed").
  it.each<[string, Partial<DatasetEtagFields>]>([
    ["id", { id: "22222222-2222-2222-2222-222222222222" }],
    ["updatedAt", { updatedAt: new Date("2026-11-06T10:00:01.000Z") }],
    ["executedAt", { executedAt: new Date("2026-11-06T10:00:00.000Z") }],
    ["rowCount", { rowCount: 43 }],
    ["truncated", { truncated: true }],
    ["recipeName", { recipeName: "Open pipeline (renamed)" }],
    ["lastRunStatus", { lastRunStatus: "error" }],
    ["lastRunError", { lastRunError: "statement timeout" }],
  ])("changes when %s changes", (_field, change) => {
    expect(datasetEtag({ ...BASE, ...change })).not.toBe(datasetEtag(BASE));
  });
});

describe("etagMatches", () => {
  const tag = datasetEtag(BASE);
  const opaque = tag.slice(2);

  it("matches the exact weak tag", () => expect(etagMatches(tag, tag)).toBe(true));
  it("matches the strong form of the same opaque tag (weak comparison)", () =>
    expect(etagMatches(opaque, tag)).toBe(true));
  it("matches inside a comma-separated list", () =>
    expect(etagMatches(`W/"abc", ${tag} , "def"`, tag)).toBe(true));
  it("matches the wildcard", () => expect(etagMatches("*", tag)).toBe(true));
  it("does not match a different tag", () => expect(etagMatches(`W/"abc"`, tag)).toBe(false));
  it("does not match a missing or empty header", () => {
    expect(etagMatches(null, tag)).toBe(false);
    expect(etagMatches("", tag)).toBe(false);
  });
});
