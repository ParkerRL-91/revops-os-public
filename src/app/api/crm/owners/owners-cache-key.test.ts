import { describe, it, expect } from "vitest";
import { ownersCacheKey } from "./owners-cache-key";

describe("ownersCacheKey", () => {
  it("derives a cache key scoped to the given org", () => {
    expect(ownersCacheKey("org-a")).toBe("hubspot_owners:org-a");
  });

  it("produces different keys for different orgs", () => {
    const keyA = ownersCacheKey("org-a");
    const keyB = ownersCacheKey("org-b");

    expect(keyA).not.toBe(keyB);
  });
});
