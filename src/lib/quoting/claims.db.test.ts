// @vitest-environment node
/**
 * Build claims — one PENDING claim per (org, build key), FAILED takeover, and
 * expiry: a claim PENDING past STUCK_THRESHOLD_MINUTES is flagged stuck and can be released.
 *
 * Opt-in:
 *   TEST_DATABASE_URL=… npx vitest run src/lib/quoting/claims.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";

type Claims = typeof import("./claims");

describe.skipIf(!hasTestDb)("Quoting build claims", () => {
  let t: TestDatabase;
  let claims: Claims;
  let orgA: string;
  let orgB: string;
  let userA: string;
  let userB: string;

  const input = (buildKey: string, createdByUserId: string) => ({ buildKey, dealId: "d1", dealOwnerId: "hs-1", quoteId: null, createdByUserId });

  async function age(id: string, minutes: number) {
    await t.sql`UPDATE quoting_quote_builds SET created_at = created_at - make_interval(mins => ${minutes}) WHERE id = ${id}`;
  }

  beforeAll(async () => {
    t = await createTestDatabase("revops_quoting_claims");
    await bindAppDb(t.url);
    claims = await import("./claims");
    orgA = await seedOrg(t.sql);
    orgB = await seedOrg(t.sql);
    userA = await seedUser(t.sql, orgA);
    userB = await seedUser(t.sql, orgB);
  }, 60_000);

  afterAll(async () => {
    const { client } = await import("@/lib/db");
    await client.end({ timeout: 5 });
    await t?.drop();
  });

  it("claims a build key once; a second claim on the same key conflicts", async () => {
    const first = await claims.claimBuild(orgA, input("k1", userA));
    expect(first.status).toBe("claimed");
    const second = await claims.claimBuild(orgA, input("k1", userA));
    expect(second.status).toBe("conflict");
  });

  it("the same build key in another org is an independent claim", async () => {
    expect((await claims.claimBuild(orgB, input("k1", userB))).status).toBe("claimed");
  });

  it("a FAILED claim is taken over by the next claim on that key", async () => {
    const first = await claims.claimBuild(orgA, input("k2", userA));
    await claims.markBuildFailed(orgA, first.row.id, "boom");
    const retry = await claims.claimBuild(orgA, input("k2", userA));
    expect(retry.status).toBe("claimed");
    expect(retry.row.id).toBe(first.row.id);
    expect(retry.row.status).toBe("PENDING");
  });

  it("a fresh PENDING claim is not stuck and cannot be released", async () => {
    const c = await claims.claimBuild(orgA, input("k3", userA));
    expect((await claims.releaseClaim(orgA, c.row.id)).status).toBe("not_stuck");
    const listed = await claims.listClaims(orgA);
    expect(listed.claims.find((x) => x.id === c.row.id)?.stuck).toBe(false);
  });

  it("a claim PENDING past the threshold expires: listed stuck, released to FAILED, then reclaimable", async () => {
    const c = await claims.claimBuild(orgA, input("k4", userA));
    await age(c.row.id, claims.STUCK_THRESHOLD_MINUTES + 1);
    const listed = await claims.listClaims(orgA, { status: "PENDING" });
    expect(listed.claims.find((x) => x.id === c.row.id)?.stuck).toBe(true);
    expect(listed.stuckCount).toBeGreaterThanOrEqual(1);
    expect((await claims.releaseClaim(orgA, c.row.id)).status).toBe("released");
    expect((await claims.claimBuild(orgA, input("k4", userA))).status).toBe("claimed");
  });

  it("a build waiting on approval is never stuck, however old", async () => {
    const c = await claims.claimBuild(orgA, input("k5", userA));
    await t.sql`UPDATE quoting_quote_builds SET approval_state = 'PENDING_APPROVAL' WHERE id = ${c.row.id}`;
    await age(c.row.id, 60 * 24 * 3);
    expect((await claims.releaseClaim(orgA, c.row.id)).status).toBe("not_stuck");
  });

  describe("a FAILED takeover stays bound to the original deal and quote", () => {
    async function seedQuote(orgId: string, userId: string, dealId: string): Promise<string> {
      const [row] = await t.sql<{ id: string }[]>`
        INSERT INTO quoting_quotes (org_id, deal_id, created_by_user_id, name)
        VALUES (${orgId}, ${dealId}, ${userId}, 'Q') RETURNING id`;
      return row.id;
    }

    async function failedClaim(buildKey: string, dealId: string, quoteId: string | null) {
      const c = await claims.claimBuild(orgA, { buildKey, dealId, dealOwnerId: "hs-1", quoteId, createdByUserId: userA });
      expect(c.status).toBe("claimed");
      await claims.markBuildFailed(orgA, c.row.id, "boom");
      return c.row.id;
    }

    async function rowById(id: string) {
      const [row] = await t.sql<{ deal_id: string; quote_id: string | null; status: string; attach_error: string | null; created_by_user_id: string }[]>`
        SELECT deal_id, quote_id, status, attach_error, created_by_user_id FROM quoting_quote_builds WHERE id = ${id}`;
      return row;
    }

    it("rejects a takeover with a different dealId and leaves the row untouched", async () => {
      const qA1 = await seedQuote(orgA, userA, "d1");
      const qA2 = await seedQuote(orgA, userA, "d2");
      const id = await failedClaim("k488-deal", "d1", qA1);
      const retry = await claims.claimBuild(orgA, { buildKey: "k488-deal", dealId: "d2", dealOwnerId: "hs-2", quoteId: qA2, createdByUserId: userA });
      expect(retry.status).toBe("conflict");
      expect(retry.row.id).toBe(id);
      expect(await rowById(id)).toMatchObject({ deal_id: "d1", quote_id: qA1, status: "FAILED", attach_error: "boom" });
    });

    it("rejects a takeover with another deal's quote on the same dealId", async () => {
      const qA1 = await seedQuote(orgA, userA, "d1");
      const qOtherDeal = await seedQuote(orgA, userA, "d2");
      const id = await failedClaim("k488-quote-deal", "d1", qA1);
      const retry = await claims.claimBuild(orgA, { buildKey: "k488-quote-deal", dealId: "d1", dealOwnerId: "hs-1", quoteId: qOtherDeal, createdByUserId: userA });
      expect(retry.status).toBe("conflict");
      expect(await rowById(id)).toMatchObject({ deal_id: "d1", quote_id: qA1, status: "FAILED", attach_error: "boom" });
    });

    it("rejects a takeover with another org's quote", async () => {
      const qA1 = await seedQuote(orgA, userA, "d1");
      const qB1 = await seedQuote(orgB, userB, "d1");
      const id = await failedClaim("k488-quote-org", "d1", qA1);
      const retry = await claims.claimBuild(orgA, { buildKey: "k488-quote-org", dealId: "d1", dealOwnerId: "hs-1", quoteId: qB1, createdByUserId: userA });
      expect(retry.status).toBe("conflict");
      expect(await rowById(id)).toMatchObject({ deal_id: "d1", quote_id: qA1, status: "FAILED", attach_error: "boom" });
    });

    it("rejects a takeover when the recorded quote is not this org's, even with matching ids", async () => {
      const qB1 = await seedQuote(orgB, userB, "d1");
      const id = await failedClaim("k488-recorded-foreign", "d1", qB1);
      const retry = await claims.claimBuild(orgA, { buildKey: "k488-recorded-foreign", dealId: "d1", dealOwnerId: "hs-1", quoteId: qB1, createdByUserId: userA });
      expect(retry.status).toBe("conflict");
      expect(await rowById(id)).toMatchObject({ status: "FAILED", attach_error: "boom" });
    });

    it("rejects a takeover that would attach a quote to a claim recorded without one", async () => {
      const qA1 = await seedQuote(orgA, userA, "d1");
      const id = await failedClaim("k488-null-quote", "d1", null);
      const retry = await claims.claimBuild(orgA, { buildKey: "k488-null-quote", dealId: "d1", dealOwnerId: "hs-1", quoteId: qA1, createdByUserId: userA });
      expect(retry.status).toBe("conflict");
      expect(await rowById(id)).toMatchObject({ quote_id: null, status: "FAILED" });
    });

    it("still takes over when the deal and this org's quote match", async () => {
      const qA1 = await seedQuote(orgA, userA, "d1");
      const id = await failedClaim("k488-match", "d1", qA1);
      const retry = await claims.claimBuild(orgA, { buildKey: "k488-match", dealId: "d1", dealOwnerId: "hs-1", quoteId: qA1, createdByUserId: userA });
      expect(retry.status).toBe("claimed");
      expect(retry.row.id).toBe(id);
      expect(await rowById(id)).toMatchObject({ deal_id: "d1", quote_id: qA1, status: "PENDING", attach_error: null });
    });

    describe("a FAILED takeover never rewrites the build's identity", () => {
      const routeGuardRejects = (row: { dealId: string; quoteId: string | null }, dealId: string, quoteId: string | null) =>
        row.dealId !== dealId || row.quoteId !== quoteId;

      it("a different quote on the same key is a 409 with the original dealId, quoteId and createdByUserId", async () => {
        const otherUser = await seedUser(t.sql, orgA);
        const qA1 = await seedQuote(orgA, userA, "d1");
        const qA2 = await seedQuote(orgA, otherUser, "d2");
        const id = await failedClaim("k509-other-quote", "d1", qA1);
        const retry = await claims.claimBuild(orgA, { buildKey: "k509-other-quote", dealId: "d2", dealOwnerId: "hs-2", quoteId: qA2, createdByUserId: otherUser });
        expect(retry.status).toBe("conflict");
        expect(routeGuardRejects(retry.row, "d2", qA2)).toBe(true);
        expect(retry.row).toMatchObject({ dealId: "d1", quoteId: qA1, createdByUserId: userA, status: "FAILED" });
        expect(await rowById(id)).toMatchObject({ deal_id: "d1", quote_id: qA1, created_by_user_id: userA, status: "FAILED", attach_error: "boom" });
      });

      it("a same-quote takeover by another user keeps the original createdByUserId", async () => {
        const otherUser = await seedUser(t.sql, orgA);
        const qA1 = await seedQuote(orgA, userA, "d1");
        const id = await failedClaim("k509-same-quote", "d1", qA1);
        const retry = await claims.claimBuild(orgA, { buildKey: "k509-same-quote", dealId: "d1", dealOwnerId: "hs-1", quoteId: qA1, createdByUserId: otherUser });
        expect(retry.status).toBe("claimed");
        expect(routeGuardRejects(retry.row, "d1", qA1)).toBe(false);
        expect(retry.row).toMatchObject({ id, dealId: "d1", quoteId: qA1, createdByUserId: userA, status: "PENDING", attachError: null });
        expect(await rowById(id)).toMatchObject({ deal_id: "d1", quote_id: qA1, created_by_user_id: userA, status: "PENDING", attach_error: null });
      });
    });
  });

  it("another org cannot list or release a claim", async () => {
    const c = await claims.claimBuild(orgA, input("k6", userA));
    await age(c.row.id, claims.STUCK_THRESHOLD_MINUTES + 1);
    expect((await claims.listClaims(orgB)).claims.some((x) => x.id === c.row.id)).toBe(false);
    expect((await claims.releaseClaim(orgB, c.row.id)).status).toBe("not_found");
  });
});
