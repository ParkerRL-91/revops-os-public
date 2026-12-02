import { describe, it, expect, beforeEach } from "vitest";
import { useFilterStore } from "./filters";

describe("Global Filter Store", () => {
  beforeEach(() => {
    useFilterStore.getState().clearFilters();
  });

  it("initializes with default filters", () => {
    const { filters } = useFilterStore.getState();
    expect(filters.dateRange).toBe("this_quarter");
    expect(filters.pipelineIds).toEqual([]);
    expect(filters.ownerIds).toEqual([]);
  });

  it("sets date range", () => {
    useFilterStore.getState().setDateRange("last_30_days");
    expect(useFilterStore.getState().filters.dateRange).toBe("last_30_days");
  });

  it("sets custom dates", () => {
    useFilterStore.getState().setCustomDates("2026-01-01", "2026-03-31");
    const { filters } = useFilterStore.getState();
    expect(filters.dateRange).toBe("custom");
    expect(filters.customStartDate).toBe("2026-01-01");
    expect(filters.customEndDate).toBe("2026-03-31");
  });

  it("sets pipeline filter", () => {
    useFilterStore.getState().setPipelines(["p1", "p2"]);
    expect(useFilterStore.getState().filters.pipelineIds).toEqual(["p1", "p2"]);
  });

  it("sets owner filter", () => {
    useFilterStore.getState().setOwners(["o1"]);
    expect(useFilterStore.getState().filters.ownerIds).toEqual(["o1"]);
  });

  it("clears all filters", () => {
    useFilterStore.getState().setDateRange("last_year");
    useFilterStore.getState().setPipelines(["p1"]);
    useFilterStore.getState().setOwners(["o1"]);
    useFilterStore.getState().clearFilters();

    const { filters } = useFilterStore.getState();
    expect(filters.dateRange).toBe("this_quarter");
    expect(filters.pipelineIds).toEqual([]);
    expect(filters.ownerIds).toEqual([]);
  });
});
