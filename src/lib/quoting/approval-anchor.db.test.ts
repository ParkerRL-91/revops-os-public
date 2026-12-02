// @vitest-environment node
/**
 * The rejection section anchor and the notification entity ids the bell links from.
 * Two orgs, isolated.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/lib/quoting/approval-anchor.db.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";

const HASH = "a".repeat(64);
const SECTIONS = ["Pricing terms", "Scope of services"];

describe.skipIf(!hasTestDb)("quoting approval section anchor", () => {
  let t: TestDatabase;
  let appDb: typeof import("@/lib/db");
  let approvals: typeof import("./approvals");
  let orgA: string, orgB: string;
  let rep: string, mgr: string, repB: string, mgrB: string;

  beforeAll(async () => {
    t = await createTestDatabase("revops_quoting_anchor");
    appDb = await bindAppDb(t.url);
    approvals = await import("./approvals");
    orgA = await seedOrg(t.sql, { name: "Anchor A" });
    orgB = await seedOrg(t.sql, { name: "Anchor B" });
    rep = await seedUser(t.sql, orgA, { role: "viewer" });
    mgr = await seedUser(t.sql, orgA, { role: "manager" });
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
    await t.sql`DELETE FROM quoting_quotes`;
    await t.sql`DELETE FROM quoting_settings`;
  });

  const submitted = async (orgId: string, owner: string, approver: string) => {
    await t.sql`INSERT INTO quoting_settings (org_id, approval_chain, require_approval_always)
      VALUES (${orgId}, ${t.sql.json([{ approverUserId: approver }] as never)}, true)`;
    const [quote] = await t.sql<{ id: string }[]>`
      INSERT INTO quoting_quotes (org_id, deal_id, created_by_user_id, name) VALUES (${orgId}, '555', ${owner}, 'Acme quote') RETURNING id`;
    const [row] = await t.sql<{ id: string }[]>`
      INSERT INTO quoting_quote_builds (org_id, build_key, deal_id, quote_id, title, created_by_user_id, approval_state)
      VALUES (${orgId}, ${`k-${Math.random()}`}, '555', ${quote.id}, 'Acme renewal', ${owner}, 'DRAFT') RETURNING id`;
    await approvals.submitForApproval({ orgId, buildId: row.id, actorUserId: owner, contentHash: HASH });
    return { buildId: row.id, quoteId: quote.id };
  };
  const anchorOf = async (buildId: string) => (await t.sql`SELECT section_anchor FROM quoting_approvals WHERE build_id = ${buildId}`)[0].section_anchor;
  const reject = (orgId: string, buildId: string, actor: string, sectionAnchor?: string) =>
    approvals.decideApproval({ orgId, buildId, actorUserId: actor, actorRole: "manager", decision: "reject", reason: "Too deep", contentHash: HASH, sectionAnchor, sectionNames: SECTIONS });

  it("stores an anchor that names a section of the reviewed quote", async () => {
    const { buildId } = await submitted(orgA, rep, mgr);
    expect(await reject(orgA, buildId, mgr, "Pricing terms")).toMatchObject({ ok: true, approvalState: "REJECTED" });
    expect(await anchorOf(buildId)).toBe("Pricing terms");
  });

  it("refuses an anchor that is not a section of the quote and leaves the step pending", async () => {
    const { buildId } = await submitted(orgA, rep, mgr);
    expect(await reject(orgA, buildId, mgr, "Not a section")).toMatchObject({ ok: false, reason: "unknown_section" });
    expect(await anchorOf(buildId)).toBeNull();
    const [row] = await t.sql`SELECT approval_state FROM quoting_quote_builds WHERE id = ${buildId}`;
    expect(row.approval_state).toBe("PENDING_APPROVAL");
  });

  it("stores no anchor when none is given", async () => {
    const { buildId } = await submitted(orgA, rep, mgr);
    expect(await reject(orgA, buildId, mgr)).toMatchObject({ ok: true });
    expect(await anchorOf(buildId)).toBeNull();
  });

  it("cannot anchor a decision on another org's build", async () => {
    const { buildId } = await submitted(orgA, rep, mgr);
    expect(await reject(orgB, buildId, mgrB, "Pricing terms")).toMatchObject({ ok: false, reason: "not_found" });
    expect(await anchorOf(buildId)).toBeNull();
    void repB;
  });

  it("addresses approved and rejected notifications to the builder ids the bell links from", async () => {
    const { buildId, quoteId } = await submitted(orgA, rep, mgr);
    await reject(orgA, buildId, mgr, "Pricing terms");
    const rows = await t.sql`SELECT entity_id, source_type FROM notifications WHERE org_id = ${orgA} AND user_id = ${rep}`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source_type: "quote_rejected", entity_id: `555:${quoteId}` });
    const submittedRows = await t.sql`SELECT entity_id FROM notifications WHERE org_id = ${orgA} AND user_id = ${mgr}`;
    expect(submittedRows[0].entity_id).toBe(buildId);
  });
});
