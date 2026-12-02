// @vitest-environment node
/**
 * Quoting approvals on Postgres: chain order, self-approval, the
 * content-hash lock, and approval notifications delivered through the
 * engine into the notifications table the bell reads. Two orgs, isolated.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/lib/quoting/approvals.db.test.ts
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";

// The exact query GET /api/notifications (the bell) runs, unfiltered.
const BELL_SQL = `
    SELECT n.id, n.title, n.message, n.type, n.source_type AS "sourceType",
           n.source_id AS "sourceId", n.read, n.read_at AS "readAt",
           n.entity_type AS "entityType", n.entity_id AS "entityId",
           n.severity, n.created_at AS "createdAt"
    FROM notifications n
    WHERE n.org_id = $1 AND (n.user_id = $2 OR n.user_id IS NULL)
    ORDER BY n.created_at DESC
    LIMIT $3 OFFSET $4`;

describe.skipIf(!hasTestDb)("quoting approvals", () => {
  let t: TestDatabase;
  let appDb: typeof import("@/lib/db");
  let approvals: typeof import("./approvals");
  let notif: typeof import("./notifications");
  let shared: typeof import("./approval-shared");
  let orgA: string, orgB: string;
  let rep: string, mgr1: string, mgr2: string, repB: string, mgrB: string;

  const HASH_A = "a".repeat(64);
  const HASH_B = "b".repeat(64);

  beforeAll(async () => {
    t = await createTestDatabase("revops_quoting_approvals");
    appDb = await bindAppDb(t.url);
    approvals = await import("./approvals");
    notif = await import("./notifications");
    shared = await import("./approval-shared");
    orgA = await seedOrg(t.sql, { name: "Approvals A" });
    orgB = await seedOrg(t.sql, { name: "Approvals B" });
    rep = await seedUser(t.sql, orgA, { role: "viewer" });
    mgr1 = await seedUser(t.sql, orgA, { role: "manager" });
    mgr2 = await seedUser(t.sql, orgA, { role: "manager" });
    repB = await seedUser(t.sql, orgB, { role: "viewer" });
    mgrB = await seedUser(t.sql, orgB, { role: "manager" });
  }, 120_000);

  afterAll(async () => {
    await appDb?.client?.end?.({ timeout: 5 }).catch(() => {});
    await t?.drop();
  });

  beforeEach(async () => {
    await t.sql`DELETE FROM notifications`;
    await t.sql`DELETE FROM notification_events`;
    await t.sql`DELETE FROM quoting_notification_log`;
    await t.sql`DELETE FROM quoting_approvals`;
    await t.sql`DELETE FROM quoting_quote_builds`;
    await t.sql`DELETE FROM quoting_settings`;
  });

  const settings = (orgId: string, chain: unknown[], extra: Record<string, unknown> = {}) =>
    t.sql`INSERT INTO quoting_settings (org_id, approval_chain, require_approval_always, stale_approval_hours)
      VALUES (${orgId}, ${t.sql.json(chain as never)}, true, ${(extra.staleHours as number) ?? 48})`;
  const build = async (orgId: string, owner: string, extra: { state?: string; validUntil?: string } = {}) => {
    const [row] = await t.sql<{ id: string }[]>`
      INSERT INTO quoting_quote_builds (org_id, build_key, deal_id, title, created_by_user_id, approval_state, valid_until)
      VALUES (${orgId}, ${`k-${Math.random()}`}, 'deal-1', 'Acme renewal', ${owner}, ${extra.state ?? "DRAFT"}, ${extra.validUntil ?? null})
      RETURNING id`;
    return row.id;
  };
  const bell = async (orgId: string, userId: string) =>
    (await appDb.client.unsafe(BELL_SQL, [orgId, userId, 20, 0])) as unknown as Array<{ sourceType: string; entityType: string; entityId: string; message: string }>;

  it("notifies the named approver through the bell query, org scoped", async () => {
    await settings(orgA, [{ approverUserId: mgr1 }]);
    await settings(orgB, [{ approverUserId: mgrB }]);
    const buildId = await build(orgA, rep);
    const res = await approvals.submitForApproval({ orgId: orgA, buildId, actorUserId: rep, contentHash: HASH_A });
    expect(res.ok).toBe(true);

    const rows = await bell(orgA, mgr1);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ sourceType: "quote_submitted", entityType: "quotes", entityId: buildId });
    expect(rows[0].message).toContain("Acme renewal");
    expect(await bell(orgA, mgr2)).toHaveLength(0);
    expect(await bell(orgA, rep)).toHaveLength(0);
    expect(await bell(orgB, mgrB)).toHaveLength(0);
  });

  it("resolves a manager-role step to every manager in the org only", async () => {
    await settings(orgA, [{ role: "manager" }]);
    await settings(orgB, [{ role: "manager" }]);
    const buildId = await build(orgA, rep);
    await approvals.submitForApproval({ orgId: orgA, buildId, actorUserId: rep, contentHash: HASH_A });
    expect(await bell(orgA, mgr1)).toHaveLength(1);
    expect(await bell(orgA, mgr2)).toHaveLength(1);
    expect(await bell(orgB, mgrB)).toHaveLength(0);
  });

  it("decides steps in chain order and locks the approved content hash", async () => {
    await settings(orgA, [{ approverUserId: mgr1 }, { approverUserId: mgr2 }]);
    const buildId = await build(orgA, rep);
    await approvals.submitForApproval({ orgId: orgA, buildId, actorUserId: rep, contentHash: HASH_A });

    const early = await approvals.decideApproval({ orgId: orgA, buildId, actorUserId: mgr2, actorRole: "manager", decision: "approve", contentHash: HASH_A });
    expect(early).toMatchObject({ ok: false, reason: "not_an_approver" });

    expect(await approvals.decideApproval({ orgId: orgA, buildId, actorUserId: mgr1, actorRole: "manager", decision: "approve", contentHash: HASH_A })).toMatchObject({ ok: true, approvalState: "PENDING_APPROVAL" });
    expect(await approvals.decideApproval({ orgId: orgA, buildId, actorUserId: mgr2, actorRole: "manager", decision: "approve", contentHash: HASH_A })).toMatchObject({ ok: true, approvalState: "APPROVED" });

    const state = await approvals.loadApprovalState(orgA, buildId);
    expect(state).toMatchObject({ approvalState: "APPROVED", approvedContentHash: HASH_A });
    expect(shared.assertExportAllowed({ contentHash: HASH_B, approvalRequired: true }, state)).toMatchObject({ allowed: false, reason: "content_changed_after_approval" });
    expect(shared.assertExportAllowed({ contentHash: HASH_A, approvalRequired: true }, state)).toEqual({ allowed: true });

    // The owner hears the chain cleared.
    expect((await bell(orgA, rep)).map((r) => r.sourceType)).toEqual(["quote_approved"]);
  });

  it("refuses an approval decided against content that changed since submit", async () => {
    await settings(orgA, [{ approverUserId: mgr1 }]);
    const buildId = await build(orgA, rep);
    await approvals.submitForApproval({ orgId: orgA, buildId, actorUserId: rep, contentHash: HASH_A });
    expect(await approvals.decideApproval({ orgId: orgA, buildId, actorUserId: mgr1, actorRole: "manager", decision: "approve", contentHash: HASH_B })).toMatchObject({ ok: false, reason: "content_changed_since_submit" });
  });

  it("refuses self-approval unless allowed, and never lets a rep approve", async () => {
    await settings(orgA, [{ role: "manager" }]);
    const buildId = await build(orgA, mgr1);
    await approvals.submitForApproval({ orgId: orgA, buildId, actorUserId: mgr1, contentHash: HASH_A });
    expect(await approvals.decideApproval({ orgId: orgA, buildId, actorUserId: rep, actorRole: "viewer", decision: "approve", contentHash: HASH_A })).toMatchObject({ ok: false, reason: "not_an_approver" });
    expect(await approvals.decideApproval({ orgId: orgA, buildId, actorUserId: mgr1, actorRole: "manager", decision: "approve", contentHash: HASH_A, allowSelfApproval: false })).toMatchObject({ ok: false, reason: "self_approval_not_allowed" });
    expect(await approvals.decideApproval({ orgId: orgA, buildId, actorUserId: mgr1, actorRole: "manager", decision: "approve", contentHash: HASH_A })).toMatchObject({ ok: true, approvalState: "APPROVED" });
    const [step] = await t.sql`SELECT self_approved FROM quoting_approvals WHERE build_id = ${buildId}`;
    expect(step.self_approved).toBe(true);
  });

  it("requires a reason to reject and notifies the owner", async () => {
    await settings(orgA, [{ approverUserId: mgr1 }, { approverUserId: mgr2 }]);
    const buildId = await build(orgA, rep);
    await approvals.submitForApproval({ orgId: orgA, buildId, actorUserId: rep, contentHash: HASH_A });
    expect(await approvals.decideApproval({ orgId: orgA, buildId, actorUserId: mgr1, actorRole: "manager", decision: "reject", contentHash: HASH_A })).toMatchObject({ ok: false, reason: "reason_required" });
    expect(await approvals.decideApproval({ orgId: orgA, buildId, actorUserId: mgr1, actorRole: "manager", decision: "reject", reason: "Discount too deep", contentHash: HASH_A })).toMatchObject({ ok: true, approvalState: "REJECTED" });
    const states = await t.sql`SELECT state FROM quoting_approvals WHERE build_id = ${buildId} ORDER BY step_order`;
    expect(states.map((s) => s.state)).toEqual(["REJECTED", "SKIPPED"]);
    const owner = await bell(orgA, rep);
    expect(owner[0]).toMatchObject({ sourceType: "quote_rejected" });
    expect(owner[0].message).toContain("Discount too deep");
  });

  it("cannot see or decide another org's build", async () => {
    await settings(orgA, [{ approverUserId: mgr1 }]);
    const buildId = await build(orgA, rep);
    await approvals.submitForApproval({ orgId: orgA, buildId, actorUserId: rep, contentHash: HASH_A });
    expect(await approvals.decideApproval({ orgId: orgB, buildId, actorUserId: mgrB, actorRole: "admin", decision: "approve", contentHash: HASH_A })).toMatchObject({ ok: false, reason: "not_found" });
    expect(await approvals.loadApprovalState(orgB, buildId)).toBeNull();
    expect(await approvals.submitForApproval({ orgId: orgB, buildId, actorUserId: repB, contentHash: HASH_A })).toMatchObject({ ok: false, reason: "not_found" });
  });

  it("raises stale-approval and expiry alerts once each, for the right user and org", async () => {
    await settings(orgA, [{ approverUserId: mgr1 }], { staleHours: 1 });
    const pending = await build(orgA, rep);
    await approvals.submitForApproval({ orgId: orgA, buildId: pending, actorUserId: rep, contentHash: HASH_A });
    await t.sql`UPDATE quoting_approvals SET created_at = now() - interval '3 hours' WHERE build_id = ${pending}`;
    const expired = await build(orgA, rep, { state: "EXPORTED", validUntil: "2026-11-01" });
    const now = new Date("2026-11-08T12:00:00Z");

    await notif.runComputedAlerts(orgA, mgr1);
    await notif.runComputedAlerts(orgA, mgr1);
    await notif.runComputedAlerts(orgA, rep, now);
    await notif.runComputedAlerts(orgA, rep, now);
    await notif.runComputedAlerts(orgB, mgrB);

    const mgrTypes = (await bell(orgA, mgr1)).map((r) => r.sourceType).sort();
    expect(mgrTypes).toEqual(["quote_stale_approval", "quote_submitted"]);
    const repRows = (await bell(orgA, rep)).filter((r) => r.sourceType === "quote_expired");
    expect(repRows).toHaveLength(1);
    expect(repRows[0].entityId).toBe(expired);
    expect(await bell(orgB, mgrB)).toHaveLength(0);
  });

  describe("build no longer pending at decide time", () => {
    afterEach(() => vi.restoreAllMocks());

    // decideApproval reads the build and steps, then claims in a transaction. Mutating the rows
    // inside the client.begin hook runs the change after those reads and before the claim, which
    // is the race window; it fires once so the real claim transaction then runs unchanged.
    const raceBeforeClaim = (mutate: () => Promise<unknown>) => {
      const realBegin = appDb.client.begin.bind(appDb.client) as (...a: unknown[]) => Promise<unknown>;
      let fired = false;
      vi.spyOn(appDb.client, "begin").mockImplementation((async (...a: unknown[]) => {
        if (!fired) {
          fired = true;
          await mutate();
        }
        return realBegin(...a);
      }) as never);
    };
    const decide = (orgId: string, buildId: string, actor: string) =>
      approvals.decideApproval({ orgId, buildId, actorUserId: actor, actorRole: "manager", decision: "approve", contentHash: HASH_A });
    const stepStates = async (buildId: string) =>
      (await t.sql`SELECT state, decided_by_user_id, decided_at, content_hash FROM quoting_approvals WHERE build_id = ${buildId} ORDER BY step_order`) as unknown as Array<{ state: string; decided_by_user_id: string | null; decided_at: Date | null; content_hash: string }>;
    const decisionNotifications = async () =>
      t.sql`SELECT id FROM notifications WHERE source_type IN ('quote_approved', 'quote_rejected')`;

    it("refuses a decision on a build withdrawn before decide", async () => {
      await settings(orgA, [{ approverUserId: mgr1 }]);
      const buildId = await build(orgA, rep);
      await approvals.submitForApproval({ orgId: orgA, buildId, actorUserId: rep, contentHash: HASH_A });
      await t.sql`UPDATE quoting_quote_builds SET approval_state = 'DRAFT' WHERE id = ${buildId}`;
      expect(await decide(orgA, buildId, mgr1)).toMatchObject({ ok: false, reason: "not_pending" });
      expect((await stepStates(buildId)).map((s) => s.state)).toEqual(["PENDING"]);
    });

    it("rolls back the step claim when the build is withdrawn between the read and the claim", async () => {
      await settings(orgA, [{ approverUserId: mgr1 }]);
      await settings(orgB, [{ approverUserId: mgrB }]);
      const buildId = await build(orgA, rep);
      const buildB = await build(orgB, repB);
      await approvals.submitForApproval({ orgId: orgA, buildId, actorUserId: rep, contentHash: HASH_A });
      await approvals.submitForApproval({ orgId: orgB, buildId: buildB, actorUserId: repB, contentHash: HASH_A });
      const orgBBefore = await stepStates(buildB);
      const notificationsBefore = (await t.sql`SELECT id FROM notifications`).length;

      raceBeforeClaim(() => t.sql`UPDATE quoting_quote_builds SET approval_state = 'DRAFT' WHERE id = ${buildId}`);
      expect(await decide(orgA, buildId, mgr1)).toEqual({ ok: false, reason: "already_decided" });

      const [step] = await stepStates(buildId);
      expect(step).toMatchObject({ state: "PENDING", decided_by_user_id: null, decided_at: null });
      expect((await t.sql`SELECT approval_state, approved_content_hash FROM quoting_quote_builds WHERE id = ${buildId}`)[0]).toMatchObject({ approval_state: "DRAFT", approved_content_hash: null });
      expect(await decisionNotifications()).toHaveLength(0);
      expect((await t.sql`SELECT id FROM notifications`).length).toBe(notificationsBefore);
      expect(await stepStates(buildB)).toEqual(orgBBefore);
      expect((await t.sql`SELECT approval_state FROM quoting_quote_builds WHERE id = ${buildB}`)[0].approval_state).toBe("PENDING_APPROVAL");
    });

    it("leaves a resubmitted build's new steps untouched when the resubmit lands between the read and the claim", async () => {
      await settings(orgA, [{ approverUserId: mgr1 }]);
      await settings(orgB, [{ approverUserId: mgrB }]);
      const buildId = await build(orgA, rep);
      const buildB = await build(orgB, repB);
      await approvals.submitForApproval({ orgId: orgA, buildId, actorUserId: rep, contentHash: HASH_A });
      await approvals.submitForApproval({ orgId: orgB, buildId: buildB, actorUserId: repB, contentHash: HASH_A });
      const orgBBefore = await stepStates(buildB);

      raceBeforeClaim(() => approvals.submitForApproval({ orgId: orgA, buildId, actorUserId: rep, contentHash: HASH_B }));
      expect(await decide(orgA, buildId, mgr1)).toEqual({ ok: false, reason: "already_decided" });

      const steps = await stepStates(buildId);
      expect(steps).toHaveLength(1);
      expect(steps[0]).toMatchObject({ state: "PENDING", decided_by_user_id: null, decided_at: null, content_hash: HASH_B });
      expect((await t.sql`SELECT approval_state, approved_content_hash FROM quoting_quote_builds WHERE id = ${buildId}`)[0]).toMatchObject({ approval_state: "PENDING_APPROVAL", approved_content_hash: null });
      expect(await decisionNotifications()).toHaveLength(0);
      expect(await stepStates(buildB)).toEqual(orgBBefore);
    });
  });
});
