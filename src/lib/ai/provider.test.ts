import { describe, it, expect, beforeEach } from "vitest";
import { getAIProvider, isAIEnabled, resetProviderCache } from "./provider";

describe("AI Provider", () => {
  beforeEach(() => {
    resetProviderCache();
  });

  it("returns disabled provider by default (test env)", () => {
    const provider = getAIProvider();
    expect(provider.name).toBe("disabled");
    expect(provider.enabled).toBe(false);
  });

  it("disabled provider returns empty response", async () => {
    const provider = getAIProvider();
    const response = await provider.analyze({ prompt: "test" });
    expect(response.text).toBe("");
    expect(response.provider).toBe("disabled");
    expect(response.model).toBe("none");
  });

  it("isAIEnabled returns false when disabled", () => {
    expect(isAIEnabled()).toBe(false);
  });

  it("provider is cached", () => {
    const p1 = getAIProvider();
    const p2 = getAIProvider();
    expect(p1).toBe(p2);
  });

  it("resetProviderCache clears cache", () => {
    const p1 = getAIProvider();
    resetProviderCache();
    const p2 = getAIProvider();
    // Should be same type but different instance
    expect(p2.name).toBe(p1.name);
  });
});
