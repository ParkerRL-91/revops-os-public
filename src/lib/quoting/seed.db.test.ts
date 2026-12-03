// @vitest-environment node
/**
 * Per-org Quoting seed and the quoting_ tenant guard.
 *
 * Opt-in:
 *   TEST_DATABASE_URL=… npx vitest run src/lib/quoting/seed.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";

const SEEDED_TABLES = ["quoting_sections", "quoting_variables", "quoting_templates", "quoting_template_sections", "quoting_settings"] as const;

describe.skipIf(!hasTestDb)("Quoting per-org seed", () => {
  let t: TestDatabase;
  let orgA: string;
  let orgB: string;
  let orgOff: string;
  let write: typeof import("@/lib/config/write-section").writeValidatedConfigSection;

  const ctx = (orgId: string, userId: string) => ({ orgId, userId, hubId: "hub", role: "admin" as const, ownerHubspotId: null });
  const enable = (orgId: string, userId: string, quoting: boolean) =>
    write({ ctx: ctx(orgId, userId), key: "modules", partial: { enabled: { revops: true, gtm: false, quoting } } });

  async function counts(orgId: string): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const table of SEEDED_TABLES) {
      const [row] = await t.sql.unsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${table} WHERE org_id = $1`, [orgId]);
      out[table] = row.n;
    }
    return out;
  }

  beforeAll(async () => {
    t = await createTestDatabase("revops_quoting_seed");
    await bindAppDb(t.url);
    orgA = await seedOrg(t.sql);
    orgB = await seedOrg(t.sql);
    orgOff = await seedOrg(t.sql);
    const userA = await seedUser(t.sql, orgA);
    const userB = await seedUser(t.sql, orgB);
    const userOff = await seedUser(t.sql, orgOff);
    ({ writeValidatedConfigSection: write } = await import("@/lib/config/write-section"));
    expect((await enable(orgA, userA, true)).ok).toBe(true);
    expect((await enable(orgB, userB, true)).ok).toBe(true);
    expect((await enable(orgOff, userOff, false)).ok).toBe(true);
  }, 180_000);

  afterAll(async () => {
    const appDb = await import("@/lib/db");
    await appDb.client.end({ timeout: 5 });
    await t?.drop();
  });

  it("every quoting_ table has a NOT NULL org_id", async () => {
    const tables = await t.sql<{ table_name: string }[]>`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name LIKE 'quoting\\_%'`;
    expect(tables.length).toBeGreaterThanOrEqual(15);
    const cols = await t.sql<{ table_name: string; is_nullable: string }[]>`
      SELECT table_name, is_nullable FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name LIKE 'quoting\\_%' AND column_name = 'org_id'`;
    const notNull = new Set(cols.filter((c) => c.is_nullable === "NO").map((c) => c.table_name));
    expect(tables.map((r) => r.table_name).filter((n) => !notNull.has(n))).toEqual([]);
  });

  it("enabling Quoting seeds sections, variables, a default template and settings for each org", async () => {
    const a = await counts(orgA);
    expect(a.quoting_sections).toBeGreaterThan(5);
    expect(a.quoting_variables).toBeGreaterThan(3);
    expect(a.quoting_templates).toBeGreaterThanOrEqual(1);
    expect(a.quoting_template_sections).toBeGreaterThan(0);
    expect(a.quoting_settings).toBe(1);
    const [def] = await t.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM quoting_templates WHERE org_id = ${orgA} AND is_default`;
    expect(def.n).toBe(1);
    expect(await counts(orgB)).toEqual(a);
  });

  it("no seeded row of one org references the other org's rows", async () => {
    const [cross] = await t.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM quoting_template_sections ts
      JOIN quoting_templates tp ON tp.id = ts.template_id
      WHERE ts.org_id <> tp.org_id`;
    expect(cross.n).toBe(0);
    for (const table of SEEDED_TABLES) {
      const rows = await t.sql.unsafe<{ org_id: string }[]>(`SELECT DISTINCT org_id FROM ${table}`);
      expect(rows.map((r) => r.org_id).sort()).toEqual([orgA, orgB].sort());
    }
  });

  it("a disabled org has zero quoting rows", async () => {
    expect(Object.values(await counts(orgOff)).every((n) => n === 0)).toBe(true);
  });

  it("re-enabling and re-running the seed is idempotent", async () => {
    const before = await counts(orgA);
    const [user] = await t.sql<{ id: string }[]>`SELECT id FROM users WHERE org_id = ${orgA} LIMIT 1`;
    expect((await enable(orgA, user.id, false)).ok).toBe(true);
    expect((await enable(orgA, user.id, true)).ok).toBe(true);
    const { seedQuotingForOrg } = await import("@/lib/quoting/seed");
    await seedQuotingForOrg(orgA);
    expect(await counts(orgA)).toEqual(before);
  });

  it("seeds the company-name variables from the organization name", async () => {
    const org = await seedOrg(t.sql, { name: "Acme Corp" });
    const { seedQuotingForOrg } = await import("@/lib/quoting/seed");
    await seedQuotingForOrg(org);
    const rows = await t.sql<{ name: string; value: string }[]>`
      SELECT name, value FROM quoting_variables WHERE org_id = ${org} AND name IN ('company_legal_name', 'company_short_name') ORDER BY name`;
    expect(rows.map((r) => [r.name, r.value])).toEqual([
      ["company_legal_name", "Acme Corp"],
      ["company_short_name", "Acme Corp"],
    ]);
  });

  it("upgrades an untouched superseded contract-term body and leaves an edited one alone", async () => {
    const old =
      "<p>This agreement is effective from {{term_start}} to {{term_end}} ({{term_months}} months). Unless either party gives written notice of non-renewal at least {{renewal_notice_days}} days before the end of the then-current term, the subscription renews for successive twelve-month terms at then-current pricing.</p>";
    const { seedQuotingForOrg } = await import("@/lib/quoting/seed");
    const body = async (orgId: string) =>
      (await t.sql<{ body: string }[]>`SELECT body FROM quoting_sections WHERE org_id = ${orgId} AND section_key = 'contract-term'`)[0].body;

    await t.sql`UPDATE quoting_sections SET body = ${old} WHERE org_id = ${orgA} AND section_key = 'contract-term'`;
    await t.sql`UPDATE quoting_sections SET body = '<p>Our own term text.</p>' WHERE org_id = ${orgB} AND section_key = 'contract-term'`;
    await seedQuotingForOrg(orgA);
    await seedQuotingForOrg(orgB);
    expect(await body(orgA)).toContain("{{#if term_months}}");
    expect(await body(orgB)).toBe("<p>Our own term text.</p>");
  });

  it("moves an untouched payment-invoicing body to {{billing_frequency}} and leaves an edited one alone", async () => {
    const old =
      "<p>Subscription fees are invoiced annually in advance in {{currency}}; one-time fees are invoiced on the order date unless stated otherwise. Invoices are payable within {{payment_terms_days}} days of the invoice date. Overdue amounts may accrue interest at the lesser of 1.5% per month or the maximum rate permitted by law. Billing questions: {{billing_email}}.</p>";
    const { seedQuotingForOrg } = await import("@/lib/quoting/seed");
    const body = async (orgId: string) =>
      (await t.sql<{ body: string }[]>`SELECT body FROM quoting_sections WHERE org_id = ${orgId} AND section_key = 'payment-invoicing'`)[0].body;
    await t.sql`UPDATE quoting_sections SET body = ${old} WHERE org_id = ${orgA} AND section_key = 'payment-invoicing'`;
    await t.sql`UPDATE quoting_sections SET body = '<p>Invoiced quarterly.</p>' WHERE org_id = ${orgB} AND section_key = 'payment-invoicing'`;
    await seedQuotingForOrg(orgA);
    await seedQuotingForOrg(orgB);
    expect(await body(orgA)).toContain("invoiced {{billing_frequency}} in advance");
    expect(await body(orgB)).toBe("<p>Invoiced quarterly.</p>");
  });
});
