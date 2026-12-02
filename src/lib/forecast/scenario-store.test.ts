import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { useScenarioStore } from "@/lib/forecast/scenario-store";

function mockFetchResponse(data: unknown) {
  return vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    json: () => Promise.resolve(data),
  });
}

describe("scenario-store fetchScenarios default selection", () => {
  let originalFetch: typeof global.fetch;

  beforeEach(() => {
    originalFetch = global.fetch;
    useScenarioStore.setState({ scenarios: [], activeScenarioId: null, loading: true });
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("never selects an archived scenario, even if it is flagged isBaseline", async () => {
    global.fetch = mockFetchResponse({
      scenarios: [
        { id: "s1", name: "Old Plan", description: null, status: "archived", isBaseline: true, lastComputedAt: null },
        { id: "s2", name: "New Plan", description: null, status: "active", isBaseline: false, lastComputedAt: null },
      ],
    });

    await useScenarioStore.getState().fetchScenarios();

    expect(useScenarioStore.getState().activeScenarioId).toBe("s2");
  });

  it("prefers a non-archived isBaseline scenario when one exists", async () => {
    global.fetch = mockFetchResponse({
      scenarios: [
        { id: "s1", name: "Old Plan", description: null, status: "archived", isBaseline: false, lastComputedAt: null },
        { id: "s2", name: "New Plan", description: null, status: "active", isBaseline: true, lastComputedAt: null },
        { id: "s3", name: "Other", description: null, status: "active", isBaseline: false, lastComputedAt: null },
      ],
    });

    await useScenarioStore.getState().fetchScenarios();

    expect(useScenarioStore.getState().activeScenarioId).toBe("s2");
  });

  it("falls back to the empty state when every scenario is archived", async () => {
    global.fetch = mockFetchResponse({
      scenarios: [
        { id: "s1", name: "Old Plan", description: null, status: "archived", isBaseline: true, lastComputedAt: null },
      ],
    });

    await useScenarioStore.getState().fetchScenarios();

    expect(useScenarioStore.getState().activeScenarioId).toBeNull();
  });

  it("keeps the current selection if it is still present and not archived", async () => {
    useScenarioStore.setState({ activeScenarioId: "s2" });
    global.fetch = mockFetchResponse({
      scenarios: [
        { id: "s1", name: "Old Plan", description: null, status: "active", isBaseline: true, lastComputedAt: null },
        { id: "s2", name: "New Plan", description: null, status: "active", isBaseline: false, lastComputedAt: null },
      ],
    });

    await useScenarioStore.getState().fetchScenarios();

    expect(useScenarioStore.getState().activeScenarioId).toBe("s2");
  });

  it("re-selects away from the current selection if it has since been archived", async () => {
    useScenarioStore.setState({ activeScenarioId: "s1" });
    global.fetch = mockFetchResponse({
      scenarios: [
        { id: "s1", name: "Old Plan", description: null, status: "archived", isBaseline: true, lastComputedAt: null },
        { id: "s2", name: "New Plan", description: null, status: "active", isBaseline: false, lastComputedAt: null },
      ],
    });

    await useScenarioStore.getState().fetchScenarios();

    expect(useScenarioStore.getState().activeScenarioId).toBe("s2");
  });
});
