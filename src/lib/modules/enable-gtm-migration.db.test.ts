// @vitest-environment node
/**
 * The migration that precedes GTM enforcement turns gtm on for orgs that already hold
 * GTM data, without touching any other org or key.
 *
 * Opt-in: TEST_DATABASE_URL=... npx vitest run src/lib/modules/enable-gtm-migration.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createTestDatabase, hasTestDb, seedOrg, type TestDatabase } from "@/test/test-db";

const FILE = fs.readdirSync(path.resolve(process.cwd(), "drizzle")).find((f) => /^\d{4}_enable_gtm_for_existing_gtm_orgs\.sql$/.test(f))!;

describe.skipIf(!hasTestDb)("enable gtm for existing GTM orgs migration", () => {
  let t: TestDatabase;

  const runMigration = async () => {
    for (const stmt of fs.readFileSync(path.resolve(process.cwd(), "drizzle", FILE), "utf8").split("--> statement-breakpoint")) {
      if (stmt.trim()) await t.sql.unsafe(stmt);
    }
  };
  const setConfig = (orgId: string, config: unknown) =>
    t.sql`UPDATE organizations SET org_config = ${config === null ? null : t.sql.json(config as never)} WHERE id = ${orgId}`;
  const configOf = async (orgId: string) =>
    (await t.sql<{ org_config: Record<string, unknown> | null }[]>`SELECT org_config FROM organizations WHERE id = ${orgId}`)[0].org_config;
  const revisions = (orgId: string) =>
    t.sql<{ version: number; config: Record<string, unknown>; actor_user_id: string | null }[]>`
      SELECT version, config, actor_user_id FROM org_config_revisions WHERE org_id = ${orgId} AND section_key = 'modules' ORDER BY version`;
  const addPlay = (orgId: string) =>
    t.sql`INSERT INTO gtm_plays (org_id, name, config) VALUES (${orgId}, 'Play', ${t.sql.json({})})`;

  beforeAll(async () => {
    t = await createTestDatabase("revops_enable_gtm");
  });

  afterAll(async () => {
    await t?.drop();
  });

  it("is registered as a migration file", () => {
    expect(FILE).toBeDefined();
  });

  it("turns gtm on for an org with a play and keeps every other key", async () => {
    const org = await seedOrg(t.sql);
    await setConfig(org, { branding: { name: "Keep" }, modules: { enabled: { revops: true, gtm: false, quoting: true }, quotingPricing: true } });
    await addPlay(org);
    await runMigration();
    const cfg = await configOf(org);
    expect(cfg).toEqual({
      branding: { name: "Keep" },
      modules: { enabled: { revops: true, gtm: true, quoting: true }, quotingPricing: true, quotingPriceBook: false },
    });
  });

  it("leaves an org without GTM data untouched", async () => {
    const org = await seedOrg(t.sql);
    const before = { modules: { enabled: { revops: true, gtm: false, quoting: false } } };
    await setConfig(org, before);
    await runMigration();
    expect(await configOf(org)).toEqual(before);
    expect(await revisions(org)).toHaveLength(0);
  });

  it("gives an org with a null org_config and GTM data a valid default config with gtm on", async () => {
    const org = await seedOrg(t.sql);
    await setConfig(org, null);
    await addPlay(org);
    await runMigration();
    expect(await configOf(org)).toEqual({
      modules: { enabled: { revops: true, gtm: true, quoting: false }, quotingPricing: false, quotingPriceBook: false },
    });
  });

  it("handles a config with no modules key, and a GTM org found through a source row", async () => {
    const org = await seedOrg(t.sql);
    await setConfig(org, { orgSettings: { fiscalYearStartMonth: 2 } });
    await t.sql`INSERT INTO gtm_sources (org_id, provider) VALUES (${org}, 'apollo')`;
    await runMigration();
    const cfg = (await configOf(org))!;
    expect(cfg.orgSettings).toEqual({ fiscalYearStartMonth: 2 });
    expect((cfg.modules as { enabled: { gtm: boolean } }).enabled.gtm).toBe(true);
  });

  it("records one modules revision with the next version and no actor, and none on a second run", async () => {
    const org = await seedOrg(t.sql);
    await setConfig(org, { modules: { enabled: { revops: true, gtm: false, quoting: false } } });
    await t.sql`INSERT INTO org_config_revisions (org_id, section_key, config, version) VALUES (${org}, 'modules', ${t.sql.json({ enabled: { revops: true, gtm: false, quoting: false } })}, 4)`;
    await addPlay(org);
    await runMigration();
    const revs = await revisions(org);
    expect(revs.map((r) => r.version)).toEqual([4, 5]);
    expect(revs[1].actor_user_id).toBeNull();
    expect(revs[1].config).toEqual((await configOf(org))!.modules);
  });

  it("is idempotent: a second run changes no config and adds no revision", async () => {
    const org = await seedOrg(t.sql);
    await setConfig(org, null);
    await addPlay(org);
    await runMigration();
    const [cfg1, revs1] = [await configOf(org), await revisions(org)];
    const [{ updated_at: u1 }] = await t.sql<{ updated_at: Date }[]>`SELECT updated_at FROM organizations WHERE id = ${org}`;
    await runMigration();
    expect(await configOf(org)).toEqual(cfg1);
    expect(await revisions(org)).toEqual(revs1);
    const [{ updated_at: u2 }] = await t.sql<{ updated_at: Date }[]>`SELECT updated_at FROM organizations WHERE id = ${org}`;
    expect(u2).toEqual(u1);
  });
});
