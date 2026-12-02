import { describe, it, expect } from "vitest";
import { composePrerequisites } from "./prerequisites";

const NOW = new Date("2026-07-02T12:00:00.000Z");

describe("composePrerequisites", () => {
  it("reports hubspotConnected when the token expires in the future", () => {
    const result = composePrerequisites({
      tokenExpiresAt: new Date("2026-07-02T13:00:00.000Z"),
      syncCursors: [],
      objectCounts: [],
      quotaCount: 0,
      scenarioCount: 0,
      now: NOW,
    });
    expect(result.hubspotConnected).toBe(true);
  });

  it("reports not connected when the token has expired", () => {
    const result = composePrerequisites({
      tokenExpiresAt: new Date("2026-07-02T11:00:00.000Z"),
      syncCursors: [],
      objectCounts: [],
      quotaCount: 0,
      scenarioCount: 0,
      now: NOW,
    });
    expect(result.hubspotConnected).toBe(false);
  });

  it("reports connected when the access token expired but a refresh token is stored", () => {
    const result = composePrerequisites({
      tokenExpiresAt: new Date("2026-07-02T11:00:00.000Z"),
      hasRefreshToken: true,
      hubId: "12345678",
      syncCursors: [],
      objectCounts: [],
      quotaCount: 0,
      scenarioCount: 0,
      now: NOW,
    });
    expect(result.hubspotConnected).toBe(true);
    expect(result.hubspotPortalId).toBe("12345678");
  });

  it("hides the portal id when the org cannot sync", () => {
    const result = composePrerequisites({
      tokenExpiresAt: new Date("2026-07-02T11:00:00.000Z"),
      hasRefreshToken: false,
      hubId: "12345678",
      syncCursors: [],
      objectCounts: [],
      quotaCount: 0,
      scenarioCount: 0,
      now: NOW,
    });
    expect(result.hubspotConnected).toBe(false);
    expect(result.hubspotPortalId).toBeNull();
  });

  it("reports not connected when no token is stored", () => {
    const result = composePrerequisites({
      tokenExpiresAt: null,
      syncCursors: [],
      objectCounts: [],
      quotaCount: 0,
      scenarioCount: 0,
      now: NOW,
    });
    expect(result.hubspotConnected).toBe(false);
  });

  it("picks the most recent completed sync across cursors and ignores nulls", () => {
    const result = composePrerequisites({
      tokenExpiresAt: null,
      syncCursors: [
        { lastSyncCompleted: new Date("2026-06-30T09:00:00.000Z") },
        { lastSyncCompleted: null },
        { lastSyncCompleted: new Date("2026-07-01T18:00:00.000Z") },
      ],
      objectCounts: [],
      quotaCount: 0,
      scenarioCount: 0,
      now: NOW,
    });
    expect(result.lastSyncAt).toBe("2026-07-01T18:00:00.000Z");
  });

  it("returns null lastSyncAt when no sync has ever completed", () => {
    const result = composePrerequisites({
      tokenExpiresAt: null,
      syncCursors: [{ lastSyncCompleted: null }],
      objectCounts: [],
      quotaCount: 0,
      scenarioCount: 0,
      now: NOW,
    });
    expect(result.lastSyncAt).toBeNull();
  });

  it("maps object counts by type and coerces to numbers", () => {
    const result = composePrerequisites({
      tokenExpiresAt: null,
      syncCursors: [],
      objectCounts: [
        { objectType: "deals", count: 1200 },
        { objectType: "companies", count: 340 },
        // Postgres COUNT() arrives as a string on some drivers — coerce it.
        { objectType: "contacts", count: "15000" as unknown as number },
      ],
      quotaCount: 0,
      scenarioCount: 0,
      now: NOW,
    });
    expect(result.objectCounts).toEqual({ deals: 1200, companies: 340, contacts: 15000 });
  });

  it("flags quotasConfigured and scenariosExist only when counts are positive", () => {
    const none = composePrerequisites({
      tokenExpiresAt: null,
      syncCursors: [],
      objectCounts: [],
      quotaCount: 0,
      scenarioCount: 0,
      now: NOW,
    });
    expect(none.quotasConfigured).toBe(false);
    expect(none.scenariosExist).toBe(false);

    const some = composePrerequisites({
      tokenExpiresAt: null,
      syncCursors: [],
      objectCounts: [],
      quotaCount: 3,
      scenarioCount: 1,
      now: NOW,
    });
    expect(some.quotasConfigured).toBe(true);
    expect(some.scenariosExist).toBe(true);
  });
});
