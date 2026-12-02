import { describe, it, expect } from "vitest";
import { cacheKey } from "./index";

describe("cacheKey", () => {
  it("builds a key with orgId and route", () => {
    const key = cacheKey("org_123", "pipeline-waterfall");
    expect(key).toBe("revops:org_123:pipeline-waterfall");
  });

  it("includes a hash when params are provided", () => {
    const key = cacheKey("org_123", "crm-query", {
      objectType: "deals",
      groupBy: "dealstage",
    });
    expect(key).toMatch(/^revops:org_123:crm-query:[a-f0-9]{12}$/);
  });

  it("produces consistent hashes for same params in different order", () => {
    const key1 = cacheKey("org_1", "route", { a: "1", b: "2" });
    const key2 = cacheKey("org_1", "route", { b: "2", a: "1" });
    expect(key1).toBe(key2);
  });

  it("produces different hashes for different params", () => {
    const key1 = cacheKey("org_1", "route", { a: "1" });
    const key2 = cacheKey("org_1", "route", { a: "2" });
    expect(key1).not.toBe(key2);
  });

  it("ignores null, undefined, and empty string params", () => {
    const key1 = cacheKey("org_1", "route");
    const key2 = cacheKey("org_1", "route", {
      a: null,
      b: undefined,
      c: "",
    });
    expect(key1).toBe(key2);
  });

  it("isolates by orgId", () => {
    const key1 = cacheKey("org_1", "route", { a: "1" });
    const key2 = cacheKey("org_2", "route", { a: "1" });
    expect(key1).not.toBe(key2);
  });

  it("handles boolean and number params", () => {
    const key = cacheKey("org_1", "route", {
      flag: true,
      count: 42,
    });
    expect(key).toMatch(/^revops:org_1:route:[a-f0-9]{12}$/);
  });
});
