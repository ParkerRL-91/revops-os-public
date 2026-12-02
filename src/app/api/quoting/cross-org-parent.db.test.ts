// @vitest-environment node
/// <reference types="vite/client" />
/**
 * Every /api/quoting route that takes a parent id, sent another org's id.
 *
 * Quoting child tables reference their parents with single-column FKs, so Postgres accepts a
 * child row pointing at another org's parent. Each route must look the parent up by
 * (org_id, id) itself. Here an org A admin sends org B's ids to every parent-taking route: the
 * route answers 404 (or a 400 validation error for a foreign id inside a body list), and no row
 * in either org changes, audit_log included.
 *
 * Opt-in:
 *   TEST_DATABASE_URL=... npx vitest run src/app/api/quoting/cross-org-parent.db.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";
import type { TenantContext } from "@/types";

vi.mock("@/lib/auth/with-tenant", () => ({ withTenant: vi.fn() }));
vi.mock("@/lib/hubspot/batch-update", () => ({ getHubSpotClient: vi.fn() }));
import { withTenant } from "@/lib/auth/with-tenant";
import { getHubSpotClient } from "@/lib/hubspot/batch-update";

type RouteMod = Record<string, (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>>;
const loaders = import.meta.glob<RouteMod>("./**/route.ts");

function fakeHubspot() {
  return {
    getObject: vi.fn(async (type: string, id: string) =>
      type === "deals"
        ? { id, properties: { dealname: "Acme renewal", hubspot_owner_id: "hs-1", deal_currency_code: "USD" } }
        : { id, properties: { name: "Acme Co" } }
    ),
    getAssociations: vi.fn(async () => ({ results: [] })),
    getObjects: vi.fn(async () => ({ results: [] })),
    uploadFile: vi.fn(async () => ({ id: "file-1", url: "https://files.example/file-1" })),
    createDealNote: vi.fn(async () => ({ id: "note-1" })),
    batchUpdateLineItems: vi.fn(async () => ({})),
  };
}

const TABLES = [
  "quoting_teams",
  "quoting_team_members",
  "quoting_sections",
  "quoting_templates",
  "quoting_template_sections",
  "quoting_variables",
  "quoting_settings",
  "quoting_branding",
  "quoting_quotes",
  "quoting_quote_builds",
  "quoting_approvals",
  "quoting_pdf_documents",
  "quoting_export_versions",
  "quoting_notification_log",
  "quoting_notes",
  "quoting_pricing_rules",
  "quoting_pricing_runs",
  "quoting_price_overrides",
  "audit_log",
] as const;

describe.skipIf(!hasTestDb)("quoting routes reject another org's parent ids (Postgres)", () => {
  let t: TestDatabase;
  let orgA: string;
  let orgB: string;
  const u: Record<string, string> = {};
  const b: Record<string, string> = {};

  async function call(rel: string, method: string, opts: { query?: string; body?: unknown; params?: Record<string, string> } = {}) {
    const loader = loaders[`./${rel}/route.ts`];
    if (!loader) throw new Error(`no route at ${rel}`);
    const mod = await loader();
    return mod[method](
      new Request(`http://localhost/api/quoting/${rel}${opts.query ?? ""}`, {
        method,
        headers: { "content-type": "application/json" },
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      }),
      { params: Promise.resolve(opts.params ?? {}) }
    );
  }

  /** Row count and a content hash per table per org: any insert, update or delete in either org changes it. */
  async function fingerprint(): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const table of TABLES) {
      const rows = await t.sql.unsafe<{ org_id: string; n: number; h: string }[]>(
        `SELECT o.id AS org_id,
                (SELECT count(*)::int FROM ${table} x WHERE x.org_id = o.id) AS n,
                (SELECT md5(coalesce(string_agg(j, '|' ORDER BY j), '')) FROM (SELECT row_to_json(x)::text AS j FROM ${table} x WHERE x.org_id = o.id) s) AS h
           FROM organizations o WHERE o.id = ANY($1::uuid[])`,
        [[orgA, orgB]]
      );
      for (const r of rows) out[`${table}:${r.org_id === orgA ? "A" : "B"}`] = `${r.n}:${r.h}`;
    }
    return out;
  }

  beforeAll(async () => {
    t = await createTestDatabase("revops_quoting_cross_org");
    await bindAppDb(t.url);
    orgA = await seedOrg(t.sql, { name: "Org A" });
    orgB = await seedOrg(t.sql, { name: "Org B" });
    for (const org of [orgA, orgB]) {
      for (const role of ["viewer", "manager", "admin"] as const) u[`${role}:${org}`] = await seedUser(t.sql, org, { role });
      await t.sql`UPDATE organizations SET org_config = ${t.sql.json({
        modules: { enabled: { revops: true, gtm: false, quoting: true }, quotingPricing: true },
      })} WHERE id = ${org}`;
    }
    const userB = u[`admin:${orgB}`];

    // Org A owns a quote and a section key of its own, so a foreign id is the only reason to refuse.
    await t.sql`INSERT INTO quoting_sections (org_id, section_key, name, body, sort_order) VALUES (${orgA}, 'a-terms', 'Terms', '<p>A</p>', 1)`;
    await t.sql`INSERT INTO quoting_quotes (org_id, deal_id, created_by_user_id, deal_owner_id, name) VALUES (${orgA}, 'd1', ${u[`admin:${orgA}`]}, 'hs-1', 'Org A quote')`;

    const one = async <T extends Record<string, string>>(q: Promise<T[]>) => (await q)[0];
    b.team = (await one(t.sql<{ id: string }[]>`INSERT INTO quoting_teams (org_id, name) VALUES (${orgB}, 'B team') RETURNING id`)).id;
    await t.sql`INSERT INTO quoting_team_members (org_id, team_id, user_id) VALUES (${orgB}, ${b.team}, ${userB})`;
    b.section = (await one(t.sql<{ id: string }[]>`INSERT INTO quoting_sections (org_id, section_key, name, body, sort_order) VALUES (${orgB}, 'b-only-terms', 'B terms', '<p>B</p>', 1) RETURNING id`)).id;
    b.template = (
      await one(
        t.sql<{ id: string }[]>`INSERT INTO quoting_templates (org_id, name, column_config, header_config, active)
          VALUES (${orgB}, 'Org B private template', ${t.sql.json({ columns: [{ key: "name", enabled: true }] })}, ${t.sql.json([])}, true) RETURNING id`
      )
    ).id;
    await t.sql`INSERT INTO quoting_template_sections (org_id, template_id, section_key, sort_order) VALUES (${orgB}, ${b.template}, 'b-only-terms', 1)`;
    b.variable = (await one(t.sql<{ id: string }[]>`INSERT INTO quoting_variables (org_id, name, value) VALUES (${orgB}, 'b_email', 'b@example.com') RETURNING id`)).id;
    b.rule = (
      await one(
        t.sql<{ id: string }[]>`INSERT INTO quoting_pricing_rules (org_id, name, priority, rule_json)
          VALUES (${orgB}, 'B rule', 10, ${t.sql.json({ schemaVersion: 1, when: null, appliesTo: { skuPrefix: "SEAT" }, action: { type: "discount", percent: 10 } })}) RETURNING id`
      )
    ).id;
    b.quote = (
      await one(
        t.sql<{ id: string }[]>`INSERT INTO quoting_quotes (org_id, deal_id, created_by_user_id, deal_owner_id, name, payload)
          VALUES (${orgB}, 'd1', ${userB}, 'hs-1', 'Org B quote', ${t.sql.json({})}) RETURNING id`
      )
    ).id;
    b.buildKey = "b-build-key";
    b.build = (
      await one(
        t.sql<{ id: string }[]>`INSERT INTO quoting_quote_builds (org_id, build_key, deal_id, deal_owner_id, quote_id, status, approval_state, created_by_user_id, created_at)
          VALUES (${orgB}, ${b.buildKey}, 'd1', 'hs-1', ${b.quote}, 'PENDING', 'PENDING_APPROVAL', ${userB}, now() - interval '2 days') RETURNING id`
      )
    ).id;
    await t.sql`INSERT INTO quoting_approvals (org_id, build_id, step_order, approver_user_id, content_hash) VALUES (${orgB}, ${b.build}, 1, ${userB}, ${"0".repeat(64)})`;
    b.version = (
      await one(
        t.sql<{ id: string }[]>`INSERT INTO quoting_export_versions (org_id, deal_id, quote_id, lineage_key, version, build_id)
          VALUES (${orgB}, 'd1', ${b.quote}, 'd1:b', 1, ${b.build}) RETURNING id`
      )
    ).id;
    b.override = (
      await one(
        t.sql<{ id: string }[]>`INSERT INTO quoting_price_overrides (org_id, deal_id, line_item_id, override_price, currency, reason, created_by_user_id)
          VALUES (${orgB}, 'd1', 'li1', '90.00', 'USD', 'B discount', ${userB}) RETURNING id`
      )
    ).id;
  }, 120_000);

  afterAll(async () => {
    await t?.drop();
  });

  beforeEach(() => {
    vi.mocked(getHubSpotClient).mockImplementation(async () => fakeHubspot() as never);
    vi.mocked(withTenant).mockResolvedValue({
      orgId: orgA,
      userId: u[`admin:${orgA}`],
      hubId: "hub",
      role: "admin" as TenantContext["role"],
      ownerHubspotId: null,
    });
  });

  const COLUMNS = { columns: [{ key: "name", enabled: true }], showTotalRow: true };
  type Case = {
    name: string;
    rel: string;
    method: string;
    expect: number;
    params?: () => Record<string, string>;
    query?: () => string;
    body?: () => unknown;
  };
  // The audited parent-taking routes.
  const CASES: Case[] = [
    { name: "get quote", rel: "quotes/[quoteId]", method: "GET", expect: 404, params: () => ({ quoteId: b.quote }) },
    { name: "save quote", rel: "quotes/[quoteId]", method: "PUT", expect: 404, params: () => ({ quoteId: b.quote }), body: () => ({ name: "Hijack", payload: {} }) },
    { name: "delete quote", rel: "quotes/[quoteId]", method: "DELETE", expect: 404, params: () => ({ quoteId: b.quote }) },
    { name: "set primary", rel: "quotes/[quoteId]/primary", method: "POST", expect: 404, params: () => ({ quoteId: b.quote }) },
    { name: "export", rel: "export", method: "POST", expect: 404, body: () => ({ quoteId: b.quote, buildId: "a-new-key" }) },
    { name: "export preview", rel: "export/preview", method: "POST", expect: 404, body: () => ({ quoteId: b.quote }) },
    { name: "export versions", rel: "export/versions", method: "GET", expect: 404, query: () => `?quoteId=${b.quote}` },
    { name: "retry attach", rel: "export/retry-attach", method: "POST", expect: 404, body: () => ({ buildId: b.buildKey }) },
    { name: "export pdf", rel: "export/[versionId]/pdf", method: "GET", expect: 404, params: () => ({ versionId: b.version }) },
    { name: "submit approval", rel: "approvals", method: "POST", expect: 404, body: () => ({ quoteId: b.quote, buildId: "a-new-key" }) },
    { name: "approval detail", rel: "approvals/[id]", method: "GET", expect: 404, params: () => ({ id: b.build }) },
    { name: "decide approval", rel: "approvals/[id]/decide", method: "POST", expect: 404, params: () => ({ id: b.build }), body: () => ({ decision: "approve" }) },
    { name: "withdraw approval", rel: "approvals/[id]/withdraw", method: "POST", expect: 404, params: () => ({ id: b.build }) },
    { name: "price staged lines", rel: "quotes/[quoteId]/lines/price", method: "POST", expect: 404, params: () => ({ quoteId: b.quote }), body: () => ({ lines: [] }) },
    { name: "save staged lines", rel: "quotes/[quoteId]/lines", method: "PUT", expect: 404, params: () => ({ quoteId: b.quote }), body: () => ({ lines: [] }) },
    { name: "live lines seed", rel: "quotes/[quoteId]/lines", method: "GET", expect: 404, params: () => ({ quoteId: b.quote }) },
    { name: "push staged lines", rel: "quotes/[quoteId]/lines/push", method: "POST", expect: 404, params: () => ({ quoteId: b.quote }) },
    { name: "approval review by id", rel: "approvals/review/[ref]", method: "GET", expect: 404, params: () => ({ ref: b.build }) },
    { name: "approval review by key", rel: "approvals/review/[ref]", method: "GET", expect: 404, params: () => ({ ref: b.buildKey }) },
    { name: "claim release", rel: "claims/[id]/release", method: "POST", expect: 404, params: () => ({ id: b.build }) },
    { name: "override decide", rel: "pricing/overrides/[id]/decide", method: "POST", expect: 404, params: () => ({ id: b.override }), body: () => ({ decision: "approve" }) },
    {
      name: "pricing rule update",
      rel: "pricing/rules/[id]",
      method: "PUT",
      expect: 404,
      params: () => ({ id: b.rule }),
      body: () => ({ name: "Hijack", priority: 10, ruleJson: { schemaVersion: 1, when: null, appliesTo: { skuPrefix: "SEAT" }, action: { type: "discount", percent: 50 } } }),
    },
    { name: "pricing rule delete", rel: "pricing/rules/[id]", method: "DELETE", expect: 404, params: () => ({ id: b.rule }) },
    { name: "section get", rel: "sections/[id]", method: "GET", expect: 404, params: () => ({ id: b.section }) },
    { name: "section update", rel: "sections/[id]", method: "PUT", expect: 404, params: () => ({ id: b.section }), body: () => ({ name: "Hijack", body: "x", sortOrder: 1 }) },
    { name: "section deactivate", rel: "sections/[id]", method: "DELETE", expect: 404, params: () => ({ id: b.section }) },
    { name: "template get", rel: "templates/[id]", method: "GET", expect: 404, params: () => ({ id: b.template }) },
    {
      name: "template update",
      rel: "templates/[id]",
      method: "PUT",
      expect: 404,
      params: () => ({ id: b.template }),
      body: () => ({ name: "Hijack", columnConfig: COLUMNS, headerConfig: [], sections: [{ sectionId: "a-terms", sortOrder: 1 }] }),
    },
    { name: "template duplicate", rel: "templates/[id]", method: "POST", expect: 404, params: () => ({ id: b.template }), query: () => "?action=duplicate" },
    { name: "template set default", rel: "templates/[id]", method: "POST", expect: 404, params: () => ({ id: b.template }), query: () => "?action=setDefault" },
    { name: "template deactivate", rel: "templates/[id]", method: "DELETE", expect: 404, params: () => ({ id: b.template }) },
    {
      name: "template create naming another org's section key",
      rel: "templates",
      method: "POST",
      expect: 400,
      body: () => ({ name: "Uses B section", columnConfig: COLUMNS, headerConfig: [], sections: [{ sectionId: "b-only-terms", sortOrder: 1 }] }),
    },
    { name: "variable update", rel: "variables/[id]", method: "PUT", expect: 404, params: () => ({ id: b.variable }), body: () => ({ value: "hijack" }) },
    { name: "variable delete", rel: "variables/[id]", method: "DELETE", expect: 404, params: () => ({ id: b.variable }) },
    { name: "team update", rel: "teams/[id]", method: "PUT", expect: 404, params: () => ({ id: b.team }), body: () => ({ name: "Hijack", memberIds: [] }) },
    { name: "team delete", rel: "teams/[id]", method: "DELETE", expect: 404, params: () => ({ id: b.team }) },
    { name: "team create with another org's member", rel: "teams", method: "POST", expect: 400, body: () => ({ name: "A team", memberIds: [u[`admin:${orgB}`]] }) },
    {
      name: "settings with another org's approver",
      rel: "settings",
      method: "PUT",
      expect: 400,
      body: () => ({ requireApprovalAlways: true, chain: [{ approverUserId: u[`manager:${orgB}`] }] }),
    },
  ];

  it.each(CASES)("$method $rel ($name) answers $expect and writes nothing in either org", async (c) => {
    const before = await fingerprint();
    const res = await call(c.rel, c.method, { params: c.params?.(), query: c.query?.(), body: c.body?.() });
    const text = await res.text();
    expect(res.status, text).toBe(c.expect);
    for (const id of [b.quote, b.build, b.template, b.section, b.variable, b.rule, b.override, b.version, b.team]) {
      if (c.expect === 404) expect(text).not.toContain(id);
    }
    expect(await fingerprint()).toEqual(before);
  });

  it("GET context/[dealId]?templateId= with another org's template never composes from it", async () => {
    const before = await fingerprint();
    const res = await call("context/[dealId]", "GET", { params: { dealId: "d1" }, query: `?templateId=${b.template}` });
    const text = await res.text();
    expect(res.status, text).toBeLessThan(500);
    expect(text).not.toContain(b.template);
    expect(text).not.toContain("Org B private template");
    expect(await fingerprint()).toEqual(before);
  });

  // The routes validate members first; the service functions must also refuse on their own,
  // because quoting_team_members.user_id is a single-column FK that accepts any org's user.
  describe("team service functions", () => {
    it("createTeam refuses another org's user and writes nothing", async () => {
      const teams = await import("@/lib/quoting/teams");
      const before = await fingerprint();
      expect(await teams.createTeam(orgA, { name: "Service create", memberIds: [u[`admin:${orgA}`], u[`admin:${orgB}`]] })).toBeNull();
      expect(await fingerprint()).toEqual(before);
    });

    it("updateTeam refuses another org's user and leaves the team and its members untouched", async () => {
      const teams = await import("@/lib/quoting/teams");
      const [teamA] = await t.sql<{ id: string }[]>`INSERT INTO quoting_teams (org_id, name) VALUES (${orgA}, 'A team') RETURNING id`;
      await t.sql`INSERT INTO quoting_team_members (org_id, team_id, user_id) VALUES (${orgA}, ${teamA.id}, ${u[`admin:${orgA}`]})`;
      const before = await fingerprint();
      expect(await teams.updateTeam(orgA, teamA.id, { name: "Renamed", memberIds: [u[`admin:${orgB}`]] })).toBe("invalid_members");
      expect(await teams.updateTeam(orgA, b.team, { name: "Renamed", memberIds: [] })).toBe("not_found");
      expect(await fingerprint()).toEqual(before);
      expect(await teams.updateTeam(orgA, teamA.id, { name: "Renamed", memberIds: [u[`manager:${orgA}`]] })).toBe("ok");
    });
  });
});
