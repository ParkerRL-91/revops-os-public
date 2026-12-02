import { describe, it, expect } from "vitest";
import { composeSyncStatus } from "./status";

describe("composeSyncStatus", () => {
  it("empty org — no cursors, no counts: nothing complete, no error", () => {
    const state = composeSyncStatus([], []);
    expect(state.objectTypes).toEqual({});
    expect(state.allComplete).toBe(false);
    expect(state.anyError).toBeNull();
  });

  it("mid-sync — a syncing cursor keeps allComplete false even with records present", () => {
    const state = composeSyncStatus(
      [
        {
          objectType: "deals",
          status: "syncing",
          lastSyncCompleted: null,
          errorMessage: null,
          recordCount: 0,
        },
      ],
      [{ objectType: "deals", count: 120 }],
    );
    expect(state.objectTypes.deals.status).toBe("syncing");
    expect(state.objectTypes.deals.recordCount).toBe(120);
    expect(state.allComplete).toBe(false);
    expect(state.anyError).toBeNull();
  });

  it("error cursor — surfaces the verbatim error message and never reports complete", () => {
    const state = composeSyncStatus(
      [
        {
          objectType: "deals",
          status: "completed",
          lastSyncCompleted: new Date("2026-07-03T10:00:00Z"),
          errorMessage: null,
          recordCount: 100,
        },
        {
          objectType: "contacts",
          status: "error",
          lastSyncCompleted: null,
          errorMessage: "Failed to decrypt access token. Please re-authenticate with HubSpot.",
          recordCount: 0,
        },
      ],
      [{ objectType: "deals", count: 100 }],
    );
    expect(state.anyError).toBe(
      "Failed to decrypt access token. Please re-authenticate with HubSpot.",
    );
    expect(state.objectTypes.contacts.status).toBe("error");
    expect(state.objectTypes.contacts.error).toBe(
      "Failed to decrypt access token. Please re-authenticate with HubSpot.",
    );
    expect(state.objectTypes.deals.error).toBeNull();
    expect(state.allComplete).toBe(false);
    expect(state.skipped).toEqual([]);
  });

  it("missing-scope cursor — classified as skipped, contributes to neither anyError nor blocking allComplete", () => {
    const completedAt = new Date("2026-07-03T10:00:00Z");
    const state = composeSyncStatus(
      [
        {
          objectType: "deals",
          status: "completed",
          lastSyncCompleted: completedAt,
          errorMessage: null,
          recordCount: 100,
        },
        {
          objectType: "tickets",
          status: "error",
          lastSyncCompleted: null,
          errorMessage: "Skipped — your HubSpot app is missing the required scope for tickets.",
          recordCount: 0,
        },
        {
          objectType: "feedback_submissions",
          status: "error",
          lastSyncCompleted: null,
          errorMessage:
            "Skipped — your HubSpot app is missing the required scope for feedback_submissions.",
          recordCount: 0,
        },
      ],
      [{ objectType: "deals", count: 100 }],
    );
    expect(state.objectTypes.tickets.status).toBe("skipped");
    expect(state.objectTypes.tickets.error).toBeNull();
    expect(state.objectTypes.tickets.note).toBe(
      "Skipped — your HubSpot app is missing the required scope for tickets.",
    );
    expect(state.skipped).toEqual(["tickets", "feedback_submissions"]);
    expect(state.anyError).toBeNull();
    expect(state.allComplete).toBe(true);
  });

  it("hard error alongside missing-scope skips — still sets anyError and blocks allComplete", () => {
    const state = composeSyncStatus(
      [
        {
          objectType: "tickets",
          status: "error",
          lastSyncCompleted: null,
          errorMessage: "Skipped — your HubSpot app is missing the required scope for tickets.",
          recordCount: 0,
        },
        {
          objectType: "deals",
          status: "error",
          lastSyncCompleted: null,
          errorMessage: "Failed to decrypt access token. Please re-authenticate with HubSpot.",
          recordCount: 0,
        },
      ],
      [{ objectType: "deals", count: 100 }],
    );
    expect(state.skipped).toEqual(["tickets"]);
    expect(state.anyError).toBe(
      "Failed to decrypt access token. Please re-authenticate with HubSpot.",
    );
    expect(state.allComplete).toBe(false);
  });

  it("error cursor with no message falls back to a generic string", () => {
    const state = composeSyncStatus(
      [
        {
          objectType: "deals",
          status: "error",
          lastSyncCompleted: null,
          errorMessage: null,
          recordCount: 0,
        },
      ],
      [],
    );
    expect(state.anyError).toBe("Sync failed");
    expect(state.objectTypes.deals.error).toBe("Sync failed");
  });

  it("completed — all cursors done with real record counts reports allComplete", () => {
    const completedAt = new Date("2026-07-03T10:00:00Z");
    const state = composeSyncStatus(
      [
        {
          objectType: "deals",
          status: "completed",
          lastSyncCompleted: completedAt,
          errorMessage: null,
          recordCount: 100,
        },
        {
          objectType: "contacts",
          status: "completed",
          lastSyncCompleted: completedAt,
          errorMessage: null,
          recordCount: 15000,
        },
      ],
      [
        { objectType: "deals", count: 100 },
        { objectType: "contacts", count: 15000 },
      ],
    );
    expect(state.allComplete).toBe(true);
    expect(state.anyError).toBeNull();
    expect(state.objectTypes.deals.recordCount).toBe(100);
    expect(state.objectTypes.deals.lastSyncCompleted).toBe(completedAt.toISOString());
    expect(state.objectTypes.contacts.recordCount).toBe(15000);
  });

  it("completed cursors but zero rows — never reports allComplete (guards the '0 deals but successful' bug)", () => {
    const state = composeSyncStatus(
      [
        {
          objectType: "deals",
          status: "completed",
          lastSyncCompleted: new Date("2026-07-03T10:00:00Z"),
          errorMessage: null,
          recordCount: 0,
        },
      ],
      [],
    );
    expect(state.objectTypes.deals.recordCount).toBe(0);
    expect(state.allComplete).toBe(false);
  });

  it("record counts come from crm_objects, not the cursor's stale counter", () => {
    const state = composeSyncStatus(
      [
        {
          objectType: "deals",
          status: "completed",
          lastSyncCompleted: new Date("2026-07-03T10:00:00Z"),
          errorMessage: null,
          recordCount: 999,
        },
      ],
      [{ objectType: "deals", count: 100 }],
    );
    expect(state.objectTypes.deals.recordCount).toBe(100);
  });

  it("surfaces object types that have rows but no cursor row yet", () => {
    const state = composeSyncStatus([], [{ objectType: "companies", count: 44 }]);
    expect(state.objectTypes.companies.status).toBe("idle");
    expect(state.objectTypes.companies.recordCount).toBe(44);
    expect(state.allComplete).toBe(true);
  });
});
