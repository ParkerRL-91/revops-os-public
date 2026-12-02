import { describe, it, expect, vi, beforeEach } from "vitest";

type FakeOrg = {
  id: string;
  hubId: string;
  defaultUserType: string;
  hubspotGrantedScopes?: string[] | null;
};

type FakeUser = {
  id: string;
  orgId: string;
  email: string;
  role: string;
  userType: string;
};

const orgs: FakeOrg[] = [];
const usersTable: FakeUser[] = [];
let idCounter = 0;
const nextId = () => `id-${++idCounter}`;

vi.mock("@/lib/db", () => ({
  db: {
    query: {
      organizations: {
        findFirst: vi.fn(async ({ where }: { where: (org: FakeOrg) => boolean }) =>
          orgs.find((o) => where(o))
        ),
      },
      users: {
        findFirst: vi.fn(async ({ where }: { where: (u: FakeUser) => boolean }) =>
          usersTable.find((u) => where(u))
        ),
      },
    },
    insert: vi.fn((table: { _name: string }) => ({
      values: (vals: Record<string, unknown>) => ({
        returning: async () => {
          if (table._name === "organizations") {
            const org: FakeOrg = {
              id: nextId(),
              hubId: vals.hubId as string,
              defaultUserType: (vals.defaultUserType as string | undefined) ?? "revops",
              hubspotGrantedScopes: (vals.hubspotGrantedScopes as string[] | null | undefined) ?? null,
            };
            orgs.push(org);
            return [org];
          }
          const user: FakeUser = {
            id: nextId(),
            orgId: vals.orgId as string,
            email: vals.email as string,
            role: vals.role as string,
            userType: vals.userType as string,
          };
          usersTable.push(user);
          return [user];
        },
      }),
    })),
    update: vi.fn((table: { _name: string }) => ({
      set: (vals: Record<string, unknown>) => ({
        where: async (pred: (row: Record<string, unknown>) => boolean) => {
          if (table._name !== "organizations") return;
          for (const o of orgs) if (pred(o as unknown as Record<string, unknown>)) Object.assign(o, vals);
        },
      }),
    })),
  },
}));

vi.mock("@/lib/db/schema", () => ({
  organizations: { _name: "organizations", id: "id", hubId: "hubId" },
  users: { _name: "users", id: "id", orgId: "orgId", email: "email" },
}));

vi.mock("drizzle-orm", () => ({
  eq: (field: string, value: unknown) => (row: Record<string, unknown>) => row[mapField(field)] === value,
  and: (...fns: Array<(row: Record<string, unknown>) => boolean>) => (row: Record<string, unknown>) =>
    fns.every((fn) => fn(row)),
}));

// Drizzle column refs are opaque objects in the real schema; our schema mock
// returns the field name string itself for `eq`/`and` predicates to use as the row key.
function mapField(field: unknown): string {
  return field as string;
}

vi.mock("@/lib/crypto", () => ({
  encrypt: (v: string) => `encrypted:${v}`,
}));

vi.mock("@/lib/recipes/defaults", () => ({
  createDefaultRecipes: vi.fn(async () => []),
  createDefaultReports: vi.fn(async () => undefined),
}));

vi.mock("@/lib/env", () => ({
  env: { NODE_ENV: "test" },
}));

vi.mock("./hubspot-provider", () => ({
  default: vi.fn(),
}));

vi.mock("./credentials", () => ({
  getHubSpotCredentials: vi.fn(async () => null),
}));

vi.mock("next-auth", () => ({
  default: vi.fn((config: unknown) => ({
    handlers: {},
    auth: vi.fn(),
    signIn: vi.fn(),
    signOut: vi.fn(),
    config,
  })),
}));

const { callbacks } = await import("./index");

function makeAccount() {
  return {
    provider: "hubspot",
    providerAccountId: "hubspot-account",
    type: "oauth" as const,
    access_token: "access-token",
    refresh_token: "refresh-token",
    expires_at: Math.floor(Date.now() / 1000) + 3600,
  };
}

beforeEach(() => {
  orgs.length = 0;
  usersTable.length = 0;
  idCounter = 0;
});

describe("auth jwt callback — cross-org user identity", () => {
  it("does not attach Org A's admin role to a session for Org B with the same email", async () => {
    const account = makeAccount();

    const tokenA = {} as Record<string, unknown>;
    await callbacks.jwt({
      token: tokenA,
      account,
      profile: { email: "alice@example.com", name: "Alice", hub_id: "111" },
    });
    expect(tokenA.role).toBe("admin");
    const orgAId = tokenA.orgId;

    const tokenB = {} as Record<string, unknown>;
    await callbacks.jwt({
      token: tokenB,
      account,
      profile: { email: "alice@example.com", name: "Alice", hub_id: "222" },
    });

    expect(tokenB.orgId).not.toBe(orgAId);
    expect(tokenB.role).toBe("admin");
    expect(tokenB.sub).not.toBe(tokenA.sub);
  });

  it("resolves the correct existing user/role on repeat login within the same org", async () => {
    const account = makeAccount();

    const tokenFirst = {} as Record<string, unknown>;
    await callbacks.jwt({
      token: tokenFirst,
      account,
      profile: { email: "bob@example.com", name: "Bob", hub_id: "333" },
    });
    expect(tokenFirst.role).toBe("admin");

    const tokenRepeat = {} as Record<string, unknown>;
    await callbacks.jwt({
      token: tokenRepeat,
      account,
      profile: { email: "bob@example.com", name: "Bob", hub_id: "333" },
    });

    expect(tokenRepeat.sub).toBe(tokenFirst.sub);
    expect(tokenRepeat.orgId).toBe(tokenFirst.orgId);
    expect(tokenRepeat.role).toBe("admin");
  });
});

describe("auth jwt callback — new user type", () => {
  async function signIn(email: string, hubId: string) {
    const token = {} as Record<string, unknown>;
    await callbacks.jwt({
      token,
      account: makeAccount(),
      profile: { email, name: email, hub_id: hubId },
    });
    return usersTable.find((u) => u.id === token.sub);
  }

  it("gives a user in a new org the revops default", async () => {
    const user = await signIn("admin@example.com", "444");
    expect(user?.userType).toBe("revops");
  });

  it("gives a first-time user in an existing org that org's default type", async () => {
    await signIn("admin@example.com", "555");
    orgs.find((o) => o.hubId === "555")!.defaultUserType = "finance";
    const user = await signIn("cfo@example.com", "555");
    expect(user?.userType).toBe("finance");
  });

  it("falls back to revops when the org default is not a known type", async () => {
    await signIn("admin@example.com", "666");
    orgs.find((o) => o.hubId === "666")!.defaultUserType = "wizard";
    const user = await signIn("new@example.com", "666");
    expect(user?.userType).toBe("revops");
  });
});

describe("auth jwt callback — granted HubSpot scopes", () => {
  async function login(hubId: string, scopes?: unknown) {
    const token = {} as Record<string, unknown>;
    await callbacks.jwt({
      token,
      account: makeAccount(),
      profile: { email: `u@${hubId}.com`, name: "U", hub_id: hubId, scopes },
    });
    return orgs.find((o) => o.id === token.orgId);
  }

  it("stores the granted scopes on a new org", async () => {
    const org = await login("501", ["oauth", "files"]);
    expect(org?.hubspotGrantedScopes).toEqual(["files", "oauth"]);
  });

  it("updates only the logging-in org's scopes on re-login", async () => {
    await login("601", ["oauth"]);
    await login("602", ["oauth", "files"]);
    const a = await login("601", ["oauth", "crm.objects.quotes.write"]);
    expect(a?.hubspotGrantedScopes).toEqual(["crm.objects.quotes.write", "oauth"]);
    expect(orgs.find((o) => o.hubId === "602")?.hubspotGrantedScopes).toEqual(["files", "oauth"]);
  });

  it("does not wipe stored scopes when the profile carries none", async () => {
    await login("701", ["oauth", "files"]);
    const org = await login("701");
    expect(org?.hubspotGrantedScopes).toEqual(["files", "oauth"]);
  });
});
