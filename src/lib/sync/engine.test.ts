import { describe, it, expect, vi, beforeEach } from "vitest";

const {
  mockUnsafe,
  mockFindFirst,
  mockReservedUnsafe,
  mockRelease,
  mockReserve,
  mockCrmObjectsFindFirst,
  mockSyncCursorsFindFirst,
  mockSyncCursorsSet,
  mockOrganizationsSet,
  mockTransaction,
  organizationsTable,
  syncCursorsTable,
  crmObjectsTable,
} = vi.hoisted(() => {
  const mockReservedUnsafe = vi.fn();
  const mockRelease = vi.fn();
  const mockReserve = vi.fn(async () => ({
    unsafe: mockReservedUnsafe,
    release: mockRelease,
  }));
  return {
    mockUnsafe: vi.fn(),
    mockFindFirst: vi.fn(),
    mockReservedUnsafe,
    mockRelease,
    mockReserve,
    mockCrmObjectsFindFirst: vi.fn(),
    mockSyncCursorsFindFirst: vi.fn(),
    mockSyncCursorsSet: vi.fn(),
    mockOrganizationsSet: vi.fn(),
    mockTransaction: vi.fn(),
    organizationsTable: { __name: "organizations" },
    syncCursorsTable: { __name: "syncCursors" },
    crmObjectsTable: { __name: "crmObjects" },
  };
});

vi.mock("@/lib/db", () => ({
  client: { unsafe: mockUnsafe, reserve: mockReserve },
  db: {
    query: {
      organizations: { findFirst: (...args: unknown[]) => mockFindFirst(...args) },
      syncCursors: { findFirst: (...args: unknown[]) => mockSyncCursorsFindFirst(...args) },
      crmObjects: { findFirst: (...args: unknown[]) => mockCrmObjectsFindFirst(...args) },
    },
    select: vi.fn(() => ({
      from: () => ({ where: async () => [{ count: 0 }] }),
    })),
    insert: vi.fn(),
    update: (table: unknown) => ({
      set: (vals: unknown) => {
        if (table === organizationsTable) {
          mockOrganizationsSet(vals);
        } else {
          mockSyncCursorsSet(vals);
        }
        return { where: async () => {} };
      },
    }),
    transaction: (...args: unknown[]) => mockTransaction(...args),
  },
  schema: {
    organizations: organizationsTable,
    syncCursors: syncCursorsTable,
    crmObjects: crmObjectsTable,
  },
}));

const mockGetObjects = vi.hoisted(() => vi.fn().mockResolvedValue({ results: [] }));
const mockRefreshToken = vi.hoisted(() => vi.fn());
const mockClientConstructed = vi.hoisted(() => vi.fn());

vi.mock("@/lib/hubspot/client", () => ({
  HubSpotClient: class {
    static refreshToken = mockRefreshToken;
    accessToken: string;
    getPipelines = vi.fn().mockResolvedValue({ results: [] });
    getOwners = vi.fn().mockResolvedValue({ results: [] });
    getObjects = mockGetObjects;
    constructor(accessToken: string) {
      this.accessToken = accessToken;
      mockClientConstructed(accessToken);
    }
  },
  HubSpotApiError: class HubSpotApiError extends Error {
    status: number;
    constructor(message: string, status: number) {
      super(message);
      this.name = "HubSpotApiError";
      this.status = status;
    }
  },
}));

vi.mock("./snapshot-job", () => ({
  capturePipelineSnapshot: vi.fn().mockResolvedValue({ snapshotCount: 0, durationMs: 0 }),
}));

vi.mock("@/lib/cache", () => ({
  invalidateOrgCache: vi.fn(),
}));

const { mockLoadSyncedProperties, mockSaveSyncedProperties } = vi.hoisted(() => ({
  mockLoadSyncedProperties: vi.fn(),
  mockSaveSyncedProperties: vi.fn(),
}));
vi.mock("./property-set", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./property-set")>()),
  loadSyncedProperties: mockLoadSyncedProperties,
  saveSyncedProperties: mockSaveSyncedProperties,
}));

import { syncObjectType, syncAll, RateLimiter, getSyncProperties } from "./engine";
import { HubSpotApiError } from "@/lib/hubspot/client";
import type { HubSpotObject } from "@/lib/hubspot/client";
import { encrypt } from "@/lib/crypto";

beforeEach(() => {
  vi.clearAllMocks();
  mockFindFirst.mockResolvedValue({ syncConfig: null });
  mockCrmObjectsFindFirst.mockResolvedValue(undefined);
  mockLoadSyncedProperties.mockResolvedValue(null);
});

describe("syncAll concurrency lock", () => {
  it("skips the run when the org-level advisory lock is already held", async () => {
    // pg_try_advisory_lock returns false → another sync already holds the lock for this org
    mockReservedUnsafe.mockResolvedValueOnce([{ locked: false }]);

    const results = await syncAll("org-1", "token");

    expect(results.skipped).toBeDefined();
    expect(results.skipped.error).toMatch(/already in progress/i);
    // The reserved connection must be released even when the lock isn't acquired.
    expect(mockRelease).toHaveBeenCalledTimes(1);
    // No further sync work (metadata, cursors, etc.) should have run.
    expect(mockFindFirst).not.toHaveBeenCalled();
  });

  it("releases the lock even when the sync run throws, so a later call can re-acquire it", async () => {
    mockReservedUnsafe
      .mockResolvedValueOnce([{ locked: true }]) // acquire succeeds
      .mockResolvedValueOnce([{}]); // unlock

    // Once past the lock, let the rest of the run fail — the lock's `finally`
    // release must still fire regardless of how syncAll's body exits.
    mockFindFirst.mockRejectedValueOnce(new Error("boom"));

    await expect(syncAll("org-2", "token")).rejects.toThrow("boom");

    const queries = mockReservedUnsafe.mock.calls.map((c) => String(c[0]));
    expect(queries.some((q) => q.includes("pg_try_advisory_lock"))).toBe(true);
    expect(queries.some((q) => q.includes("pg_advisory_unlock"))).toBe(true);
    expect(mockRelease).toHaveBeenCalledTimes(1);
  });
});

describe("syncAll mid-run token refresh", () => {
  beforeEach(() => {
    mockReservedUnsafe
      .mockResolvedValueOnce([{ locked: true }]) // acquire
      .mockResolvedValueOnce([{}]); // unlock
    mockSyncCursorsFindFirst.mockResolvedValue({
      id: "cursor-1",
      orgId: "org-1",
      objectType: "deals",
      status: "idle",
      recordCount: 0,
      lastModifiedCursor: null,
    });
  });

  it("does not refresh when the token is still valid through the whole run", async () => {
    mockFindFirst.mockResolvedValue({
      syncConfig: null,
      refreshTokenEncrypted: encrypt("refresh-token"),
      tokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000), // 1hr out, not expired
    });

    await syncAll("org-1", "valid-token");

    expect(mockRefreshToken).not.toHaveBeenCalled();
  });

  it("refreshes the token between object-type iterations when it expires mid-run, instead of only checking once pre-flight", async () => {
    // Token is already expired by the time syncAll's loop starts iterating
    // simulates a short-lived token expiring partway through a long sequential run.
    mockFindFirst.mockResolvedValue({
      syncConfig: null,
      refreshTokenEncrypted: encrypt("refresh-token"),
      tokenExpiresAt: new Date(Date.now() - 1000),
    });
    mockRefreshToken.mockResolvedValue({
      access_token: "new-access-token",
      refresh_token: "new-refresh-token",
      expires_in: 1800,
    });

    const results = await syncAll("org-1", "stale-token");

    // Refreshed once up front and the new token kept the rest of the run alive
    // instead of every remaining object type failing with an auth error.
    expect(mockRefreshToken).toHaveBeenCalledWith("refresh-token");
    expect(mockGetObjects).toHaveBeenCalled();
    // The pre-flight metadata sync (pipelines/owners) fires before the org row
    // (and its expiry) is even loaded, so it legitimately still uses the
    // original token — only the per-object-type loop, which runs after the
    // org lookup, must be on the refreshed token.
    const constructedAfterOrgLookup = mockClientConstructed.mock.calls.slice(2);
    const usedTokens = new Set(constructedAfterOrgLookup.map((c) => c[0]));
    expect(usedTokens.has("new-access-token")).toBe(true);
    expect(usedTokens.has("stale-token")).toBe(false);

    // New tokens persisted to the org row
    expect(mockOrganizationsSet).toHaveBeenCalledWith(
      expect.objectContaining({
        accessTokenEncrypted: expect.any(String),
        refreshTokenEncrypted: expect.any(String),
        tokenExpiresAt: expect.any(Date),
      }),
    );

    // Refreshed only once across all 12 object-type iterations + associations
    // + campaigns, because the in-memory expiry is updated after the first
    // refresh so later iterations see a still-valid token.
    expect(mockRefreshToken).toHaveBeenCalledTimes(1);
    expect(results.deals.error).toBeUndefined();
  });

  it("falls through with the stale token when refresh fails, so that object type records its own error instead of aborting the run", async () => {
    mockFindFirst.mockResolvedValue({
      syncConfig: null,
      refreshTokenEncrypted: encrypt("refresh-token"),
      tokenExpiresAt: new Date(Date.now() - 1000),
    });
    mockRefreshToken.mockRejectedValue(new Error("refresh failed"));

    const results = await syncAll("org-1", "stale-token");

    expect(mockRefreshToken).toHaveBeenCalled();
    expect(mockOrganizationsSet).not.toHaveBeenCalled();
    // Sync still proceeds (mocked HubSpot client doesn't actually reject the
    // stale token), confirming a refresh failure doesn't abort the whole run.
    expect(results.deals).toBeDefined();
  });
});

function makeHubspotObject(id: string): HubSpotObject {
  return {
    id,
    properties: { name: `obj-${id}` },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    archived: false,
  };
}

describe("syncObjectType batch upsert transaction safety", () => {
  beforeEach(() => {
    mockSyncCursorsFindFirst.mockResolvedValue({
      id: "cursor-1",
      orgId: "org-1",
      objectType: "deals",
      status: "idle",
      recordCount: 0,
      lastModifiedCursor: null,
    });
  });

  function mockTransactionalDb(failingHubspotId: string | null) {
    let insertedInCurrentChunk = 0;
    let committed = 0;

    mockTransaction.mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) => {
      insertedInCurrentChunk = 0;
      const tx = {
        query: {
          crmObjects: { findFirst: mockCrmObjectsFindFirst },
        },
        insert: () => ({
          values: async (vals: { hubspotId: string }) => {
            if (failingHubspotId !== null && vals.hubspotId === failingHubspotId) {
              throw new Error(`transient DB error on record ${failingHubspotId}`);
            }
            insertedInCurrentChunk++;
          },
        }),
        update: () => ({
          set: () => ({ where: async () => {} }),
        }),
      };

      try {
        const result = await cb(tx);
        committed += insertedInCurrentChunk; // chunk succeeded — its writes are durable
        return result;
      } catch (err) {
        // A real Postgres transaction rolls back every write made inside it,
        // so none of this chunk's inserts survive the throw.
        throw err;
      }
    });

    return { getCommitted: () => committed };
  }

  it("rolls back the whole chunk when a mid-chunk insert fails, leaving no partial writes", async () => {
    mockGetObjects.mockResolvedValue({
      results: [
        makeHubspotObject("1"),
        makeHubspotObject("2"),
        makeHubspotObject("3"),
        makeHubspotObject("4"),
        makeHubspotObject("5"),
      ],
      paging: undefined,
    });

    const { getCommitted } = mockTransactionalDb("3");

    const result = await syncObjectType("org-1", "deals", "token", null);

    expect(result.error).toMatch(/transient DB error on record 3/);
    // Records 1 and 2 were attempted before the failure within the same chunk,
    // but the transaction rolled them back along with record 3 — zero commits.
    expect(getCommitted()).toBe(0);
  });

  it("reports the count of records successfully committed before the failing chunk", async () => {
    const objects = Array.from({ length: 250 }, (_, i) => makeHubspotObject(String(i + 1)));
    mockGetObjects.mockResolvedValue({ results: objects, paging: undefined });

    // DB_BATCH_SIZE is 100, so records 1-100 and 101-200 commit in their own
    // chunks before chunk 3 (201-250) fails on record 250.
    const { getCommitted } = mockTransactionalDb("250");

    const result = await syncObjectType("org-1", "deals", "token", null);

    expect(result.error).toMatch(/transient DB error on record 250/);
    expect(getCommitted()).toBe(200);

    const errorSetCall = mockSyncCursorsSet.mock.calls.find(
      (c) => (c[0] as { status?: string }).status === "error",
    );
    expect(errorSetCall).toBeDefined();
    const errorMessage = (errorSetCall?.[0] as { errorMessage?: string }).errorMessage ?? "";
    expect(errorMessage).toMatch(/200/);
  });
});

describe("syncObjectType missing-scope handling", () => {
  beforeEach(() => {
    mockSyncCursorsFindFirst.mockResolvedValue({
      id: "cursor-1",
      orgId: "org-1",
      objectType: "tickets",
      status: "idle",
      recordCount: 0,
      lastModifiedCursor: null,
    });
  });

  it("skips the object type instead of hard-failing when HubSpot returns 403 MISSING_SCOPES", async () => {
    mockGetObjects.mockRejectedValue(
      new HubSpotApiError(
        'HubSpot API error 403: {"status":"error","message":"This app hasn\'t been granted all required scopes to make this call","category":"MISSING_SCOPES"}',
        403,
      ),
    );

    const result = await syncObjectType("org-1", "tickets", "token", null);

    expect(result.error).toBeUndefined();
    expect(result.reason).toBe("insufficient_scope");
    expect(result.recordCount).toBe(0);

    const errorSetCall = mockSyncCursorsSet.mock.calls.find(
      (c) => (c[0] as { status?: string }).status === "error",
    );
    expect(errorSetCall).toBeDefined();
    const errorMessage = (errorSetCall?.[0] as { errorMessage?: string }).errorMessage ?? "";
    expect(errorMessage).toMatch(/missing the required scope/i);
    expect(errorMessage).not.toMatch(/MISSING_SCOPES/);
  });

  it("still hard-fails on a non-scope 403 (e.g. a revoked token) instead of treating every 403 as skippable", async () => {
    mockGetObjects.mockRejectedValue(
      new HubSpotApiError("HubSpot API error 403: {\"category\":\"BANNED\"}", 403),
    );

    const result = await syncObjectType("org-1", "tickets", "token", null);

    expect(result.reason).toBeUndefined();
    expect(result.error).toMatch(/403/);
  });
});

describe("fetchAllObjects proactive rate limiting", () => {
  beforeEach(() => {
    mockSyncCursorsFindFirst.mockResolvedValue({
      id: "cursor-1",
      orgId: "org-1",
      objectType: "deals",
      status: "idle",
      recordCount: 0,
      lastModifiedCursor: null,
    });
  });

  it("acquires a rate-limit token before each page request during pagination", async () => {
    const acquireSpy = vi.spyOn(RateLimiter.prototype, "acquire").mockResolvedValue();

    mockGetObjects
      .mockResolvedValueOnce({
        results: [makeHubspotObject("1")],
        paging: { next: { after: "cursor-a" } },
      })
      .mockResolvedValueOnce({
        results: [makeHubspotObject("2")],
        paging: { next: { after: "cursor-b" } },
      })
      .mockResolvedValueOnce({
        results: [makeHubspotObject("3")],
        paging: undefined,
      });

    await syncObjectType("org-1", "deals", "token", null);

    // One page = one HubSpot request, so the limiter must be consulted
    // once per page to throttle the pagination loop proactively.
    expect(acquireSpy).toHaveBeenCalledTimes(3);
    acquireSpy.mockRestore();
  });
});

describe("syncObjectType backfills properties added since the last sync", () => {
  const lastRun = new Date("2026-11-01T00:00:00Z");
  beforeEach(() => {
    mockSyncCursorsFindFirst.mockResolvedValue({
      id: "cursor-1",
      orgId: "org-1",
      objectType: "contacts",
      status: "idle",
      recordCount: 15026,
      lastModifiedCursor: lastRun,
    });
    mockGetObjects.mockResolvedValue({ results: [] });
  });

  const requestOf = () => mockGetObjects.mock.calls[0][1] as { properties: string[]; filterGroups?: unknown };

  it("requests job titles for contacts", () => {
    expect(getSyncProperties("contacts")).toContain("jobtitle");
  });

  it("fetches every contact once when jobtitle was not in the last synced property list", async () => {
    const before = getSyncProperties("contacts").filter((p) => p !== "jobtitle");
    mockLoadSyncedProperties.mockResolvedValue(before);
    await syncObjectType("org-1", "contacts", "token", null);
    expect(requestOf().filterGroups).toBeUndefined();
    expect(requestOf().properties).toContain("jobtitle");
    expect(mockSaveSyncedProperties).toHaveBeenCalledWith("org-1", "contacts", getSyncProperties("contacts"));
  });

  it("stays incremental when the property list has not grown", async () => {
    mockLoadSyncedProperties.mockResolvedValue(getSyncProperties("contacts"));
    await syncObjectType("org-1", "contacts", "token", null);
    expect(JSON.stringify(requestOf().filterGroups)).toContain(String(lastRun.getTime()));
  });

  it("fetches everything when an admin adds a sync field override", async () => {
    mockLoadSyncedProperties.mockResolvedValue(["email"]);
    await syncObjectType("org-1", "contacts", "token", { propertyOverrides: { contacts: ["email", "custom_role"] } });
    expect(requestOf().filterGroups).toBeUndefined();
  });

  it("does not record the new list when the sync fails, so the full fetch is retried", async () => {
    mockLoadSyncedProperties.mockResolvedValue(["email"]);
    mockGetObjects.mockRejectedValue(new Error("HubSpot API error 500"));
    await syncObjectType("org-1", "contacts", "token", null);
    expect(mockSaveSyncedProperties).not.toHaveBeenCalled();
  });
});

describe("incremental sync filters on each object type's last-modified property", () => {
  const lastRun = new Date("2026-07-02T12:00:00Z");
  function cursorFor(objectType: string) {
    mockSyncCursorsFindFirst.mockResolvedValue({ id: "c", orgId: "org-1", objectType, status: "idle", recordCount: 1, lastModifiedCursor: lastRun });
  }
  const filterProperty = () =>
    (mockGetObjects.mock.calls[0][1] as { filterGroups?: { filters: { propertyName: string }[] }[] }).filterGroups?.[0].filters[0].propertyName;

  beforeEach(() => {
    mockGetObjects.mockResolvedValue({ results: [] });
  });

  it("uses lastmodifieddate for contacts, which have no hs_lastmodifieddate, so new and changed contacts are fetched", async () => {
    cursorFor("contacts");
    mockLoadSyncedProperties.mockResolvedValue(getSyncProperties("contacts"));
    await syncObjectType("org-1", "contacts", "token", null);
    expect(filterProperty()).toBe("lastmodifieddate");
  });

  it("keeps hs_lastmodifieddate for deals and companies", async () => {
    for (const objectType of ["deals", "companies"] as const) {
      mockGetObjects.mockClear();
      cursorFor(objectType);
      mockLoadSyncedProperties.mockResolvedValue(getSyncProperties(objectType));
      await syncObjectType("org-1", objectType, "token", null);
      expect(filterProperty(), objectType).toBe("hs_lastmodifieddate");
    }
  });
});
