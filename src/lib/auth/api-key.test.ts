import { describe, it, expect, vi, beforeEach } from "vitest";
import { generateApiKey, hashApiKey } from "./api-key";

type FakeApiKey = {
  id: string;
  orgId: string;
  revokedAt: Date | null;
};

const apiKeysTable: FakeApiKey[] = [];

vi.mock("@/lib/db", () => ({
  db: {
    update: vi.fn(() => ({
      set: (vals: Record<string, unknown>) => ({
        where: async (predicate: (row: FakeApiKey) => boolean) => {
          for (const row of apiKeysTable) {
            if (predicate(row)) {
              row.revokedAt = vals.revokedAt as Date;
            }
          }
        },
      }),
    })),
  },
  schema: {
    apiKeys: { id: "id", orgId: "orgId", revokedAt: "revokedAt" },
  },
}));

vi.mock("drizzle-orm", () => ({
  eq: (field: string, value: unknown) => (row: Record<string, unknown>) => row[field] === value,
  and: (...fns: Array<(row: Record<string, unknown>) => boolean>) => (row: Record<string, unknown>) =>
    fns.every((fn) => fn(row)),
  isNull: (field: string) => (row: Record<string, unknown>) => row[field] == null,
}));

const { revokeApiKey } = await import("./api-key");

beforeEach(() => {
  apiKeysTable.length = 0;
});

describe("revokeApiKey — tenant isolation", () => {
  it("does not revoke a key belonging to a different org", async () => {
    apiKeysTable.push({ id: "key-1", orgId: "org-A", revokedAt: null });

    await revokeApiKey("key-1", "org-B");

    expect(apiKeysTable[0].revokedAt).toBeNull();
  });

  it("revokes a key belonging to the calling org", async () => {
    apiKeysTable.push({ id: "key-1", orgId: "org-A", revokedAt: null });

    await revokeApiKey("key-1", "org-A");

    expect(apiKeysTable[0].revokedAt).not.toBeNull();
  });
});

describe("generateApiKey", () => {
  it("generates key with revops_ prefix", () => {
    const { key } = generateApiKey();
    expect(key.startsWith("revops_")).toBe(true);
  });

  it("generates 64-char hex hash", () => {
    const { keyHash } = generateApiKey();
    expect(keyHash).toHaveLength(64);
    expect(/^[a-f0-9]+$/.test(keyHash)).toBe(true);
  });

  it("generates key prefix with revops_ and 8 chars", () => {
    const { keyPrefix } = generateApiKey();
    expect(keyPrefix.startsWith("revops_")).toBe(true);
    expect(keyPrefix.length).toBe(15); // "revops_" (7) + 8 chars
  });

  it("generates unique keys", () => {
    const a = generateApiKey();
    const b = generateApiKey();
    expect(a.key).not.toBe(b.key);
    expect(a.keyHash).not.toBe(b.keyHash);
  });
});

describe("hashApiKey", () => {
  it("returns consistent hash for same key", () => {
    const key = "revops_test123";
    expect(hashApiKey(key)).toBe(hashApiKey(key));
  });

  it("returns different hash for different keys", () => {
    expect(hashApiKey("revops_a")).not.toBe(hashApiKey("revops_b"));
  });

  it("returns 64-char hex string", () => {
    const hash = hashApiKey("revops_test");
    expect(hash).toHaveLength(64);
    expect(/^[a-f0-9]+$/.test(hash)).toBe(true);
  });

  it("matches generateApiKey hash", () => {
    const { key, keyHash } = generateApiKey();
    expect(hashApiKey(key)).toBe(keyHash);
  });
});
