import { describe, it, expect } from "vitest";
import { getHelpEntry, getHelpByCategory, HELP_ENTRIES } from "./help-registry";

describe("help registry", () => {
  it("returns entry by ID", () => {
    const entry = getHelpEntry("total_pipeline");
    expect(entry).toBeDefined();
    expect(entry!.title).toBe("Total Pipeline Value");
    expect(entry!.category).toBe("metric");
  });

  it("returns undefined for unknown ID", () => {
    expect(getHelpEntry("nonexistent")).toBeUndefined();
  });

  it("filters by metric category", () => {
    const metrics = getHelpByCategory("metric");
    expect(metrics.length).toBeGreaterThan(5);
    for (const m of metrics) {
      expect(m.category).toBe("metric");
    }
  });

  it("filters by feature category", () => {
    const features = getHelpByCategory("feature");
    expect(features.length).toBeGreaterThan(0);
    for (const f of features) {
      expect(f.category).toBe("feature");
    }
  });

  it("filters by concept category", () => {
    const concepts = getHelpByCategory("concept");
    expect(concepts.length).toBeGreaterThan(0);
    for (const c of concepts) {
      expect(c.category).toBe("concept");
    }
  });

  it("all entries have required fields", () => {
    for (const [key, entry] of Object.entries(HELP_ENTRIES)) {
      expect(entry.id).toBe(key);
      expect(entry.title).toBeTruthy();
      expect(entry.description).toBeTruthy();
      expect(["metric", "feature", "concept"]).toContain(entry.category);
    }
  });

  it("has at least 15 help entries", () => {
    expect(Object.keys(HELP_ENTRIES).length).toBeGreaterThanOrEqual(15);
  });
});
