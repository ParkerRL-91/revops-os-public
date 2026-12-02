// @vitest-environment node
/// <reference types="vite/client" />
/**
 * Route-level variables and templates cases against Postgres.
 *
 * quoting-routes.db.test.ts already pins the role/module matrix for every variables and templates
 * route, cross-org 404s on template GET/PUT and variable PUT/DELETE, the duplicate-variable 400, the
 * mandatory-section 409 and the viewer's active-only template list. This file holds the rest, and each
 * case runs with a second org holding rows of its own to prove tenant isolation.
 *
 * Opt-in:
 *   TEST_DATABASE_URL=... npx vitest run src/app/api/quoting/variables-templates-routes.db.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";
import type { TenantContext } from "@/types";

vi.mock("@/lib/auth/with-tenant", () => ({ withTenant: vi.fn() }));
vi.mock("@/lib/quoting/content", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/quoting/content")>();
  return {
    ...actual,
    listVariables: vi.fn((orgId: string) => {
      if (failure.listVariables) return Promise.reject(new Error("db down"));
      return actual.listVariables(orgId);
    }),
  };
});
import { withTenant } from "@/lib/auth/with-tenant";
import { RESERVED_NAMES } from "@/lib/quoting/variables";
import { defaultColumnConfig } from "@/lib/quoting/templates";

const failure = vi.hoisted(() => ({ listVariables: false }));

type RouteMod = Record<string, (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>>;
const loaders = import.meta.glob<RouteMod>("./{variables,templates,sections}/**/route.ts");
const load = (rel: string) => {
  const loader = loaders[`./${rel}/route.ts`];
  if (!loader) throw new Error(`no route at ${rel}`);
  return loader();
};

type Role = TenantContext["role"];

describe.skipIf(!hasTestDb)("the variables and templates routes (Postgres)", () => {
  let t: TestDatabase;
  let orgA: string;
  let orgB: string;
  const u: Record<string, string> = {};
  const tenantMock = vi.mocked(withTenant);

  const as = (role: Role, orgId: string) =>
    tenantMock.mockResolvedValue({ orgId, userId: u[`${role}:${orgId}`], hubId: "hub", role, ownerHubspotId: null });

  async function call(rel: string, method: string, opts: { query?: string; body?: unknown; params?: Record<string, string> } = {}) {
    const mod = await load(rel);
    return mod[method](
      new Request(`http://localhost/api/quoting/${rel}${opts.query ?? ""}`, {
        method,
        headers: { "content-type": "application/json" },
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      }),
      { params: Promise.resolve(opts.params ?? {}) }
    );
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const json = async (res: Response) => (await res.json()) as Record<string, any>;

  async function audit(orgId: string, action: string) {
    return t.sql<{ changes: unknown }[]>`SELECT changes FROM audit_log WHERE org_id = ${orgId} AND action = ${action}`;
  }
  async function count(table: "quoting_variables" | "quoting_templates", orgId: string) {
    const rows = await t.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM ${t.sql(table)} WHERE org_id = ${orgId}`;
    return rows[0].n;
  }

  const COLUMNS = { columns: [{ key: "name", enabled: true }], showTotalRow: true };
  const HEADER = [{ key: "validUntil", enabled: true }];
  async function mkSection(key: string, extra: Record<string, unknown> = {}) {
    const res = await call("sections", "POST", { body: { sectionId: key, name: `Name of ${key}`, body: `<p>${key}</p>`, sortOrder: 50, ...extra } });
    expect(res.status).toBe(201);
  }
  const tmplBody = (name: string, sections: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) => ({
    name,
    columnConfig: COLUMNS,
    headerConfig: HEADER,
    sections,
    ...extra,
  });
  const mkTemplate = async (name: string, sections: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) => {
    const res = await call("templates", "POST", { body: tmplBody(name, sections, extra) });
    expect(res.status).toBe(201);
    return json(res);
  };

  beforeAll(async () => {
    t = await createTestDatabase("revops_quoting_vt_routes");
    await bindAppDb(t.url);
    orgA = await seedOrg(t.sql, { name: "Org A" });
    orgB = await seedOrg(t.sql, { name: "Org B" });
    for (const org of [orgA, orgB]) {
      for (const role of ["viewer", "manager", "admin"] as const) u[`${role}:${org}`] = await seedUser(t.sql, org, { role });
      await t.sql`UPDATE organizations SET org_config = ${t.sql.json({ modules: { enabled: { revops: true, gtm: false, quoting: true }, quotingPricing: true } })} WHERE id = ${org}`;
    }
    // Org B holds rows of its own so every org A assertion also proves nothing leaks across.
    as("admin", orgB);
    await call("variables", "POST", { body: { name: "b_only_var", value: "B-secret" } });
    await mkSection("b-section");
    await mkTemplate("B template", [{ sectionId: "b-section", sortOrder: 1 }], { isDefault: true });
  }, 120_000);

  afterAll(async () => {
    await t?.drop();
  });

  beforeEach(() => {
    failure.listVariables = false;
  });

  // ── Variables ──────────────────────────────────────────────────────────────

  describe("variables", () => {
    it("creates a variable and audits it without writing the value", async () => {
      as("admin", orgA);
      const res = await call("variables", "POST", { body: { name: "support_tier", value: "Premium-Tier-Value" } });
      expect(res.status).toBe(201);
      expect((await json(res)).name).toBe("support_tier");
      const rows = await audit(orgA, "quoting.variable.create");
      expect(rows).toHaveLength(1);
      expect(JSON.stringify(rows[0].changes)).not.toContain("Premium-Tier-Value");
      expect(await audit(orgB, "quoting.variable.create")).toHaveLength(1);
    });

    it("rejects a reserved name with a 400 that says so and persists nothing", async () => {
      as("admin", orgA);
      const before = await count("quoting_variables", orgA);
      const res = await call("variables", "POST", { body: { name: RESERVED_NAMES[0], value: "x" } });
      expect(res.status).toBe(400);
      expect((await json(res)).fieldErrors.name.join(" ")).toContain("reserved");
      expect(await count("quoting_variables", orgA)).toBe(before);
    });

    it("allows the same name in another org because uniqueness is per org", async () => {
      as("admin", orgB);
      expect((await call("variables", "POST", { body: { name: "support_tier", value: "B value" } })).status).toBe(201);
    });

    it("lists an admin's own variables only", async () => {
      as("admin", orgA);
      const names = (await json(await call("variables", "GET"))).variables.map((v: { name: string }) => v.name);
      expect(names).toContain("support_tier");
      expect(names).not.toContain("b_only_var");
    });

    it("exposes names to a viewer with the computed names and active variables, never values or another org's", async () => {
      as("admin", orgA);
      const hidden = await json(await call("variables", "POST", { body: { name: "retired_var", value: "old", active: false } }));
      expect(hidden.active).toBe(false);
      as("viewer", orgA);
      const res = await call("variables/names", "GET");
      expect(res.status).toBe(200);
      const body = await json(res);
      expect(body.computed).toEqual(RESERVED_NAMES);
      expect(body.variables.map((v: { name: string }) => v.name)).toEqual(["support_tier"]);
      expect(JSON.stringify(body)).not.toContain("Premium-Tier-Value");
      expect(JSON.stringify(body)).not.toContain("B-secret");
    });

    it("answers a database failure on names with a 500, never an empty variable list", async () => {
      as("viewer", orgA);
      failure.listVariables = true;
      const res = await call("variables/names", "GET");
      expect(res.status).toBe(500);
      expect((await json(res)).variables).toBeUndefined();
    });
  });

  // ── Templates ──────────────────────────────────────────────────────────────

  describe("templates", () => {
    beforeAll(async () => {
      as("admin", orgA);
      await mkSection("contract-term");
      await mkSection("payment-invoicing");
      await mkSection("legacy-terms", { active: false });
    });

    const SECTIONS = [
      { sectionId: "contract-term", sortOrder: 1 },
      { sectionId: "payment-invoicing", sortOrder: 2, mandatory: true, defaultOn: true },
    ];

    it("creates a valid template, returns its counts and audits it", async () => {
      as("admin", orgA);
      const out = await mkTemplate("Standard license quote", SECTIONS);
      expect(out.name).toBe("Standard license quote");
      expect(out.sectionCount).toBe(2);
      expect(out.mandatoryCount).toBe(1);
      expect(out.version).toBe(1);
      expect((await audit(orgA, "quoting.template.create")).length).toBeGreaterThanOrEqual(1);
      expect(await audit(orgB, "quoting.template.create")).toHaveLength(1);
    });

    it.each([
      ["an unknown column key", (): Record<string, unknown> => tmplBody("bad", SECTIONS, { columnConfig: { columns: [{ key: "bogus", enabled: true }], showTotalRow: false } }), "columnConfig", "Unknown column key"],
      ["an empty section list", (): Record<string, unknown> => tmplBody("bad", []), "sections", "at least one section"],
      [
        "a column label over 60 characters",
        (): Record<string, unknown> => {
          const columnConfig = defaultColumnConfig();
          columnConfig.columns[0].label = "x".repeat(61);
          return tmplBody("bad", SECTIONS, { columnConfig });
        },
        "columnConfig.0.label",
        "60 characters",
      ],
      ["a mandatory reference to an inactive section", (): Record<string, unknown> => tmplBody("bad", [{ sectionId: "legacy-terms", mandatory: true }]), "sections", "active library section"],
    ])("rejects %s with a 400 and persists nothing", async (_label, build, field, message) => {
      as("admin", orgA);
      const before = await count("quoting_templates", orgA);
      const res = await call("templates", "POST", { body: build() });
      expect(res.status).toBe(400);
      expect((await json(res)).fieldErrors[field].join(" ")).toContain(message);
      expect(await count("quoting_templates", orgA)).toBe(before);
    });

    it("answers 401 for an unauthenticated caller and 403 for a manager, persisting nothing", async () => {
      const { NextResponse } = await import("next/server");
      const before = await count("quoting_templates", orgA);
      tenantMock.mockResolvedValueOnce(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));
      expect((await call("templates", "POST", { body: tmplBody("x", SECTIONS) })).status).toBe(401);
      as("manager", orgA);
      expect((await call("templates", "POST", { body: tmplBody("x", SECTIONS) })).status).toBe(403);
      expect(await count("quoting_templates", orgA)).toBe(before);
    });

    it("lists summaries with section and mandatory counts, scoped to the org", async () => {
      as("admin", orgA);
      const { templates } = await json(await call("templates", "GET"));
      const std = templates.find((x: { name: string }) => x.name === "Standard license quote");
      expect(std.sectionCount).toBe(2);
      expect(std.mandatoryCount).toBe(1);
      expect(templates.map((x: { name: string }) => x.name)).not.toContain("B template");
    });

    it("returns full detail with section names resolved and refuses another org's id", async () => {
      as("admin", orgA);
      const created = await mkTemplate("Detail", SECTIONS);
      const detail = await json(await call("templates/[id]", "GET", { params: { id: created.id } }));
      expect(detail.sections[0].name).toBe("Name of contract-term");
      expect(detail.sections[1].mandatory).toBe(true);
      as("admin", orgB);
      expect((await call("templates/[id]", "GET", { params: { id: created.id } })).status).toBe(404);
    });

    it("bumps the version when column config changes and audits the changed fields", async () => {
      as("admin", orgA);
      const created = await mkTemplate("Bump me", SECTIONS);
      const res = await call("templates/[id]", "PUT", {
        params: { id: created.id },
        body: tmplBody("Bump me", SECTIONS, { columnConfig: { ...COLUMNS, showTotalRow: false } }),
      });
      expect(res.status).toBe(200);
      expect((await json(res)).version).toBe(2);
      const rows = await audit(orgA, "quoting.template.update");
      const last = rows[rows.length - 1].changes as { versionBumped: { after: boolean }; changedFields: { after: string[] } };
      expect(last.versionBumped.after).toBe(true);
      expect(last.changedFields.after).toContain("columnConfig");
    });

    it("keeps the version for a name-only change", async () => {
      as("admin", orgA);
      const created = await mkTemplate("Before rename", SECTIONS);
      const res = await call("templates/[id]", "PUT", { params: { id: created.id }, body: tmplBody("Renamed template", SECTIONS) });
      expect(res.status).toBe(200);
      const out = await json(res);
      expect(out.name).toBe("Renamed template");
      expect(out.version).toBe(1);
      const rows = await audit(orgA, "quoting.template.update");
      expect((rows[rows.length - 1].changes as { versionBumped: { after: boolean } }).versionBumped.after).toBe(false);
    });

    it("duplicates with the sections copied, version reset to 1 and the default flag cleared", async () => {
      as("admin", orgA);
      const src = await mkTemplate("Dup source", SECTIONS);
      await call("templates/[id]", "POST", { params: { id: src.id }, query: "?action=setDefault" });
      await call("templates/[id]", "PUT", { params: { id: src.id }, body: tmplBody("Dup source", SECTIONS, { columnConfig: { ...COLUMNS, showTotalRow: false } }) });
      const res = await call("templates/[id]", "POST", { params: { id: src.id }, query: "?action=duplicate" });
      expect(res.status).toBe(201);
      const copy = await json(res);
      expect(copy.name).toContain("(copy)");
      expect(copy.version).toBe(1);
      expect(copy.isDefault).toBe(false);
      expect(copy.sections).toHaveLength(2);
      expect((await audit(orgA, "quoting.template.duplicate")).length).toBeGreaterThanOrEqual(1);
      as("admin", orgB);
      expect((await call("templates/[id]", "POST", { params: { id: src.id }, query: "?action=duplicate" })).status).toBe(404);
    });

    it("unsets the previous default in the same org only, and leaves the other org's default alone", async () => {
      as("admin", orgA);
      const first = await mkTemplate("Default one", SECTIONS);
      const second = await mkTemplate("Default two", SECTIONS);
      expect((await call("templates/[id]", "POST", { params: { id: first.id }, query: "?action=setDefault" })).status).toBe(200);
      expect((await call("templates/[id]", "POST", { params: { id: second.id }, query: "?action=setDefault" })).status).toBe(200);
      const defaults = await t.sql<{ id: string }[]>`SELECT id FROM quoting_templates WHERE org_id = ${orgA} AND is_default = true`;
      expect(defaults.map((d) => d.id)).toEqual([second.id]);
      const bDefaults = await t.sql<{ name: string }[]>`SELECT name FROM quoting_templates WHERE org_id = ${orgB} AND is_default = true`;
      expect(bDefaults.map((d) => d.name)).toEqual(["B template"]);
      expect((await audit(orgA, "quoting.template.set_default")).length).toBeGreaterThanOrEqual(2);
    });

    it("refuses to make an inactive template the default", async () => {
      as("admin", orgA);
      const off = await mkTemplate("Inactive", SECTIONS, { active: false });
      const res = await call("templates/[id]", "POST", { params: { id: off.id }, query: "?action=setDefault" });
      expect(res.status).toBe(400);
      const rows = await t.sql<{ is_default: boolean }[]>`SELECT is_default FROM quoting_templates WHERE id = ${off.id}`;
      expect(rows[0].is_default).toBe(false);
    });

    it("deactivates a template, clears its default flag and refuses another org's id", async () => {
      as("admin", orgA);
      const tmpl = await mkTemplate("To deactivate", SECTIONS);
      await call("templates/[id]", "POST", { params: { id: tmpl.id }, query: "?action=setDefault" });
      as("admin", orgB);
      expect((await call("templates/[id]", "DELETE", { params: { id: tmpl.id } })).status).toBe(404);
      as("admin", orgA);
      expect((await call("templates/[id]", "DELETE", { params: { id: tmpl.id } })).status).toBe(200);
      const rows = await t.sql<{ active: boolean; is_default: boolean }[]>`SELECT active, is_default FROM quoting_templates WHERE id = ${tmpl.id}`;
      expect(rows[0]).toEqual({ active: false, is_default: false });
      expect((await audit(orgA, "quoting.template.deactivate")).length).toBeGreaterThanOrEqual(1);
    });

    it("blocks deactivating a mandatory section with a 409 naming the template, and allows a non-mandatory one", async () => {
      as("admin", orgA);
      await mkSection("guard-mandatory");
      await mkSection("guard-optional");
      await mkTemplate("Guarded license quote", [
        { sectionId: "guard-mandatory", sortOrder: 1, mandatory: true },
        { sectionId: "guard-optional", sortOrder: 2 },
      ]);
      const list = await json(await call("sections", "GET"));
      const idOf = (key: string) => list.sections.find((s: { sectionId: string }) => s.sectionId === key).id;
      const blocked = await call("sections/[id]", "DELETE", { params: { id: idOf("guard-mandatory") } });
      expect(blocked.status).toBe(409);
      expect((await json(blocked)).error).toContain("Guarded license quote");
      expect((await call("sections/[id]", "DELETE", { params: { id: idOf("guard-optional") } })).status).toBe(200);
      as("admin", orgB);
      await mkSection("guard-mandatory");
      const bList = await json(await call("sections", "GET"));
      const bId = bList.sections.find((s: { sectionId: string }) => s.sectionId === "guard-mandatory").id;
      expect((await call("sections/[id]", "DELETE", { params: { id: bId } })).status).toBe(200);
    });
  });
});
