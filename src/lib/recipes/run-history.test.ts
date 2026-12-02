import { describe, expect, it } from "vitest";
import { failureBannerSentence, latestUnresolvedFailure, resultsAvailability } from "./run-history";

const run = (id: string, status: string, error: string | null = null) => ({ id, status, error });

describe("latestUnresolvedFailure", () => {
  it("returns null when there are no runs", () => {
    expect(latestUnresolvedFailure([])).toBeNull();
  });
  it("returns the newest failure when nothing later succeeded", () => {
    const runs = [run("c", "error", "boom"), run("b", "success"), run("a", "error", "old")];
    expect(latestUnresolvedFailure(runs)?.id).toBe("c");
  });
  it("clears once a later run succeeds", () => {
    expect(latestUnresolvedFailure([run("b", "success"), run("a", "error", "old")])).toBeNull();
  });
  it("keeps the failure visible while a newer run is still running", () => {
    expect(latestUnresolvedFailure([run("b", "running"), run("a", "error", "boom")])?.id).toBe("a");
  });
});

describe("resultsAvailability", () => {
  const base = { hasDetailResult: false, datasetInState: false, loading: false, errored: false };
  it("has results when a result is displayed", () => {
    expect(resultsAvailability({ ...base, hasDetailResult: true })).toBe("has");
  });
  it("has results when the stored dataset is known, even while loading", () => {
    expect(resultsAvailability({ ...base, datasetInState: true, loading: true })).toBe("has");
  });
  it("is unknown while the dataset load is in flight", () => {
    expect(resultsAvailability({ ...base, loading: true })).toBe("unknown");
  });
  it("is unknown when the dataset load failed", () => {
    expect(resultsAvailability({ ...base, errored: true })).toBe("unknown");
  });
  it("is none only when the load finished and found nothing", () => {
    expect(resultsAvailability(base)).toBe("none");
  });
});

describe("failureBannerSentence", () => {
  it("says no successful run only when results are known to be absent", () => {
    expect(failureBannerSentence("none")).toContain("no successful run");
  });
  it("makes no claim about earlier results when results are unknown", () => {
    expect(failureBannerSentence("unknown")).not.toContain("no successful run");
    expect(failureBannerSentence("unknown")).not.toContain("last successful run");
  });
  it("points at the last successful run when results exist", () => {
    expect(failureBannerSentence("has")).toContain("last successful run");
  });
});
