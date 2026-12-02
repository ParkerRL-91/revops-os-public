// @vitest-environment node
/**
 * GTM lists against a real database.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/lib/gtm/lists/service.db.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedCrmObjects, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";

type Service = typeof import("./service");

describe.skipIf(!hasTestDb)("GTM lists", () => {
  let t: TestDatabase;
  let appDb: typeof import("@/lib/db");
  let svc: Service;
  let orgId: string;
  let otherOrgId: string;
  let userId: string;

  beforeAll(async () => {
    t = await createTestDatabase("revops_gtm_lists");
    appDb = await bindAppDb(t.url);
    svc = await import("./service");
    orgId = await seedOrg(t.sql, { name: "Lists Org" });
    otherOrgId = await seedOrg(t.sql, { name: "Other Org" });
    userId = await seedUser(t.sql, orgId);

    await t.sql`INSERT INTO app_config (key, value) VALUES (${`hubspot_owners:${orgId}`}, ${JSON.stringify({ owners: [{ id: "own-1", firstName: "Jane", lastName: "Doe" }, { id: "own-2", firstName: "John", lastName: "Smith" }] })})`;

    await seedCrmObjects(t.sql, orgId, "companies", [
      { hubspotId: "co-won", properties: { name: "Acme Corp", domain: "acme.example", industry: "COMPUTER_SOFTWARE", country: "Netherlands", hubspot_owner_id: "own-1" } },
      { hubspotId: "co-open", properties: { name: "Globex", domain: "globex.example", industry: "COMPUTER_SOFTWARE", country: "Germany", hubspot_owner_id: "own-2" } },
      { hubspotId: "co-none", properties: { name: "Initech", domain: "initech.example", industry: "FINANCIAL_SERVICES", country: "Sweden", hubspot_owner_id: "own-1" } },
    ]);
    await seedCrmObjects(t.sql, orgId, "deals", [
      { hubspotId: "d-1", properties: { hs_is_closed: "true", hs_is_closed_won: "true" }, associations: { companies: ["co-won"] } },
      { hubspotId: "d-2", properties: { hs_is_closed: "false", hs_is_closed_won: "false" }, associations: { companies: ["co-open"] } },
    ]);
    await seedCrmObjects(t.sql, orgId, "contacts", [
      { hubspotId: "p-1", properties: { firstname: "Ada", lastname: "Lane", email: "ada@acme.example", jobtitle: "Sales Director", hubspot_owner_id: "own-1" }, associations: { companies: ["co-won"] } },
      { hubspotId: "p-2", properties: { firstname: "Bo", lastname: "Grant", email: "bo@globex.example", jobtitle: "Account Executive", hubspot_owner_id: "own-2" }, associations: { companies: ["co-open"] } },
    ]);
    await seedCrmObjects(t.sql, otherOrgId, "companies", [{ hubspotId: "x-1", properties: { name: "Other Co", industry: "COMPUTER_SOFTWARE" } }]);
  }, 120_000);

  afterAll(async () => {
    await appDb?.client?.end?.({ timeout: 5 }).catch(() => {});
    await t?.drop();
  });

  beforeEach(async () => {
    await t.sql`DELETE FROM gtm_lists`;
  });

  const accountList = async (org = orgId) => (await svc.createList({ orgId: org, userId: org === orgId ? userId : null, kind: "account", name: "Targets" })).id;
  const peopleList = async () => (await svc.createList({ orgId, userId, kind: "person", name: "Buyers" })).id;

  it("creates account and people lists and refuses a nameless or unknown kind", async () => {
    await accountList();
    await peopleList();
    expect((await svc.listLists(orgId)).map((l) => l.kind).sort()).toEqual(["account", "person"]);
    await expect(svc.createList({ orgId, userId, kind: "account", name: "  " })).rejects.toThrow(/needs a name/);
    await expect(svc.createList({ orgId, userId, kind: "deals", name: "x" })).rejects.toThrow(/account list or a people list/);
  });

  describe("adding from HubSpot", () => {
    it("filters companies by deal status", async () => {
      const id = await accountList();
      expect(await svc.addFromHubSpot(orgId, id, userId, { dealStatus: "won" })).toMatchObject({ matched: 1, added: 1 });
      const won = await svc.listMembersPage(orgId, id);
      expect(won.members.map((m) => m.name)).toEqual(["Acme Corp"]);
      await svc.addFromHubSpot(orgId, id, userId, { dealStatus: "none" });
      expect((await svc.listMembersPage(orgId, id)).members.map((m) => m.name).sort()).toEqual(["Acme Corp", "Initech"]);
    });

    it("filters companies by owner, industry and country", async () => {
      const id = await accountList();
      expect((await svc.addFromHubSpot(orgId, id, userId, { ownerId: "own-1", industry: "COMPUTER_SOFTWARE" })).matched).toBe(1);
      expect((await svc.addFromHubSpot(orgId, id, userId, { country: "germany" })).matched).toBe(1);
      expect((await svc.listMembersPage(orgId, id)).members.map((m) => m.name).sort()).toEqual(["Acme Corp", "Globex"]);
    });

    it("filters contacts by their company's deal status", async () => {
      const id = await peopleList();
      expect(await svc.addFromHubSpot(orgId, id, userId, { dealStatus: "open" })).toMatchObject({ matched: 1, added: 1 });
      const page = await svc.listMembersPage(orgId, id);
      expect(page.members[0]).toMatchObject({ name: "Bo Grant", detail: "Account Executive at Globex", match: "open_deal", ownerName: "John Smith" });
    });

    it("offers only filter values that exist in this org's data", async () => {
      const opts = await svc.hubspotFilterOptions(orgId);
      expect(opts.industries.map((i) => i.value).sort()).toEqual(["COMPUTER_SOFTWARE", "FINANCIAL_SERVICES"]);
      expect(opts.owners.map((o) => o.name)).toEqual(["Jane Doe", "John Smith"]);
    });
  });

  it("shows HubSpot status and owner names, never owner ids", async () => {
    const id = await accountList();
    await svc.addFromHubSpot(orgId, id, userId, {});
    await svc.addManual(orgId, id, userId, { name: "Brand New Company", domain: "brand-new-company.example" });
    const byName = Object.fromEntries((await svc.listMembersPage(orgId, id)).members.map((m) => [m.name, m]));
    expect(byName["Acme Corp"]).toMatchObject({ match: "customer", ownerName: "Jane Doe" });
    expect(byName["Globex"]).toMatchObject({ match: "open_deal", ownerName: "John Smith" });
    expect(byName["Initech"]).toMatchObject({ match: "in_hubspot" });
    expect(byName["Brand New Company"]).toMatchObject({ match: "net_new", ownerName: null, matchNote: "No HubSpot company found" });
  });

  it("matches a CSV account to HubSpot by domain even when it was not added from HubSpot", async () => {
    const id = await accountList();
    await svc.importAccountCsv(orgId, id, userId, "Company,Website\nAcme,https://www.acme.example/en\n", true);
    const [m] = (await svc.listMembersPage(orgId, id)).members;
    expect(m).toMatchObject({ match: "customer", ownerName: "Jane Doe" });
    expect(m.matchNote).toMatch(/Matched in HubSpot on domain/);
  });

  it("previews a CSV without saving, then commits only the valid rows", async () => {
    const id = await accountList();
    const csv = "Company,Domain\nAcme,acme.example\n,\nNew Co,new-co.example\nNew Co Again,new-co.example\n";
    const preview = await svc.importAccountCsv(orgId, id, userId, csv, false);
    expect(preview).toMatchObject({ added: 0, preview: { accepted: 2, rejected: 1 } });
    expect((await svc.listMembersPage(orgId, id)).total).toBe(0);
    expect((await svc.importAccountCsv(orgId, id, userId, csv, true)).added).toBe(2);
  });

  it("never stores a person who is not a HubSpot contact, and says why", async () => {
    const id = await peopleList();
    const res = await svc.importPeopleCsv(orgId, id, userId, "email\nada@acme.example\nstranger@unknown.example\n", true);
    expect(res.added).toBe(1);
    expect(res.preview.rows.find((r) => r.email === "stranger@unknown.example")?.error).toMatch(/Not a HubSpot contact/);
    const stored = await t.sql`SELECT hubspot_contact_id, name, domain FROM gtm_list_members WHERE list_id = ${id}`;
    expect(stored).toEqual([{ hubspot_contact_id: "p-1", name: null, domain: null }]);
    await expect(svc.addManual(orgId, id, userId, { email: "stranger@unknown.example" })).rejects.toThrow(/Not a HubSpot contact/);
  });

  it("never adds the same account or person twice", async () => {
    const id = await accountList();
    await svc.addFromHubSpot(orgId, id, userId, {});
    expect(await svc.addFromHubSpot(orgId, id, userId, {})).toMatchObject({ added: 0, skipped: 3 });
    await svc.addManual(orgId, id, userId, { domain: "new-co.example" });
    expect((await svc.addManual(orgId, id, userId, { domain: "https://new-co.example/about" })).added).toBe(0);
    const pid = await peopleList();
    await svc.addContacts(orgId, pid, userId, "manual", ["p-1", "p-1"]);
    expect((await svc.listMembersPage(orgId, pid)).total).toBe(1);
  });

  it("spends no credits when adding members", async () => {
    const id = await accountList();
    await svc.addFromHubSpot(orgId, id, userId, {});
    await svc.importAccountCsv(orgId, id, userId, "Company\nSomewhere New\n", true);
    const [ledger] = await t.sql`SELECT count(*)::int AS n FROM gtm_credit_ledger`;
    expect(ledger.n).toBe(0);
  });

  it("refuses to add the wrong kind of member", async () => {
    const id = await accountList();
    await expect(svc.addContacts(orgId, id, userId, "manual", ["p-1"])).rejects.toThrow(/account list/);
  });

  it("keeps lists and members to their own org", async () => {
    const id = await accountList();
    await svc.addFromHubSpot(orgId, id, userId, {});
    await expect(svc.listMembersPage(otherOrgId, id)).rejects.toThrow(/No such list/);
    await expect(svc.deleteList(otherOrgId, id)).rejects.toThrow(/No such list/);
    expect(await svc.listLists(otherOrgId)).toEqual([]);
    const theirs = await accountList(otherOrgId);
    await svc.addFromHubSpot(otherOrgId, theirs, null, {});
    expect((await svc.listMembersPage(otherOrgId, theirs)).members.map((m) => m.name)).toEqual(["Other Co"]);
  });

  it("adds the accounts a human accepted on a GTM run", async () => {
    const id = await accountList();
    const [play] = await t.sql`INSERT INTO gtm_plays (org_id, name, config) VALUES (${orgId}, 'P', '{}'::jsonb) RETURNING id`;
    const [run] = await t.sql`INSERT INTO gtm_play_runs (org_id, play_id, run_number, status, config_snapshot) VALUES (${orgId}, ${play.id}, 1, 'ready_for_review', '{}'::jsonb) RETURNING id`;
    const accounts = await t.sql`INSERT INTO gtm_accounts (org_id, entity_key, name, domain) VALUES
      (${orgId}, 'd:lakeside.example', 'Lakeside', 'lakeside.example'), (${orgId}, 'd:northwind.org', 'Northwind', 'northwind.org') RETURNING id, name`;
    for (const a of accounts) {
      await t.sql`INSERT INTO gtm_run_accounts (org_id, run_id, account_id, decision, suppression_evidence, human_decision)
        VALUES (${orgId}, ${run.id}, ${a.id}, 'included', '{}'::jsonb, ${a.name === "Lakeside" ? "accepted" : "rejected"})`;
    }
    expect((await svc.addRunAccounts(orgId, id, userId, String(run.id))).added).toBe(1);
    expect((await svc.listMembersPage(orgId, id)).members.map((m) => m.name)).toEqual(["Lakeside"]);
    expect((await svc.addRunAccounts(otherOrgId, await accountList(otherOrgId), null, String(run.id))).added).toBe(0);
  });

  it("exports the list with status and owner names", async () => {
    const id = await accountList();
    await svc.addFromHubSpot(orgId, id, userId, {});
    const { filename, csv } = await svc.exportListCsv(orgId, id);
    expect(filename).toBe("Targets.csv");
    expect(csv.split("\n")[0]).toBe("Account,Domain,HubSpot status,Owner,Source");
    expect(csv).toContain("Acme Corp,acme.example,Customer,Jane Doe,hubspot");
  });

  it("loads the first page of a 5,000-member list in under 2 seconds", async () => {
    const id = await accountList();
    await t.sql`INSERT INTO gtm_list_members (org_id, list_id, member_key, name, domain, source)
      SELECT ${orgId}, ${id}, 'd:bulk-' || g || '.org', 'Bulk Company ' || g, 'bulk-' || g || '.org', 'csv' FROM generate_series(1, 5000) g`;
    const started = Date.now();
    const page = await svc.listMembersPage(orgId, id);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(page.total).toBe(5000);
    expect(page.members).toHaveLength(100);
  });

  it("deletes a list with its members", async () => {
    const id = await accountList();
    await svc.addFromHubSpot(orgId, id, userId, {});
    expect(await svc.deleteList(orgId, id)).toEqual({ name: "Targets" });
    const [n] = await t.sql`SELECT count(*)::int AS n FROM gtm_list_members WHERE list_id = ${id}`;
    expect(n.n).toBe(0);
  });
});
