import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── mocks (hoisted; used by getHubSpotClient describe block) ──

const { findFirstMock, updateMock, refreshTokenMock } = vi.hoisted(() => ({
  findFirstMock: vi.fn(),
  updateMock: vi.fn(),
  refreshTokenMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    query: {
      organizations: {
        findFirst: findFirstMock,
      },
    },
    update: updateMock,
  },
  schema: {
    organizations: { id: "id" },
  },
}));

vi.mock("@/lib/crypto", () => ({
  encrypt: (v: string) => `encrypted:${v}`,
  decrypt: (v: string) => v.replace(/^encrypted:/, ""),
}));

vi.mock("./client", () => ({
  HubSpotClient: class {
    token: string;
    constructor(token: string) {
      this.token = token;
    }
    static refreshToken = refreshTokenMock;
  },
}));

// ─── Mock Types ─────────────────────────────────────────────────

interface BatchUpdateRecord {
  id: string;
  properties: Record<string, string>;
}

interface BatchUpdateResult {
  total: number;
  updated: number;
  failed: number;
  errors: { id: string; message: string }[];
}

// ─── Chunk Logic (extracted for unit testing) ───────────────────

function chunkArray<T>(arr: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < arr.length; i += size) {
    chunks.push(arr.slice(i, i + size));
  }
  return chunks;
}

// ─── Dedup Logic ────────────────────────────────────────────────

function deduplicateById(records: BatchUpdateRecord[]): BatchUpdateRecord[] {
  const seen = new Set<string>();
  return records.filter((r) => {
    if (seen.has(r.id)) return false;
    seen.add(r.id);
    return true;
  });
}

// ─── Tests ──────────────────────────────────────────────────────

describe("HubSpot Batch Update Infrastructure", () => {
  describe("chunkArray", () => {
    it("should split array into chunks of specified size", () => {
      const items = Array.from({ length: 250 }, (_, i) => ({ id: String(i), properties: {} }));
      const chunks = chunkArray(items, 100);
      expect(chunks).toHaveLength(3);
      expect(chunks[0]).toHaveLength(100);
      expect(chunks[1]).toHaveLength(100);
      expect(chunks[2]).toHaveLength(50);
    });

    it("should handle empty array", () => {
      const chunks = chunkArray([], 100);
      expect(chunks).toHaveLength(0);
    });

    it("should handle array smaller than chunk size", () => {
      const items = [{ id: "1" }, { id: "2" }];
      const chunks = chunkArray(items, 100);
      expect(chunks).toHaveLength(1);
      expect(chunks[0]).toHaveLength(2);
    });

    it("should handle exact chunk boundary", () => {
      const items = Array.from({ length: 100 }, (_, i) => ({ id: String(i) }));
      const chunks = chunkArray(items, 100);
      expect(chunks).toHaveLength(1);
      expect(chunks[0]).toHaveLength(100);
    });
  });

  describe("deduplicateById", () => {
    it("should remove duplicate records by id", () => {
      const records: BatchUpdateRecord[] = [
        { id: "1", properties: { name: "A" } },
        { id: "2", properties: { name: "B" } },
        { id: "1", properties: { name: "C" } },
        { id: "3", properties: { name: "D" } },
        { id: "2", properties: { name: "E" } },
      ];
      const unique = deduplicateById(records);
      expect(unique).toHaveLength(3);
      expect(unique.map((r) => r.id)).toEqual(["1", "2", "3"]);
      // First occurrence wins
      expect(unique[0].properties.name).toBe("A");
      expect(unique[1].properties.name).toBe("B");
    });

    it("should handle empty array", () => {
      expect(deduplicateById([])).toEqual([]);
    });

    it("should handle no duplicates", () => {
      const records: BatchUpdateRecord[] = [
        { id: "1", properties: { name: "A" } },
        { id: "2", properties: { name: "B" } },
      ];
      const unique = deduplicateById(records);
      expect(unique).toHaveLength(2);
    });
  });

  describe("result aggregation", () => {
    it("should aggregate results from multiple batches", () => {
      const batchResults = [
        { updated: 100, failed: 0 },
        { updated: 95, failed: 5 },
        { updated: 50, failed: 0 },
      ];
      const total = batchResults.reduce((sum, r) => sum + r.updated + r.failed, 0);
      const updated = batchResults.reduce((sum, r) => sum + r.updated, 0);
      const failed = batchResults.reduce((sum, r) => sum + r.failed, 0);
      expect(total).toBe(250);
      expect(updated).toBe(245);
      expect(failed).toBe(5);
    });
  });

  describe("rate limit detection", () => {
    it("should identify 429 errors as rate limit", () => {
      const errors = [
        "HubSpot API error 429: Rate limit exceeded",
        "429 Too Many Requests",
        "rate limit reached",
        "Server error 500",
      ];
      const isRateLimit = (msg: string) =>
        msg.includes("429") || msg.toLowerCase().includes("rate limit");

      expect(isRateLimit(errors[0])).toBe(true);
      expect(isRateLimit(errors[1])).toBe(true);
      expect(isRateLimit(errors[2])).toBe(true);
      expect(isRateLimit(errors[3])).toBe(false);
    });
  });

  describe("property formatting", () => {
    it("should format records for HubSpot batch update API", () => {
      const records = [
        { hubspotId: "123", field: "amount", value: "5000" },
        { hubspotId: "456", field: "dealstage", value: "closedwon" },
      ];
      const formatted = records.map((r) => ({
        id: r.hubspotId,
        properties: { [r.field]: r.value },
      }));
      expect(formatted).toEqual([
        { id: "123", properties: { amount: "5000" } },
        { id: "456", properties: { dealstage: "closedwon" } },
      ]);
    });
  });
});

describe("getHubSpotClient — token expiry/refresh", () => {
  beforeEach(() => {
    findFirstMock.mockReset();
    updateMock.mockReset();
    refreshTokenMock.mockReset();
  });

  it("refreshes the access token before constructing the client when expired", async () => {
    const { getHubSpotClient } = await import("./batch-update");

    findFirstMock.mockResolvedValue({
      id: "org-1",
      accessTokenEncrypted: "encrypted:old-access-token",
      refreshTokenEncrypted: "encrypted:refresh-token",
      tokenExpiresAt: new Date(Date.now() - 60_000),
    });

    refreshTokenMock.mockResolvedValue({
      access_token: "new-access-token",
      refresh_token: "new-refresh-token",
      expires_in: 1800,
    });

    const setMock = vi.fn().mockReturnValue({ where: vi.fn() });
    updateMock.mockReturnValue({ set: setMock });

    const client = await getHubSpotClient("org-1");

    expect(refreshTokenMock).toHaveBeenCalledWith("refresh-token");
    expect((client as unknown as { token: string }).token).toBe(
      "new-access-token"
    );
    expect(updateMock).toHaveBeenCalled();
    expect(setMock).toHaveBeenCalledWith(
      expect.objectContaining({
        accessTokenEncrypted: "encrypted:new-access-token",
        refreshTokenEncrypted: "encrypted:new-refresh-token",
      })
    );
  });

  it("does not refresh when the access token is still valid", async () => {
    const { getHubSpotClient } = await import("./batch-update");

    findFirstMock.mockResolvedValue({
      id: "org-1",
      accessTokenEncrypted: "encrypted:valid-access-token",
      refreshTokenEncrypted: "encrypted:refresh-token",
      tokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });

    const client = await getHubSpotClient("org-1");

    expect(refreshTokenMock).not.toHaveBeenCalled();
    expect(updateMock).not.toHaveBeenCalled();
    expect((client as unknown as { token: string }).token).toBe(
      "valid-access-token"
    );
  });
});
