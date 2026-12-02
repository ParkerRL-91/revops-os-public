// @vitest-environment node
/**
 * Response by owner against a real database.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/lib/gtm/reports/owners.db.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedCrmObjects, seedOrg, type TestDatabase } from "@/test/test-db";

vi.mock("@/lib/automation/transports/email", () => ({ sendEmail: vi.fn(async () => ({ success: true, status: "sent" })) }));

describe.skipIf(!hasTestDb)("GTM response by owner", () => {
  let t: TestDatabase;
  let appDb: typeof import("@/lib/db");
  let owners: typeof import("./owners");
  let assign: typeof import("../signals/assign");
  let reports: typeof import("./service");
  let orgId: string;
  let otherOrgId: string;
  const now = new Date("2026-11-20T12:00:00Z"); // Friday

  beforeAll(async () => {
    t = await createTestDatabase("revops_gtm_owner_report");
    appDb = await bindAppDb(t.url);
    owners = await import("./owners");
    assign = await import("../signals/assign");
    reports = await import("./service");
    orgId = await seedOrg(t.sql, { name: "Owner Report Org" });
    otherOrgId = await seedOrg(t.sql, { name: "Other" });
    const cache = { owners: [{ id: "own-a", firstName: "Ann", lastName: "Able", email: "ann@x.test" }, { id: "own-b", firstName: "Ben", lastName: "Baker", email: "ben@x.test" }] };
    await t.sql`INSERT INTO app_config (key, value) VALUES (${`hubspot_owners:${orgId}`}, ${JSON.stringify(cache)})`;
    await seedCrmObjects(t.sql, orgId, "contacts", [
      { hubspotId: "c-a", properties: { hubspot_owner_id: "own-a" } },
      { hubspotId: "c-b", properties: { hubspot_owner_id: "own-b" } },
    ]);
  }, 120_000);

  afterAll(async () => {
    await appDb?.client?.end?.({ timeout: 5 }).catch(() => {});
    await t?.drop();
  });

  beforeEach(async () => {
    await t.sql`DELETE FROM gtm_signals`;
  });

  const signal = (contact: string | null, over: Record<string, unknown> = {}) => ({
    orgId,
    type: "title_changed",
    hubspotContactId: contact,
    hubspotCompanyId: null,
    subject: { personName: "Ada", from: { title: "A" }, to: { title: "B", employerName: "Lakeside" } },
    evidence: {},
    ...over,
  });

  /** Mon 9 Nov 09:00 → due Mon 16 Nov 09:00 (5 business days). */
  const created = new Date("2026-11-09T09:00:00Z");

  async function seedMix() {
    const [aOnTime, aLate, aOpenOverdue, bOpen] = await assign.insertSignals(
      orgId,
      [signal("c-a"), signal("c-a"), signal("c-a"), signal("c-b")],
      created
    );
    await assign.insertSignals(orgId, [signal(null)], created);
    // Actioned Tue 10 Nov 09:00 — on time, 24 business hours after creation.
    await t.sql`UPDATE gtm_signals SET status = 'actioned', acted_at = '2026-11-10 09:00:00' WHERE id = ${aOnTime.id}`;
    // Actioned Wed 18 Nov 09:00 — after the deadline; 7 business days = 168 business hours.
    await t.sql`UPDATE gtm_signals SET status = 'actioned', acted_at = '2026-11-18 09:00:00' WHERE id = ${aLate.id}`;
    // B's signal is still open but due later.
    await t.sql`UPDATE gtm_signals SET due_at = '2026-11-25 09:00:00' WHERE id = ${bOpen.id}`;
    return { aOnTime, aLate, aOpenOverdue, bOpen };
  }

  it("counts received, actioned within deadline and overdue per owner, with the business-hour median", async () => {
    await seedMix();
    const report = await owners.ownerResponseReport(orgId, 12, now);
    const ann = report.rows.find((r) => r.ownerId === "own-a")!;
    expect(ann).toMatchObject({ ownerName: "Ann Able", received: 3, actionedInTime: 1, overdue: 1, medianHoursToAction: 96 });
    expect(report.rows.find((r) => r.ownerId === "own-b")).toMatchObject({ ownerName: "Ben Baker", received: 1, actionedInTime: 0, overdue: 0, medianHoursToAction: null });
    expect(report.rows.find((r) => r.ownerId === owners.UNASSIGNED)).toMatchObject({ ownerName: "No owner", received: 1, overdue: 1 });
  });

  it("every count equals the number of rows its drill-down returns (footing)", async () => {
    await seedMix();
    const report = await owners.ownerResponseReport(orgId, 12, now);
    for (const row of report.rows) {
      for (const [metric, value] of [["received", row.received], ["actioned_in_time", row.actionedInTime], ["overdue", row.overdue]] as const) {
        const drill = await owners.ownerResponseSignals(orgId, row.ownerId, metric, 12, now);
        expect(drill.length, `${row.ownerName} ${metric}`).toBe(value);
      }
    }
    const total = report.rows.reduce((n, r) => n + r.received, 0);
    const [{ n }] = await t.sql`SELECT count(*)::int AS n FROM gtm_signals WHERE org_id = ${orgId}`;
    expect(total).toBe(n);
  });

  it("shows only the caller org's owners", async () => {
    await seedMix();
    expect((await owners.ownerResponseReport(otherOrgId, 12, now)).rows).toEqual([]);
  });

  it("lists each owner's overdue count in the weekly digest", async () => {
    const [late] = await assign.insertSignals(orgId, [signal("c-a")], new Date(Date.now() - 30 * 86_400_000));
    expect(late.assignedOwnerId).toBe("own-a");
    const digest = await reports.buildWeeklyDigest(orgId, new Date());
    expect(digest.message).toContain("Signals past their deadline, by owner:");
    expect(digest.message).toContain("- Ann Able: 1 overdue");
  });
});
