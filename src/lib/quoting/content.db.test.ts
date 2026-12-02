// @vitest-environment node
/**
 * Content CRUD (sections, templates, variables, settings) is org-scoped.
 *
 * Opt-in:
 *   TEST_DATABASE_URL=… npx vitest run src/lib/quoting/content.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, type TestDatabase } from "@/test/test-db";
import { defaultColumnConfig, defaultHeaderConfig } from "./templates";

type Content = typeof import("./content");

describe.skipIf(!hasTestDb)("Quoting content CRUD", () => {
  let t: TestDatabase;
  let content: Content;
  let orgA: string;
  let orgB: string;

  const section = (sectionKey: string) => ({
    sectionKey,
    name: `Section ${sectionKey}`,
    body: "<p>Hello</p>",
    ruleJson: null,
    sortOrder: 10,
    defaultOn: true,
    active: true,
    notes: null,
  });

  beforeAll(async () => {
    t = await createTestDatabase("revops_quoting_content");
    await bindAppDb(t.url);
    content = await import("./content");
    orgA = await seedOrg(t.sql);
    orgB = await seedOrg(t.sql);
  }, 60_000);

  afterAll(async () => {
    const { client } = await import("@/lib/db");
    await client.end({ timeout: 5 });
    await t?.drop();
  });

  it("sections: create, update, list and delete stay inside the org", async () => {
    const a = await content.createSection(orgA, section("intro"));
    await content.createSection(orgB, section("intro"));
    expect((await content.listSections(orgA)).map((s) => s.id)).toEqual([a.id]);
    expect(await content.updateSection(orgB, a.id, { name: "Hijack" })).toBeNull();
    expect((await content.updateSection(orgA, a.id, { name: "Intro" }))?.name).toBe("Intro");
    expect(await content.deleteSection(orgB, a.id)).toBe(false);
    expect(await content.deleteSection(orgA, a.id)).toBe(true);
    expect((await content.listSections(orgB)).length).toBe(1);
  });

  it("templates: sections round-trip, edits bump the version, one default per org", async () => {
    const input = (name: string) => ({
      name,
      description: null,
      active: true,
      columnConfig: defaultColumnConfig(),
      headerConfig: defaultHeaderConfig(),
      styleConfig: null,
      sections: [{ sectionId: "intro", sortOrder: 0, mandatory: true, defaultOn: null }],
    });
    const t1 = await content.createTemplate(orgA, input("One"));
    const t2 = await content.createTemplate(orgA, input("Two"));
    expect(t1.sections).toEqual([{ sectionId: "intro", sortOrder: 0, mandatory: true, defaultOn: null }]);
    const edited = await content.updateTemplate(orgA, t1.id, { ...input("One b"), sections: [] });
    expect(edited?.version).toBe(2);
    expect(edited?.sections).toEqual([]);
    expect(await content.updateTemplate(orgB, t1.id, input("x"))).toBeNull();

    await content.setDefaultTemplate(orgA, t1.id);
    await content.setDefaultTemplate(orgA, t2.id);
    expect((await content.getDefaultTemplate(orgA))?.id).toBe(t2.id);
    expect(await content.getTemplate(orgB, t2.id)).toBeNull();
    expect(await content.setDefaultTemplate(orgB, t2.id)).toBe(false);
  });

  it("variables: CRUD and loadAdminVariables return only the org's active values", async () => {
    const v = await content.createVariable(orgA, { name: "support_email", value: "a@example.com", description: null, active: true });
    await content.createVariable(orgA, { name: "hidden", value: "no", description: null, active: false });
    await content.createVariable(orgB, { name: "support_email", value: "b@example.com", description: null, active: true });
    expect(await content.loadAdminVariables(orgA)).toEqual({ support_email: "a@example.com" });
    expect(await content.updateVariable(orgB, v.id, { value: "evil" })).toBeNull();
    expect((await content.updateVariable(orgA, v.id, { value: "c@example.com" }))?.value).toBe("c@example.com");
    expect(await content.deleteVariable(orgB, v.id)).toBe(false);
    expect(await content.loadAdminVariables(orgB)).toEqual({ support_email: "b@example.com" });
  });

  it("settings: defaults when no row exists; updates upsert one row per org", async () => {
    expect((await content.getSettings(orgB)).accessMode).toBe("OPEN");
    const s = await content.updateSettings(orgA, { accessMode: "TEAMS", staleApprovalHours: 24 });
    expect(s).toMatchObject({ accessMode: "TEAMS", staleApprovalHours: 24 });
    await content.updateSettings(orgA, { staleApprovalHours: 12 });
    expect(await content.getSettings(orgA)).toMatchObject({ accessMode: "TEAMS", staleApprovalHours: 12 });
    expect((await content.getSettings(orgB)).accessMode).toBe("OPEN");
    const [n] = await t.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM quoting_settings WHERE org_id = ${orgA}`;
    expect(n.n).toBe(1);
  });
});
