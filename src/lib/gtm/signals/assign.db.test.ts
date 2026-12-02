// @vitest-environment node
/**
 * Signal routing to HubSpot owners against a real database.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/lib/gtm/signals/assign.db.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedCrmObjects, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";
import type { NotificationPayload, TransportConfig, TransportResult } from "@/lib/automation/transports/types";

const sent: { payload: NotificationPayload; config: TransportConfig }[] = [];
let emailResult: TransportResult["status"] = "sent";
vi.mock("@/lib/automation/transports/email", () => ({
  sendEmail: vi.fn(async (payload: NotificationPayload, config: TransportConfig) => {
    sent.push({ payload, config });
    return { success: emailResult === "sent", status: emailResult };
  }),
}));

describe.skipIf(!hasTestDb)("GTM signal routing", () => {
  let t: TestDatabase;
  let appDb: typeof import("@/lib/db");
  let assign: typeof import("./assign");
  let svc: typeof import("./service");
  let routing: typeof import("./routing");
  let orgId: string;
  let otherOrgId: string;
  let mappedUserId: string;
  let otherUserId: string;

  const owners = [
    { id: "own-deal", firstName: "Dee", lastName: "Deal", email: "dee@acme.test" },
    { id: "own-contact", firstName: "Cal", lastName: "Contact", email: "cal@acme.test" },
    { id: "own-company", firstName: "Kim", lastName: "Company", email: "kim@acme.test" },
    { id: "own-pool-1", firstName: "Pat", lastName: "Pool", email: "pat@acme.test" },
    { id: "own-pool-2", firstName: "Quinn", lastName: "Pool", email: "quinn@acme.test" },
    { id: "own-noemail", firstName: "Nora", lastName: "Noemail" },
  ];

  const row = (over: Record<string, unknown> = {}) => ({
    orgId,
    type: "new_target_person",
    hubspotCompanyId: "co-1",
    subject: { personName: "Ada Lane", title: "Sales Director", accountName: "Lakeside" },
    evidence: {},
    ...over,
  });

  beforeAll(async () => {
    t = await createTestDatabase("revops_gtm_routing");
    appDb = await bindAppDb(t.url);
    assign = await import("./assign");
    svc = await import("./service");
    routing = await import("./routing");
    orgId = await seedOrg(t.sql, { name: "Routing Org", hubId: "12345678" });
    otherOrgId = await seedOrg(t.sql, { name: "Other" });
    mappedUserId = await seedUser(t.sql, orgId, { role: "manager", email: "cal.app@acme.test" });
    otherUserId = await seedUser(t.sql, orgId, { role: "admin" });
    await t.sql`UPDATE users SET hubspot_owner_id = 'own-contact' WHERE id = ${mappedUserId}`;
    await t.sql`INSERT INTO app_config (key, value) VALUES (${`hubspot_owners:${orgId}`}, ${JSON.stringify({ owners })})`;
    await seedCrmObjects(t.sql, orgId, "contacts", [
      { hubspotId: "c-owned", properties: { firstname: "Ada", hubspot_owner_id: "own-contact" } },
      { hubspotId: "c-ghost", properties: { firstname: "Gus", hubspot_owner_id: "own-archived" } },
      { hubspotId: "c-noemail", properties: { firstname: "Nia", hubspot_owner_id: "own-noemail" } },
      { hubspotId: "c-unowned", properties: { firstname: "Uma" } },
    ]);
    await seedCrmObjects(t.sql, orgId, "companies", [
      { hubspotId: "co-1", properties: { name: "Lakeside", hubspot_owner_id: "own-company" } },
      { hubspotId: "co-unowned", properties: { name: "Nobody's" } },
    ]);
  }, 120_000);

  afterAll(async () => {
    await appDb?.client?.end?.({ timeout: 5 }).catch(() => {});
    await t?.drop();
  });

  beforeEach(async () => {
    sent.length = 0;
    emailResult = "sent";
    await t.sql`DELETE FROM gtm_signals`;
    await t.sql`DELETE FROM gtm_routing_settings`;
    await t.sql`DELETE FROM notifications`;
    await t.sql`DELETE FROM notification_events`;
  });

  it("assigns a deal signal to the deal owner and a contact signal to the contact owner, shown by name", async () => {
    const [deal, contact] = await assign.insertSignals(orgId, [
      row({ type: "deal_contact_left", hubspotContactId: "c-owned", dealOwnerId: "own-deal" }),
      row({ type: "person_moved", hubspotContactId: "c-owned", subject: { personName: "Ada Lane", prospect: { label: "existing_account" } } }),
    ]);
    expect([deal.assignedOwnerId, deal.assignmentReason]).toEqual(["own-deal", "deal_owner"]);
    expect([contact.assignedOwnerId, contact.assignmentReason]).toEqual(["own-contact", "contact_owner"]);
    const inbox = await svc.listSignals(orgId, {});
    expect(inbox.signals.find((s) => s.id === contact.id)?.assigneeName).toBe("Cal Contact");
  });

  it("routes an archived or email-less owner's signal to the pool with the reason on the signal", async () => {
    await assign.saveRoutingSettings(orgId, null, { poolOwnerIds: ["own-pool-1"] });
    const [ghost, noEmail] = await assign.insertSignals(orgId, [row({ hubspotContactId: "c-ghost" }), row({ hubspotContactId: "c-noemail" })]);
    expect([ghost.assignedOwnerId, ghost.assignmentNote]).toEqual(["own-pool-1", "Owner no longer active in HubSpot"]);
    expect([noEmail.assignedOwnerId, noEmail.assignmentNote]).toEqual(["own-pool-1", "HubSpot owner Nora Noemail has no email address"]);
    const view = (await svc.listSignals(orgId, {})).signals.find((s) => s.id === ghost.id);
    expect(view?.assignmentNote).toBe("Owner no longer active in HubSpot");
  });

  it("keeps rotating the pool across separate inserts", async () => {
    await assign.saveRoutingSettings(orgId, null, { poolOwnerIds: ["own-pool-1", "own-pool-2"] });
    const unowned = () => row({ hubspotCompanyId: "co-unowned" });
    const first = await assign.insertSignals(orgId, [unowned(), unowned(), unowned()]);
    const second = await assign.insertSignals(orgId, [unowned()]);
    expect([...first, ...second].map((s) => s.assignedOwnerId)).toEqual(["own-pool-1", "own-pool-2", "own-pool-1", "own-pool-2"]);
  });

  it("leaves unowned signals unassigned with no pool, and counts them for managers", async () => {
    const [s] = await assign.insertSignals(orgId, [row({ hubspotCompanyId: "co-unowned" })]);
    expect([s.assignedOwnerId, s.assignmentReason]).toEqual([null, "unassigned"]);
    expect(sent).toHaveLength(0);
    expect((await svc.signalCounts(orgId, null)).unassigned).toBe(1);
  });

  it("dates each signal in business days in the routing timezone", async () => {
    const fri = new Date("2026-11-06T16:00:00Z");
    const [utc] = await assign.insertSignals(orgId, [row({ type: "person_moved", subject: { personName: "A", prospect: { label: "new_prospect" } } })], fri);
    expect(utc.dueAt?.toISOString()).toBe("2026-11-10T16:00:00.000Z");
    await assign.saveRoutingSettings(orgId, null, { timezone: "America/New_York" });
    const thuNight = new Date("2026-11-06T04:30:00Z"); // Thursday 23:30 in New York
    const [ny] = await assign.insertSignals(orgId, [row({ type: "person_moved", subject: { personName: "A", prospect: { label: "new_prospect" } } })], thuNight);
    expect(ny.dueAt?.toISOString()).toBe(routing.businessDueAt(thuNight, 2, "America/New_York").toISOString());
    expect(ny.dueAt?.toISOString()).toBe("2026-11-10T04:30:00.000Z");
  });

  it("emails the owner once on assignment, to that owner only", async () => {
    const [s] = await assign.insertSignals(orgId, [row({ hubspotContactId: "c-owned" })]);
    expect(sent.map((m) => m.config.emailRecipients)).toEqual([["cal@acme.test"]]);
    expect(sent[0].payload.title).toContain("Ada Lane");
    await assign.deliverAssignmentEmails(orgId, [s.id]);
    await assign.sweepSignalDeadlines(new Date(), orgId);
    expect(sent).toHaveLength(1);
    const inApp = await t.sql`SELECT user_id FROM notifications WHERE source_id = ${s.id}`;
    expect(inApp.map((n) => n.user_id)).toEqual([mappedUserId]);
    expect(inApp.some((n) => n.user_id === otherUserId)).toBe(false);
  });

  it("releases a failed assignment email so the sweep retries it", async () => {
    emailResult = "failed";
    const [s] = await assign.insertSignals(orgId, [row({ hubspotContactId: "c-owned" })]);
    const [after] = await t.sql`SELECT assignment_notified_at FROM gtm_signals WHERE id = ${s.id}`;
    expect(after.assignment_notified_at).toBeNull();
    emailResult = "sent";
    await assign.sweepSignalDeadlines(new Date(), orgId);
    expect(sent.filter((m) => m.payload.sourceId === s.id)).toHaveLength(2);
    const [done] = await t.sql`SELECT assignment_notified_at FROM gtm_signals WHERE id = ${s.id}`;
    expect(done.assignment_notified_at).not.toBeNull();
  });

  it("marks a signal overdue and emails its owner exactly once", async () => {
    const created = new Date(Date.now() - 30 * 86_400_000);
    const [s] = await assign.insertSignals(orgId, [row({ hubspotContactId: "c-owned" })], created);
    sent.length = 0;
    const late = new Date(s.dueAt!.getTime() + 60_000);
    await assign.sweepSignalDeadlines(late, orgId);
    await assign.sweepSignalDeadlines(new Date(late.getTime() + 3_600_000), orgId);
    expect(sent.map((m) => [m.payload.title.startsWith("Overdue:"), m.config.emailRecipients])).toEqual([[true, ["cal@acme.test"]]]);
    expect((await svc.listSignals(orgId, {})).signals[0].overdue).toBe(true);
  });

  it("does not mark an actioned signal overdue", async () => {
    const [s] = await assign.insertSignals(orgId, [row({ hubspotContactId: "c-owned" })], new Date("2026-11-02T09:00:00Z"));
    await svc.dismissSignal(orgId, s.id, null, "Already in touch");
    sent.length = 0;
    await assign.sweepSignalDeadlines(new Date("2026-12-01T00:00:00Z"), orgId);
    expect(sent).toHaveLength(0);
  });

  it("reassigns to another owner and emails the new owner", async () => {
    const [s] = await assign.insertSignals(orgId, [row({ hubspotContactId: "c-owned" })]);
    sent.length = 0;
    const r = await assign.reassignSignal(orgId, s.id, "own-company");
    expect(r).toEqual({ from: "own-contact", to: "own-company" });
    expect(sent.map((m) => m.config.emailRecipients)).toEqual([["kim@acme.test"]]);
  });

  it("tells the new owner of an already-overdue signal that it is overdue, once", async () => {
    const [s] = await assign.insertSignals(orgId, [row({ hubspotContactId: "c-owned" })], new Date(Date.now() - 30 * 86_400_000));
    await assign.sweepSignalDeadlines(new Date(), orgId); // Cal gets the overdue reminder
    sent.length = 0;
    await assign.reassignSignal(orgId, s.id, "own-company");
    await assign.sweepSignalDeadlines(new Date(), orgId);
    expect(sent.map((m) => [m.payload.title.startsWith("Overdue:"), m.config.emailRecipients])).toEqual([[true, ["kim@acme.test"]]]);
    expect(sent[0].payload.message).toContain("It was due");
  });

  it("refuses to reassign another org's signal or to an owner not in HubSpot", async () => {
    const [s] = await assign.insertSignals(orgId, [row({ hubspotContactId: "c-owned" })]);
    await expect(assign.reassignSignal(otherOrgId, s.id, "own-company")).rejects.toMatchObject({ status: 404 });
    await expect(assign.reassignSignal(orgId, s.id, "own-nobody")).rejects.toThrow(/not in HubSpot/);
    const [unchanged] = await t.sql`SELECT assigned_owner_id FROM gtm_signals WHERE id = ${s.id}`;
    expect(unchanged.assigned_owner_id).toBe("own-contact");
  });

  it("applies a changed deadline to new signals only", async () => {
    const at = new Date("2026-11-09T09:00:00Z"); // Monday
    const [before] = await assign.insertSignals(orgId, [row({ type: "title_changed", hubspotContactId: "c-owned" })], at);
    await assign.saveRoutingSettings(orgId, null, { deadlineDays: { title_changed: 1 } });
    const [after] = await assign.insertSignals(orgId, [row({ type: "title_changed", hubspotContactId: "c-owned" })], at);
    const [old] = await t.sql`SELECT due_at FROM gtm_signals WHERE id = ${before.id}`;
    expect((old.due_at as Date).toISOString()).toBe("2026-11-16T09:00:00.000Z");
    expect(after.dueAt?.toISOString()).toBe("2026-11-10T09:00:00.000Z");
  });

  it("stops emailing an opted-out owner but keeps assigning to them", async () => {
    await assign.saveRoutingSettings(orgId, null, { emailOffOwnerIds: ["own-contact"] });
    const [s] = await assign.insertSignals(orgId, [row({ hubspotContactId: "c-owned" })]);
    expect(s.assignedOwnerId).toBe("own-contact");
    expect(sent).toHaveLength(0);
  });

  it("lists an owner's open signals with overdue ones first and counts them", async () => {
    const recent = new Date();
    const old = new Date(recent.getTime() - 30 * 86_400_000);
    const [fresh] = await assign.insertSignals(orgId, [row({ hubspotContactId: "c-owned", subject: { personName: "Fresh" } })], recent);
    const [late] = await assign.insertSignals(orgId, [row({ hubspotContactId: "c-owned", subject: { personName: "Late" } })], old);
    await assign.insertSignals(orgId, [row({ hubspotCompanyId: "co-1" })], recent); // Kim's, not Cal's
    const mine = await svc.listSignals(orgId, { assignedTo: "own-contact", status: "new" });
    expect(mine.signals.map((s) => s.id)).toEqual([late.id, fresh.id]);
    expect(mine.signals.map((s) => s.overdue)).toEqual([true, false]);
    expect(await svc.signalCounts(orgId, "own-contact")).toMatchObject({ mine: 2, mineOverdue: 1 });
  });

  it("routes signals raised before routing existed without emailing anyone", async () => {
    await t.sql`INSERT INTO gtm_signals (org_id, type, hubspot_contact_id, subject, evidence, assignment_notified_at, overdue_notified_at, created_at)
                VALUES (${orgId}, 'title_changed', 'c-owned', ${t.sql.json({ personName: "Old" })}, '{}'::jsonb, now(), now(), now() - interval '30 days')`;
    const [res] = await assign.sweepSignalDeadlines(new Date(), orgId);
    expect(res.routed).toBe(1);
    const [legacy] = await t.sql`SELECT assigned_owner_id, due_at FROM gtm_signals`;
    expect(legacy.assigned_owner_id).toBe("own-contact");
    expect(legacy.due_at).not.toBeNull();
    expect(sent).toHaveLength(0);
  });

  it("validates settings at input time", async () => {
    await expect(assign.saveRoutingSettings(orgId, null, { poolOwnerIds: ["own-nobody"] })).rejects.toThrow(/not found in HubSpot/);
    await expect(assign.saveRoutingSettings(orgId, null, { timezone: "Nowhere/Land" })).rejects.toThrow(/timezone/);
  });
});
