import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

type FakeOrg = {
  id: string;
  hubId: string;
};

type FakeApiKey = {
  id: string;
  orgId: string;
  keyHash: string;
  revokedAt: Date | null;
};

const orgs: FakeOrg[] = [];
const apiKeysTable: FakeApiKey[] = [];
let headerMap = new Map<string, string>();

vi.mock("next/headers", () => ({
  headers: vi.fn(async () => ({
    get: (name: string) => headerMap.get(name.toLowerCase()) ?? null,
  })),
}));

vi.mock("./index", () => ({
  auth: vi.fn(async () => null),
}));

vi.mock("@/lib/env", () => ({
  env: { NODE_ENV: "production" },
}));

vi.mock("@/lib/db", () => ({
  db: {
    select: vi.fn(() => ({
      from: () => ({
        where: (predicate: (row: FakeOrg) => boolean) => ({
          limit: async () => orgs.filter(predicate),
        }),
        limit: async () => orgs,
      }),
    })),
    query: {
      apiKeys: {
        findFirst: vi.fn(async ({ where }: { where: (k: FakeApiKey) => boolean }) =>
          apiKeysTable.find((k) => where(k))
        ),
      },
    },
    update: vi.fn(() => ({
      set: () => ({
        where: async () => undefined,
      }),
    })),
  },
  schema: {
    apiKeys: { id: "id", orgId: "orgId", keyHash: "keyHash", revokedAt: "revokedAt" },
  },
}));

vi.mock("drizzle-orm", () => ({
  eq: (field: string, value: unknown) => (row: Record<string, unknown>) => row[field] === value,
  and: (...fns: Array<(row: Record<string, unknown>) => boolean>) => (row: Record<string, unknown>) =>
    fns.every((fn) => fn(row)),
  isNull: (field: string) => (row: Record<string, unknown>) => row[field] == null,
}));

const { withTenant } = await import("./with-tenant");
const { hashApiKey } = await import("./api-key");

beforeEach(() => {
  orgs.length = 0;
  apiKeysTable.length = 0;
  headerMap = new Map();
});

describe("withTenant — API key authentication", () => {
  it("resolves tenant context from a valid key in Authorization: Bearer header", async () => {
    orgs.push({ id: "org-A", hubId: "hub-A" });
    const key = "revops_validkey";
    apiKeysTable.push({ id: "key-1", orgId: "org-A", keyHash: hashApiKey(key), revokedAt: null });
    headerMap.set("authorization", `Bearer ${key}`);

    const ctx = await withTenant();

    expect(ctx).not.toBeInstanceOf(NextResponse);
    if (!(ctx instanceof NextResponse)) {
      expect(ctx.orgId).toBe("org-A");
      expect(ctx.role).toBe("viewer");
    }
  });

  it("resolves tenant context from a valid key in x-api-key header", async () => {
    orgs.push({ id: "org-B", hubId: "hub-B" });
    const key = "revops_anotherkey";
    apiKeysTable.push({ id: "key-2", orgId: "org-B", keyHash: hashApiKey(key), revokedAt: null });
    headerMap.set("x-api-key", key);

    const ctx = await withTenant();

    expect(ctx).not.toBeInstanceOf(NextResponse);
    if (!(ctx instanceof NextResponse)) {
      expect(ctx.orgId).toBe("org-B");
    }
  });

  it("rejects an invalid key with 401", async () => {
    headerMap.set("x-api-key", "revops_bogus");

    const ctx = await withTenant();

    expect(ctx).toBeInstanceOf(NextResponse);
    if (ctx instanceof NextResponse) {
      expect(ctx.status).toBe(401);
    }
  });

  it("rejects a revoked key with 401", async () => {
    orgs.push({ id: "org-C", hubId: "hub-C" });
    const key = "revops_revokedkey";
    apiKeysTable.push({ id: "key-3", orgId: "org-C", keyHash: hashApiKey(key), revokedAt: new Date() });
    headerMap.set("x-api-key", key);

    const ctx = await withTenant();

    expect(ctx).toBeInstanceOf(NextResponse);
    if (ctx instanceof NextResponse) {
      expect(ctx.status).toBe(401);
    }
  });

  it("falls through to session auth (401) when no key header is present", async () => {
    const ctx = await withTenant();

    expect(ctx).toBeInstanceOf(NextResponse);
    if (ctx instanceof NextResponse) {
      expect(ctx.status).toBe(401);
    }
  });
});
