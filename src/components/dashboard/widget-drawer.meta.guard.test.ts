import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The column picker reads /meta; only the live preview may pull the
// full dataset payload.
const source = readFileSync(path.resolve(__dirname, "widget-drawer.tsx"), "utf8");

describe("widget drawer dataset fetches", () => {
  it("loads column names from the meta endpoint", () => {
    expect(source).toContain("`/api/recipes/datasets/${datasetId}/meta`");
  });

  it("fetches the full dataset payload only once, for the live preview", () => {
    const full = source.match(/`\/api\/recipes\/datasets\/\$\{[^}]+\}`/g) ?? [];
    expect(full).toEqual(["`/api/recipes/datasets/${debouncedConfig.datasetId}`"]);
  });
});
