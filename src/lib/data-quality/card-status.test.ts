import { describe, expect, it } from "vitest";
import { checkCardStatus, SEVERITY_PRIORITY } from "./card-status";

describe("checkCardStatus", () => {
  it("treats 0 failing records as passing, whatever the check's severity", () => {
    expect(checkCardStatus({ totalRecords: 401, score: 100, failed: 0 })).toBe("passing");
  });

  it("marks a check with failing records as failing", () => {
    expect(checkCardStatus({ totalRecords: 401, score: 86, failed: 55 })).toBe("failing");
  });

  it("keeps the check-failed state for a check that returned no records and no score", () => {
    expect(checkCardStatus({ totalRecords: 0, score: 0, failed: 0 })).toBe("check_failed");
  });

  it("passes a check over an empty object set that scored 100", () => {
    expect(checkCardStatus({ totalRecords: 0, score: 100, failed: 0 })).toBe("passing");
  });

  it("words every severity as a priority", () => {
    expect(SEVERITY_PRIORITY).toEqual({ error: "High priority", warning: "Medium priority", info: "Low priority" });
  });
});
