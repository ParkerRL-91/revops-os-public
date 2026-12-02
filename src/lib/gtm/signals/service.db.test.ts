// @vitest-environment node
/**
 * The signals inbox and alert routing against a real database.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/lib/gtm/signals/service.db.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedCrmObjects, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";
import type { GtmProvider } from "../providers/types";

describe.skipIf(!hasTestDb)("GTM signals", () => {
  let t: TestDatabase;
  let appDb: typeof import("@/lib/db");
  let svc: typeof import("./service");
  let orgId: string;
  let otherOrgId: string;
  let userId: string;

  beforeAll(async () => {
    t = await createTestDatabase("revops_gtm_signals");
    appDb = await bindAppDb(t.url);
    svc = await import("./service");
    orgId = await seedOrg(t.sql, { name: "Signals Org", hubId: "12345678" });
    otherOrgId = await seedOrg(t.sql, { name: "Other" });
    userId = await seedUser(t.sql, orgId);
    await t.sql`INSERT INTO app_config (key, value) VALUES (${`hubspot_owners:${orgId}`}, ${JSON.stringify({ owners: [{ id: "own-1", firstName: "Jane", lastName: "Doe" }] })})`;
    await seedCrmObjects(t.sql, orgId, "contacts", [{ hubspotId: "c-1", properties: { firstname: "Ada", lastname: "Lane", hubspot_owner_id: "own-1" } }]);
    await seedCrmObjects(t.sql, orgId, "companies", [{ hubspotId: "co-x", properties: { name: "Globex", hubspot_owner_id: "own-1" } }]);
  }, 120_000);

  afterAll(async () => {
    await appDb?.client?.end?.({ timeout: 5 }).catch(() => {});
    await t?.drop();
  });

  beforeEach(async () => {
    await t.sql`DELETE FROM gtm_signals`;
    await t.sql`DELETE FROM notification_events`;
    await t.sql`DELETE FROM automation_alerts`;
    await t.sql`DELETE FROM alerts`;
    await t.sql`DELETE FROM gtm_lists`;
    await t.sql`DELETE FROM gtm_credit_ledger`;
    await t.sql`DELETE FROM gtm_credit_periods`;
    await t.sql`DELETE FROM gtm_credit_policies`;
  });

  async function signal(type: string, subject: Record<string, unknown>, over: Record<string, unknown> = {}) {
    const [r] = await t.sql`INSERT INTO gtm_signals (org_id, type, subject, evidence, hubspot_contact_id, hubspot_company_id, created_at)
      VALUES (${String(over.orgId ?? orgId)}, ${type}, ${t.sql.json(subject as never)}, ${t.sql.json((over.evidence ?? { observedAt: "2026-11-06T12:00:00.000Z" }) as never)},
        ${(over.contact as string | undefined) ?? null}, ${(over.company as string | undefined) ?? null}, ${(over.createdAt as string | undefined) ?? new Date().toISOString()})
      RETURNING *`;
    return r;
  }
  const moved = (label: string) => ({ personName: "Ada Lane", from: { employerName: "Acme Corp" }, to: { employerName: "Newco", employerDomain: "newco.example", title: "Director" }, prospect: { label, inHubSpot: false, accountName: "Newco" } });

  describe("alerts", () => {
    it("raises the right event type per signal and records a notification event for each", async () => {
      const rows = [await signal("person_moved", moved("new_prospect")), await signal("person_moved", moved("existing_account")), await signal("new_target_person", { personName: "Bo", accountName: "Lakeside" })];
      const { getSignalRows } = { getSignalRows: async () => t.sql`SELECT * FROM gtm_signals ORDER BY created_at` };
      const all = await getSignalRows();
      const typed = all.map((r) => ({ ...r, orgId: r.org_id, type: r.type, subject: r.subject, id: r.id })) as never;
      expect((await svc.notifySignals(orgId, typed)).events).toBe(3);
      const events = await t.sql`SELECT event_type, entity_type, title FROM notification_events ORDER BY event_type`;
      expect(events.map((e) => e.event_type)).toEqual(["gtm_buyer_moved", "gtm_new_prospect", "gtm_new_target_person"]);
      expect(events.find((e) => e.event_type === "gtm_new_prospect")?.title).toBe("Ada Lane moved from Acme Corp to Newco as Director");
      void rows;
    });

    it("fires an org alert rule that asks for new prospects, through the shared dispatcher", async () => {
      await t.sql`INSERT INTO alerts (org_id, name, type, config, channels) VALUES (${orgId}, 'New prospects', 'event_rule',
        ${t.sql.json({ eventTypes: ["gtm_new_prospect"], severity: "all", cooldownMinutes: 0 })}, ${t.sql.json(["in_app"])})`;
      const s = await signal("person_moved", moved("new_prospect"));
      await svc.notifySignals(orgId, [{ ...s, orgId: s.org_id, id: s.id, type: s.type, subject: s.subject }] as never);
      const sent = await t.sql`SELECT source_type, title, message, status FROM automation_alerts WHERE org_id = ${orgId}`;
      expect(sent.length).toBeGreaterThan(0);
      expect(sent[0].title).toMatch(/Ada Lane moved/);
      expect(sent[0].message).toMatch(/not a customer and has no open deal/);
      const [inApp] = await t.sql`SELECT entity_type FROM notifications WHERE org_id = ${orgId}`;
      expect(inApp?.entity_type).toBe("gtm_signal");
    });
  });

  describe("the inbox", () => {
    it("puts this week's new prospects first, then everything newest first", async () => {
      await signal("person_moved", moved("new_prospect"), { createdAt: "2025-01-01T00:00:00.000Z" });
      await signal("title_changed", { personName: "Cy", from: { title: "A" }, to: { title: "B", employerName: "X" } });
      await signal("person_moved", moved("new_prospect"), { createdAt: new Date(Date.now() - 86_400_000).toISOString() });
      const { signals, total } = await svc.listSignals(orgId);
      expect(total).toBe(3);
      expect(signals.map((s) => s.type)).toEqual(["person_moved", "title_changed", "person_moved"]);
      expect(signals[0]).toMatchObject({ isNewProspect: true });
      expect(signals[2].createdAt.startsWith("2025-01-01")).toBe(true);
    });

    it("explains each signal, shows owner names and links to HubSpot", async () => {
      await signal("person_moved", moved("new_prospect"), { contact: "c-1", evidence: { observedAt: "2026-11-06T12:00:00.000Z", previousObservedAt: "2026-10-06T12:00:00.000Z", match: { found: false, note: "No HubSpot company found for newco.example" } } });
      const [s] = (await svc.listSignals(orgId)).signals;
      expect(s).toMatchObject({
        title: "Ada Lane moved from Acme Corp to Newco as Director",
        ownerName: "Jane Doe",
        hubspotUrl: "https://app.hubspot.com/contacts/12345678/contact/c-1",
        matchNote: "No HubSpot company found for newco.example",
        previousObservedAt: "2026-10-06T12:00:00.000Z",
      });
      expect(s.why).toMatch(/not a customer and has no open deal/);
    });

    it("names an owner missing from HubSpot's active owners as inactive, never as unassigned", async () => {
      await seedCrmObjects(t.sql, orgId, "contacts", [{ hubspotId: "c-gone", properties: { firstname: "Old", hubspot_owner_id: "own-archived" } }]);
      await signal("title_changed", { personName: "Old", from: {}, to: {} }, { contact: "c-gone" });
      expect((await svc.listSignals(orgId)).signals[0].ownerName).toBe("Owner no longer active in HubSpot");
      expect((await svc.signalFilterOptions(orgId)).owners).toEqual([{ id: "own-archived", name: "Owner no longer active in HubSpot" }]);
      expect((await svc.signalFilterOptions(orgId)).allSignals).toBe(1);
      expect((await svc.signalFilterOptions(otherOrgId)).allSignals).toBe(0);
    });

    it("filters by type and owner", async () => {
      await signal("person_moved", moved("new_prospect"), { contact: "c-1" });
      await signal("new_target_person", { personName: "Bo", accountName: "Lakeside" });
      expect((await svc.listSignals(orgId, { type: "new_target_person" })).total).toBe(1);
      expect((await svc.listSignals(orgId, { ownerId: "own-1" })).signals.map((s) => s.type)).toEqual(["person_moved"]);
    });

    it("shows nothing of another org's signals", async () => {
      await signal("person_moved", moved("new_prospect"));
      expect((await svc.listSignals(otherOrgId)).total).toBe(0);
      const [s] = (await svc.listSignals(orgId)).signals;
      await expect(svc.dismissSignal(otherOrgId, s.id, null, "no")).rejects.toThrow(/No such signal/);
    });
  });

  describe("actions", () => {
    it("dismisses only with a reason", async () => {
      const s = await signal("title_changed", { personName: "Cy", from: {}, to: {} });
      await expect(svc.dismissSignal(orgId, String(s.id), userId, " ")).rejects.toThrow(/Say why/);
      await svc.dismissSignal(orgId, String(s.id), userId, "Already in touch");
      expect((await svc.listSignals(orgId, { status: "dismissed" })).signals[0]).toMatchObject({ dismissReason: "Already in touch" });
    });

    it("adds a move's new employer to an account list and the contact to a people list", async () => {
      const s = await signal("person_moved", moved("new_prospect"), { contact: "c-1" });
      const [acc] = await t.sql`INSERT INTO gtm_lists (org_id, kind, name) VALUES (${orgId}, 'account', 'Prospects') RETURNING id`;
      const [ppl] = await t.sql`INSERT INTO gtm_lists (org_id, kind, name) VALUES (${orgId}, 'person', 'People') RETURNING id`;
      expect(await svc.addSignalToList(orgId, String(s.id), userId, String(acc.id))).toEqual({ added: 1 });
      expect((await t.sql`SELECT name, domain FROM gtm_list_members WHERE list_id = ${acc.id}`)[0]).toEqual({ name: "Newco", domain: "newco.example" });
      expect(await svc.addSignalToList(orgId, String(s.id), userId, String(ppl.id))).toEqual({ added: 1 });
      expect((await svc.listSignals(orgId)).signals[0].status).toBe("actioned");
    });

    it("never puts an Apollo-only person on a people list", async () => {
      const s = await signal("new_target_person", { personName: "Bo", accountName: "Lakeside", providerId: "ap-1" });
      const [ppl] = await t.sql`INSERT INTO gtm_lists (org_id, kind, name) VALUES (${orgId}, 'person', 'People') RETURNING id`;
      await expect(svc.addSignalToList(orgId, String(s.id), userId, String(ppl.id))).rejects.toThrow(/Only HubSpot contacts/);
    });

    describe("revealing a new person's work email (paid)", () => {
      const fake = (email: string) =>
        ({
          async enrichPeople() {
            return { items: [{ providerId: "ap-1", email, firstName: null, lastName: null, fullName: null, title: null, seniority: null, department: null, emailStatus: "verified", linkedinUrl: null, countryCode: "US", companyDomain: null, companyName: null, raw: {} }], nextCursor: null, totalEstimate: 1, cost: { unit: "credit", quantity: 1 } };
          },
        }) as unknown as GtmProvider;

      it("refuses without a cap and spends nothing", async () => {
        const s = await signal("new_target_person", { personName: "Bo", accountName: "Lakeside", providerId: "ap-1" });
        await expect(svc.revealSignal(orgId, String(s.id), userId, fake("bo@lakeside.example"))).rejects.toThrow(/No monthly credit cap/);
      });

      it("reserves under the reveals scope, stores the email, and never charges twice", async () => {
        await t.sql`INSERT INTO gtm_credit_policies (org_id, provider, monthly_cap) VALUES (${orgId}, 'apollo', 100)`;
        const s = await signal("new_target_person", { personName: "Bo", accountName: "Lakeside", providerId: "ap-1" });
        expect(await svc.revealSignal(orgId, String(s.id), userId, fake("bo@lakeside.example"))).toEqual({ email: "bo@lakeside.example", credits: 1 });
        expect(await svc.revealSignal(orgId, String(s.id), userId, fake("bo@lakeside.example"))).toEqual({ email: "bo@lakeside.example", credits: 0 });
        const ledger = await t.sql`SELECT scope_type, scope_id, entry_type FROM gtm_credit_ledger ORDER BY created_at`;
        expect(ledger).toEqual([
          { scope_type: "reveal", scope_id: "reveals", entry_type: "reserve" },
          { scope_type: "reveal", scope_id: "reveals", entry_type: "settle" },
        ]);
        expect((await svc.listSignals(orgId)).signals[0]).toMatchObject({ revealedEmail: "bo@lakeside.example", canReveal: false, credits: 1 });
      });
    });
  });
});
