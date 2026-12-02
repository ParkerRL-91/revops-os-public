// @vitest-environment node
/**
 * Two-org isolation for the quoting tables whose unique or secondary indexes do not lead with
 * org_id. Both orgs hold the SAME HubSpot deal id and the same section key; every
 * service-level read and mutation run as org A must never return or change org B rows. The
 * EXPLAIN checks pin the plans of the hot queries against a seeded table.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/lib/quoting/org-scoping.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";

const DEAL = "SHARED-DEAL-1";
const HASH = "a".repeat(64);

describe.skipIf(!hasTestDb)("quoting org scoping on index-sensitive tables", () => {
  let t: TestDatabase;
  let appDb: typeof import("@/lib/db");
  let ov: typeof import("./overrides");
  let pricing: typeof import("./pricing");
  let approvals: typeof import("./approvals");
  let notif: typeof import("./notifications");
  let exp: typeof import("./pdf/export");
  let retention: typeof import("./pdf/retention");
  let teams: typeof import("./teams");
  let content: typeof import("./content");
  let sections: typeof import("./sections");
  let routeSupport: typeof import("./route-support");

  interface Seed {
    orgId: string;
    userId: string;
    approverId: string;
    buildId: string;
    quoteId: string;
    approvalId: string;
    pdfId: string;
    versionId: string;
    teamId: string;
    templateId: string;
    overrideId: string;
  }
  let A: Seed, B: Seed;

  async function seed(orgId: string): Promise<Seed> {
    const userId = await seedUser(t.sql, orgId, { role: "viewer" });
    const approverId = await seedUser(t.sql, orgId, { role: "manager" });
    const [quote] = await t.sql<{ id: string }[]>`
      INSERT INTO quoting_quotes (org_id, deal_id, created_by_user_id, name, is_primary)
      VALUES (${orgId}, ${DEAL}, ${userId}, 'Q', true) RETURNING id`;
    const [build] = await t.sql<{ id: string }[]>`
      INSERT INTO quoting_quote_builds (org_id, build_key, deal_id, quote_id, title, created_by_user_id, approval_state)
      VALUES (${orgId}, ${`k-${Math.random()}`}, ${DEAL}, ${quote.id}, 'Acme', ${userId}, 'PENDING_APPROVAL') RETURNING id`;
    const [approval] = await t.sql<{ id: string }[]>`
      INSERT INTO quoting_approvals (org_id, build_id, step_order, approver_user_id, content_hash)
      VALUES (${orgId}, ${build.id}, 0, ${approverId}, ${HASH}) RETURNING id`;
    const [pdf] = await t.sql<{ id: string }[]>`
      INSERT INTO quoting_pdf_documents (org_id, build_id, quote_id, version, bytes, sha256, size_bytes, retain_until)
      VALUES (${orgId}, ${build.id}, ${quote.id}, 1, ${Buffer.from("pdf")}, ${HASH}, 3, now() - interval '1 day') RETURNING id`;
    const [version] = await t.sql<{ id: string }[]>`
      INSERT INTO quoting_export_versions (org_id, deal_id, quote_id, lineage_key, version, build_id, pdf_id, exported_by_user_id)
      VALUES (${orgId}, ${DEAL}, ${quote.id}, ${`lin-${DEAL}`}, 1, ${build.id}, ${pdf.id}, ${userId}) RETURNING id`;
    await t.sql`INSERT INTO quoting_notification_log (org_id, user_id, build_id, type) VALUES (${orgId}, ${approverId}, ${build.id}, 'SUBMITTED')`;
    const [team] = await t.sql<{ id: string }[]>`INSERT INTO quoting_teams (org_id, name) VALUES (${orgId}, 'Sales') RETURNING id`;
    await t.sql`INSERT INTO quoting_team_members (org_id, team_id, user_id) VALUES (${orgId}, ${team.id}, ${userId})`;
    const [tmpl] = await t.sql<{ id: string }[]>`
      INSERT INTO quoting_templates (org_id, name, column_config, header_config)
      VALUES (${orgId}, 'Standard', ${t.sql.json({})}, ${t.sql.json({})}) RETURNING id`;
    await t.sql`INSERT INTO quoting_template_sections (org_id, template_id, section_key, sort_order, mandatory) VALUES (${orgId}, ${tmpl.id}, 'scoping-only', 0, true)`;
    const [override] = await t.sql<{ id: string }[]>`
      INSERT INTO quoting_price_overrides (org_id, deal_id, line_item_id, sku, override_price, currency, reason, created_by_user_id)
      VALUES (${orgId}, ${DEAL}, 'L1', 'Seat-1', 700, 'USD', 'negotiated', ${userId}) RETURNING id`;
    return {
      orgId, userId, approverId, buildId: build.id, quoteId: quote.id, approvalId: approval.id, pdfId: pdf.id,
      versionId: version.id, teamId: team.id, templateId: tmpl.id, overrideId: override.id,
    };
  }

  const TABLES = [
    "quoting_price_overrides", "quoting_approvals", "quoting_export_versions", "quoting_notification_log",
    "quoting_team_members", "quoting_template_sections", "quoting_pdf_documents", "quoting_teams", "quoting_templates",
  ] as const;
  const snapshot = async (orgId: string) =>
    JSON.stringify(
      await Promise.all(TABLES.map((tb) => t.sql.unsafe(`SELECT * FROM ${tb} WHERE org_id = $1 ORDER BY id`, [orgId]))),
    );

  beforeAll(async () => {
    t = await createTestDatabase("revops_quoting_scoping");
    appDb = await bindAppDb(t.url);
    ov = await import("./overrides");
    pricing = await import("./pricing");
    approvals = await import("./approvals");
    notif = await import("./notifications");
    exp = await import("./pdf/export");
    retention = await import("./pdf/retention");
    teams = await import("./teams");
    content = await import("./content");
    sections = await import("./sections");
    routeSupport = await import("./route-support");
    const orgA = await seedOrg(t.sql, { name: "Scoping A" });
    const orgB = await seedOrg(t.sql, { name: "Scoping B" });
    A = await seed(orgA);
    B = await seed(orgB);
    const { writeValidatedConfigSection: write } = await import("@/lib/config/write-section");
    for (const s of [A, B]) {
      const ctx = { orgId: s.orgId, userId: s.approverId, hubId: "hub", role: "admin" as const, ownerHubspotId: null };
      expect((await write({ ctx, key: "modules", partial: { enabled: { revops: true, gtm: false, quoting: true }, quotingPricing: true } })).ok).toBe(true);
    }
    for (const s of [A, B]) {
      await t.sql`INSERT INTO quoting_settings (org_id, approval_chain) VALUES (${s.orgId}, ${t.sql.json([{ approverUserId: s.approverId }])})
        ON CONFLICT (org_id) DO UPDATE SET approval_chain = EXCLUDED.approval_chain`;
    }
  }, 180_000);

  afterAll(async () => {
    await appDb?.client?.end?.({ timeout: 5 }).catch(() => {});
    await t?.drop();
  });

  it("price overrides: reads return only the caller's rows for the shared deal id", async () => {
    const rows = await pricing.loadPinningOverrides(A.orgId, DEAL);
    expect(rows.map((r) => r.id)).toEqual([A.overrideId]);
  });

  it("price overrides: org A cannot decide or expire org B's override on the same deal", async () => {
    const before = await snapshot(B.orgId);
    const decided = await ov.decidePriceOverride({ orgId: A.orgId, overrideId: B.overrideId, actorUserId: A.approverId, actorRole: "admin", decision: "approve" });
    expect(decided).toEqual({ ok: false, reason: "not_found" });
    expect(await ov.expireOverridesForDeal(A.orgId, DEAL)).toBe(1);
    expect(await snapshot(B.orgId)).toBe(before);
    const [bRow] = await t.sql`SELECT status FROM quoting_price_overrides WHERE id = ${B.overrideId}`;
    expect(bRow.status).toBe("PENDING");
  });

  it("approvals: org A cannot read, submit or decide org B's build and steps", async () => {
    const before = await snapshot(B.orgId);
    expect(await approvals.loadSteps(A.orgId, B.buildId)).toEqual([]);
    expect(await approvals.loadApprovalState(A.orgId, B.buildId)).toBeNull();
    expect(await approvals.submitForApproval({ orgId: A.orgId, buildId: B.buildId, actorUserId: A.userId, contentHash: HASH })).toEqual({ ok: false, reason: "not_found" });
    const decided = await approvals.decideApproval({
      orgId: A.orgId, buildId: B.buildId, actorUserId: A.approverId, actorRole: "manager", decision: "approve", contentHash: HASH,
    });
    expect(decided).toEqual({ ok: false, reason: "not_found" });
    expect(await snapshot(B.orgId)).toBe(before);
    const [build] = await t.sql`SELECT approval_state FROM quoting_quote_builds WHERE id = ${B.buildId}`;
    expect(build.approval_state).toBe("PENDING_APPROVAL");
  });

  it("approvals: org A's own submit for the shared deal leaves org B's steps untouched", async () => {
    const before = await snapshot(B.orgId);
    const res = await approvals.submitForApproval({ orgId: A.orgId, buildId: A.buildId, actorUserId: A.userId, contentHash: HASH });
    expect(res.ok).toBe(true);
    expect(await snapshot(B.orgId)).toBe(before);
    expect((await approvals.loadSteps(A.orgId, A.buildId)).every((s) => s.id !== B.approvalId)).toBe(true);
  });

  it("export versions: lists, downloads and lookups never cross orgs for the shared deal id", async () => {
    const list = await exp.listExportVersions(A.orgId, { dealId: DEAL });
    expect(list.map((v) => v.id)).toEqual([A.versionId]);
    expect(await exp.getExportPdf(A.orgId, B.versionId)).toBeNull();
    expect(await routeSupport.findVersionQuoteId(A.orgId, B.versionId)).toBeNull();
    expect(await routeSupport.findVersionQuoteId(A.orgId, A.versionId)).toBe(A.quoteId);
  });

  it("export versions: the retention sweep for org A never purges org B's documents", async () => {
    const before = await snapshot(B.orgId);
    const sweep = await retention.retentionSweep(A.orgId);
    expect(sweep.purged).toBe(0);
    expect(await snapshot(B.orgId)).toBe(before);
  });

  it("notification log: alerts for org A never log or address org B users or builds", async () => {
    const before = await snapshot(B.orgId);
    await notif.runComputedAlerts(A.orgId, B.approverId);
    await notif.notifySubmitted({ orgId: A.orgId, buildId: B.buildId, approverIds: [B.approverId], actorUserId: A.userId, actorLabel: "A rep", quoteTitle: "Acme" });
    expect(await snapshot(B.orgId)).toBe(before);
    const leaked = await t.sql`SELECT 1 FROM quoting_notification_log WHERE org_id = ${A.orgId} AND user_id = ${B.approverId}`;
    expect(leaked).toHaveLength(0);
  });

  it("team members: org A cannot list, update, delete or resolve org B's teams and members", async () => {
    const before = await snapshot(B.orgId);
    const listed = await teams.listTeams(A.orgId);
    expect(listed.map((x) => x.id)).toEqual([A.teamId]);
    expect(listed[0].members.map((m) => m.id)).toEqual([A.userId]);
    expect(await teams.updateTeam(A.orgId, B.teamId, { name: "Hijacked", memberIds: [A.userId] })).toBe("not_found");
    expect(await teams.updateTeam(A.orgId, A.teamId, { name: "Sales", memberIds: [B.userId] })).toBe("invalid_members");
    expect(await teams.deleteTeam(A.orgId, B.teamId)).toBe(false);
    expect(await teams.teammateOwnerIds(A.orgId, B.userId)).toEqual([]);
    expect(await snapshot(B.orgId)).toBe(before);
  });

  it("template sections: org A cannot read, rewrite or delete org B's template or its mandatory sections", async () => {
    const before = await snapshot(B.orgId);
    const ids = (await content.listTemplates(A.orgId)).map((x) => x.id);
    expect(ids).toContain(A.templateId);
    expect(ids).not.toContain(B.templateId);
    expect(await content.getTemplate(A.orgId, B.templateId)).toBeNull();
    const input = { name: "X", description: null, active: true, columnConfig: {}, headerConfig: {}, styleConfig: {}, sections: [] } as never;
    expect(await content.updateTemplate(A.orgId, B.templateId, input)).toBeNull();
    expect(await content.setDefaultTemplate(A.orgId, B.templateId)).toBe(false);
    expect(await content.deleteTemplate(A.orgId, B.templateId)).toBe(false);
    expect(await snapshot(B.orgId)).toBe(before);

    await t.sql`DELETE FROM quoting_template_sections WHERE org_id = ${A.orgId}`;
    expect(await sections.mandatoryBlockMessage(A.orgId, "scoping-only")).toBeNull();
    expect(await sections.mandatoryBlockMessage(B.orgId, "scoping-only")).toContain("Standard");
  });

  describe("EXPLAIN on the hot org-scoped queries", () => {
    const explain = async (sqlText: string, params: unknown[]) => {
      await t.sql.begin(async (tx) => {
        await tx.unsafe("SET LOCAL enable_seqscan = off");
        const plan = (await tx.unsafe(`EXPLAIN ${sqlText}`, params as never[])).map((r) => String(r["QUERY PLAN"])).join("\n");
        expect(plan).toMatch(/Index/);
        expect(plan).not.toMatch(/Seq Scan/);
        return plan;
      });
    };

    it("each hot query is servable from an index with seqscan disabled", async () => {
      await explain(`SELECT * FROM quoting_price_overrides WHERE org_id = $1 AND deal_id = $2 AND status IN ('PENDING','APPROVED')`, [A.orgId, DEAL]);
      await explain(`SELECT * FROM quoting_approvals WHERE org_id = $1 AND build_id = $2 ORDER BY step_order`, [A.orgId, A.buildId]);
      await explain(`SELECT * FROM quoting_export_versions WHERE org_id = $1 AND quote_id = $2 ORDER BY version DESC`, [A.orgId, A.quoteId]);
      await explain(`SELECT * FROM quoting_notification_log WHERE org_id = $1 AND user_id = $2`, [A.orgId, A.approverId]);
      await explain(`SELECT * FROM quoting_team_members WHERE org_id = $1 AND user_id = $2`, [A.orgId, A.userId]);
      await explain(`SELECT * FROM quoting_template_sections WHERE org_id = $1 AND template_id = $2 ORDER BY sort_order`, [A.orgId, A.templateId]);
    });
  });
});
