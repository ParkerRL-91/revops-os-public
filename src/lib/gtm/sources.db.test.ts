// @vitest-environment node
/**
 * Connecting an Apollo source against a real database. Apollo itself is replaced by an injected
 * verifier: these tests must never reach the network (src/test/setup.ts blocks fetch anyway).
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/lib/gtm/sources.db.test.ts
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, type TestDatabase } from "@/test/test-db";

type Sources = typeof import("./sources");
type AppDb = typeof import("@/lib/db");

const KEY = "apollo-test-key-123";
const accept = async () => ({ ok: true as const, capabilities: { searchCompanies: true } as never });
const reject = async () => ({ ok: false as const, reason: "Apollo rejected the API key. Check the key on the sources page; it may have been rotated." });
const unreachable = async () => ({ ok: false as const, reason: "Apollo could not be reached: Apollo request failed: ECONNRESET" });

describe.skipIf(!hasTestDb)("connecting an Apollo source", () => {
  let t: TestDatabase;
  let appDb: AppDb;
  let sources: Sources;
  let orgId: string;
  let otherOrgId: string;

  beforeAll(async () => {
    t = await createTestDatabase("revops_gtm_sources");
    appDb = await bindAppDb(t.url);
    sources = await import("./sources");
    orgId = await seedOrg(t.sql);
    otherOrgId = await seedOrg(t.sql);
  }, 120_000);

  afterAll(async () => {
    await appDb?.client.end({ timeout: 5 });
    await t?.drop();
  });

  beforeEach(async () => {
    await t.sql`DELETE FROM gtm_sources`;
  });

  const row = async (org = orgId) =>
    (await t.sql`SELECT status, status_reason, credentials_encrypted FROM gtm_sources WHERE org_id = ${org} AND provider = 'apollo'`)[0];

  it("stores an accepted key encrypted, never in plain text", async () => {
    const result = await sources.connectApolloSource(orgId, `  ${KEY}  `, { verifyKey: accept });
    expect(result).toEqual({ status: "ok", reason: null });
    const r = await row();
    expect(r.status).toBe("ok");
    expect(r.credentials_encrypted).toBeTruthy();
    expect(r.credentials_encrypted).not.toContain(KEY);
    const { decrypt } = await import("@/lib/crypto");
    expect(decrypt(r.credentials_encrypted)).toBe(KEY);
  });

  it("keeps no credential when Apollo rejects the key, and says why", async () => {
    const result = await sources.connectApolloSource(orgId, KEY, { verifyKey: reject });
    expect(result.status).toBe("invalid_key");
    const r = await row();
    expect(r.credentials_encrypted).toBeNull();
    expect(r.status_reason).toMatch(/rejected the API key/);
  });

  it("distinguishes Apollo being unreachable from a bad key", async () => {
    expect((await sources.connectApolloSource(orgId, KEY, { verifyKey: unreachable })).status).toBe("error");
    expect((await row()).credentials_encrypted).toBeNull();
  });

  it("replacing a good key with a rejected one removes the stored key", async () => {
    await sources.connectApolloSource(orgId, KEY, { verifyKey: accept });
    await sources.connectApolloSource(orgId, "rotated-key", { verifyKey: reject });
    const all = await t.sql`SELECT credentials_encrypted FROM gtm_sources WHERE org_id = ${orgId}`;
    expect(all).toHaveLength(1);
    expect(all[0].credentials_encrypted).toBeNull();
  });

  it("refuses an empty key without calling Apollo", async () => {
    let called = false;
    await expect(
      sources.connectApolloSource(orgId, "   ", { verifyKey: async () => { called = true; return accept(); } })
    ).rejects.toThrow(/required/);
    expect(called).toBe(false);
  });

  describe("through the real Apollo adapter (fetch stubbed, never the network)", () => {
    afterEach(() => vi.unstubAllGlobals());
    const respond = (status: number, body: unknown) =>
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })));

    it("maps Apollo's 401 to invalid_key", async () => {
      respond(401, { error: "Invalid access credentials." });
      expect((await sources.connectApolloSource(orgId, KEY)).status).toBe("invalid_key");
    });

    it("maps Apollo's real bad-key answer (200 with is_logged_in false, seen live) to invalid_key", async () => {
      respond(200, { is_logged_in: false });
      expect((await sources.connectApolloSource(orgId, KEY)).status).toBe("invalid_key");
      expect((await row()).credentials_encrypted).toBeNull();
    });

    it("maps a healthy response to ok and calls only the free health endpoint", async () => {
      respond(200, { is_logged_in: true });
      expect((await sources.connectApolloSource(orgId, KEY)).status).toBe("ok");
      const calls = (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]));
      expect(calls.every((u) => u.includes("/api/v1/auth/health"))).toBe(true);
    });
  });

  it("disconnects only this org's source", async () => {
    await sources.connectApolloSource(orgId, KEY, { verifyKey: accept });
    await sources.connectApolloSource(otherOrgId, KEY, { verifyKey: accept });
    expect(await sources.disconnectApolloSource(orgId)).toBe(true);
    expect(await row()).toBeUndefined();
    expect((await row(otherOrgId)).status).toBe("ok");
    expect(await sources.disconnectApolloSource(orgId)).toBe(false);
  });
});
