import { describe, it, expect } from "vitest";
import { isStaleSync } from "./sync-freshness-bar";

describe("isStaleSync", () => {
  it("returns true when lastCompleted is null (never synced)", () => {
    expect(isStaleSync(null)).toBe(true);
  });

  it("returns false when lastCompleted is recent (under threshold)", () => {
    const recentDate = new Date(Date.now() - 30 * 60 * 1000); // 30 min ago
    expect(isStaleSync(recentDate)).toBe(false);
  });

  it("returns true when lastCompleted is older than 2 hours", () => {
    const staleDate = new Date(Date.now() - 3 * 60 * 60 * 1000); // 3 hours ago
    expect(isStaleSync(staleDate)).toBe(true);
  });

  it("returns true when lastCompleted is exactly at the threshold boundary", () => {
    const thresholdMs = 2 * 60 * 60 * 1000;
    const boundaryDate = new Date(Date.now() - thresholdMs - 1); // 1ms over
    expect(isStaleSync(boundaryDate)).toBe(true);
  });

  it("returns false when lastCompleted is just under the threshold", () => {
    const thresholdMs = 2 * 60 * 60 * 1000;
    const underThreshold = new Date(Date.now() - thresholdMs + 60_000); // 1min under
    expect(isStaleSync(underThreshold)).toBe(false);
  });

  it("respects a custom threshold", () => {
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
    // With default 2h threshold: not stale
    expect(isStaleSync(oneHourAgo)).toBe(false);
    // With custom 30min threshold: stale
    expect(isStaleSync(oneHourAgo, 30 * 60 * 1000)).toBe(true);
  });
});
