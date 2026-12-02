// @vitest-environment node
/**
 * Monitoring reports and the weekly digest against a real database.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/lib/gtm/reports/service.db.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, type TestDatabase } from "@/test/test-db";

const NOW = new Date("2026-11-11T09:00:00.000Z"); // a Wednesday; the current week starts Mon 2026-11-09
const LAST_WEEK = "2026-11-02";

describe.skipIf(!hasTestDb)("GTM monitoring reports", () => {
  let t: TestDatabase;
  let appDb: typeof import("@/lib/db");
  let svc: typeof import("./service");
  let orgId: string;
  let otherOrgId: string;
  let monitorId: string;

  beforeAll(async () => {
    t = await createTestDatabase("revops_gtm_reports");
    appDb = await bindAppDb(t.url);
    svc = await import("./service");
    orgId = await seedOrg(t.sql, { name: "Reports Org" });
    otherOrgId = await seedOrg(t.sql, { name: "Other" });
    const [list] = await t.sql`INSERT INTO gtm_lists (org_id, kind, name) VALUES (${orgId}, 'person', 'Buyers') RETURNING id`;
    const [m] = await t.sql`INSERT INTO gtm_monitors (org_id, list_id, kind, name, cadence) VALUES (${orgId}, ${list.id}, 'job_changes', 'Buyer moves', 'weekly') RETURNING id`;
    monitorId = String(m.id);
  }, 120_000);

  afterAll(async () => {
    await appDb?.client?.end?.({ timeout: 5 }).catch(() => {});
    await t?.drop();
  });

  beforeEach(async () => {
    await t.sql`DELETE FROM gtm_signals`;
    await t.sql`DELETE FROM gtm_credit_ledger`;
    await t.sql`DELETE FROM gtm_credit_budget_periods`;
    await t.sql`DELETE FROM gtm_credit_budgets`;
    await t.sql`DELETE FROM automation_alerts`;
    await t.sql`DELETE FROM notifications`;
    await t.sql`DELETE FROM alerts`;
    await t.sql`DELETE FROM app_config WHERE key LIKE 'gtm_digest_week:%'`;
  });

  const moved = (label: string, name = "Ada Lane") => ({ personName: name, from: { employerName: "Acme Corp" }, to: { employerName: "Newco", title: "Director" }, prospect: { label } });
  async function signal(type: string, subject: object, createdAt: string, status = "new", org = orgId) {
    await t.sql`INSERT INTO gtm_signals (org_id, monitor_id, type, subject, evidence, status, created_at)
      VALUES (${org}, ${org === orgId ? monitorId : null}, ${type}, ${t.sql.json(subject as never)}, '{}'::jsonb, ${status}, ${createdAt})`;
  }
  async function spend(actual: number, createdAt: string, scopeType = "monitor", entry = "settle", org = orgId) {
    await t.sql`INSERT INTO gtm_credit_ledger (org_id, provider, scope_type, scope_id, entry_type, estimated, actual, created_at)
      VALUES (${org}, 'apollo', ${scopeType}, ${scopeType === "monitor" ? monitorId : "reveals"}, ${entry}, ${actual}, ${actual}, ${createdAt})`;
  }

  async function seedTwoWeeks() {
    await signal("person_moved", moved("new_prospect"), "2026-11-03T10:00:00Z", "actioned");
    await signal("person_moved", moved("new_prospect", "Bo Bench"), "2026-11-04T10:00:00Z", "new");
    await signal("title_changed", { personName: "Cy", from: { title: "A" }, to: { title: "B", employerName: "X" } }, "2026-11-05T10:00:00Z", "dismissed");
    await signal("new_target_people_count", { accountName: "Lakeside", count: 3 }, "2026-11-06T10:00:00Z", "new");
    await signal("person_moved", moved("existing_account", "Dee"), "2026-11-10T10:00:00Z", "actioned");
    await spend(6, "2026-11-03T09:00:00Z");
    await spend(2, "2026-11-05T09:00:00Z", "reveal");
    await spend(4, "2026-11-10T09:00:00Z");
    await spend(99, "2026-11-10T09:00:00Z", "monitor", "reserve"); // reservations are not spend
    await spend(50, "2026-11-04T09:00:00Z", "run"); // play runs are not monitoring spend
    await signal("person_moved", moved("new_prospect"), "2026-11-03T10:00:00Z", "actioned", otherOrgId);
    await spend(500, "2026-11-03T09:00:00Z", "monitor", "settle", otherOrgId);
  }

  describe("the report", () => {
    it("counts signals by week and type, with credits per actioned signal", async () => {
      await seedTwoWeeks();
      const r = await svc.gtmReport(orgId, 12, NOW);
      expect(r.weeks).toEqual([
        { weekStart: "2026-11-09", signals: 1, actioned: 1, dismissed: 0, credits: 4, creditsPerActioned: 4 },
        { weekStart: LAST_WEEK, signals: 4, actioned: 1, dismissed: 1, credits: 8, creditsPerActioned: 8 },
      ]);
      expect(r.rows.filter((x) => x.weekStart === LAST_WEEK).map((x) => [x.type, x.signals])).toEqual([
        ["person_moved", 2],
        ["title_changed", 1],
        ["new_target_people_count", 1],
      ]);
      expect(r.totals).toEqual({ signals: 5, actioned: 2, dismissed: 1, credits: 12, creditsPerActioned: 6 });
    });

    it("foots: every total equals the sum of its rows and every count equals its drill-down", async () => {
      await seedTwoWeeks();
      const r = await svc.gtmReport(orgId, 12, NOW);
      for (const w of r.weeks) {
        const rows = r.rows.filter((x) => x.weekStart === w.weekStart);
        expect(rows.reduce((n, x) => n + x.signals, 0)).toBe(w.signals);
        expect(rows.reduce((n, x) => n + x.actioned, 0)).toBe(w.actioned);
        expect((await svc.reportSignals(orgId, { weekStart: w.weekStart })).length).toBe(w.signals);
        expect((await svc.reportSignals(orgId, { weekStart: w.weekStart, status: "actioned" })).length).toBe(w.actioned);
        expect((await svc.reportCredits(orgId, w.weekStart)).reduce((n, c) => n + c.credits, 0)).toBe(w.credits);
        for (const row of rows) {
          expect((await svc.reportSignals(orgId, { weekStart: w.weekStart, type: row.type })).length).toBe(row.signals);
          expect((await svc.reportSignals(orgId, { weekStart: w.weekStart, type: row.type, status: "dismissed" })).length).toBe(row.dismissed);
        }
      }
      expect(r.weeks.reduce((n, w) => n + w.signals, 0)).toBe(r.totals.signals);
      expect(r.weeks.reduce((n, w) => n + w.credits, 0)).toBe(r.totals.credits);
    });

    it("names what each credit was spent on in the drill-down", async () => {
      await seedTwoWeeks();
      expect((await svc.reportCredits(orgId, LAST_WEEK)).map((c) => [c.scope, c.credits])).toEqual([
        ["Email reveals", 2],
        ["Monitor: Buyer moves", 6],
      ]);
    });

    it("shows nothing for an org with no activity, and nothing of another org's", async () => {
      expect(await svc.gtmReport(orgId, 12, NOW)).toEqual({ weeks: [], rows: [], totals: { signals: 0, actioned: 0, dismissed: 0, credits: 0, creditsPerActioned: null } });
      await seedTwoWeeks();
      expect((await svc.reportSignals(otherOrgId, { weekStart: LAST_WEEK })).length).toBe(1);
      expect((await svc.gtmReport(otherOrgId, 12, NOW)).totals.credits).toBe(500);
    });

    it("exports week rows, week totals and the report total to CSV", async () => {
      await seedTwoWeeks();
      const csv = svc.reportCsv(await svc.gtmReport(orgId, 12, NOW)).trim().split("\n");
      expect(csv[0]).toBe("week_start,row,signals,actioned,dismissed,credits,credits_per_actioned");
      expect(csv).toContain("2026-11-09,week_total,1,1,0,4,4");
      expect(csv).toContain(`${LAST_WEEK},title_changed,1,0,1,,`);
      expect(csv.at(-1)).toBe(",report_total,5,2,1,12,6");
    });
  });

  describe("the weekly digest", () => {
    it("summarizes last week: new prospects by name, other moves, new people, and spend against each budget", async () => {
      await seedTwoWeeks();
      await t.sql`INSERT INTO gtm_credit_budgets (org_id, provider, scope_type, scope_id, name, monthly_budget) VALUES (${orgId}, 'apollo', 'monitor', ${monitorId}, 'Buyer moves', 40)`;
      const d = await svc.buildWeeklyDigest(orgId, NOW);
      expect(d).toMatchObject({ weekStart: LAST_WEEK, newProspectCount: 2, buyerMoves: 1, newTargetPeople: 3, credits: 8 });
      expect(d.newProspects).toEqual(["Bo Bench moved from Acme Corp to Newco as Director", "Ada Lane moved from Acme Corp to Newco as Director"]);
      expect(d.monitors).toEqual([{ name: "Buyer moves", used: 0, budget: 40 }]);
      expect(d.message).toMatch(/2 new prospects from buyer moves, 1 other buyer move, and 3 new people/);
    });

    it("sends only to orgs with a GTM alert rule, through that rule's channels, once per week", async () => {
      await seedTwoWeeks();
      await t.sql`INSERT INTO alerts (org_id, name, type, config, channels) VALUES (${orgId}, 'GTM', 'event_rule',
        ${t.sql.json({ eventTypes: ["gtm_new_prospect"], severity: "all", cooldownMinutes: 0 })}, ${t.sql.json(["in_app"])})`;
      await t.sql`INSERT INTO alerts (org_id, name, type, config, channels) VALUES (${otherOrgId}, 'Deals', 'event_rule',
        ${t.sql.json({ eventTypes: ["deal_lost"], severity: "all" })}, ${t.sql.json(["in_app"])})`;
      expect(await svc.sendWeeklyDigests(NOW)).toEqual([{ orgId, status: "sent" }]);
      const [n] = await t.sql`SELECT title, message FROM notifications WHERE org_id = ${orgId}`;
      expect(n.title).toBe(`GTM monitoring for the week of ${LAST_WEEK}`);
      expect(n.message).toMatch(/Credits spent on monitoring and reveals: 8/);
      expect(await svc.sendWeeklyDigests(NOW)).toEqual([{ orgId, status: "skipped", reason: "Already sent for this week" }]);
      expect((await t.sql`SELECT count(*)::int AS n FROM notifications WHERE org_id = ${orgId}`)[0].n).toBe(1);
      expect((await t.sql`SELECT count(*)::int AS n FROM notifications WHERE org_id = ${otherOrgId}`)[0].n).toBe(0);
    });

    it("skips a quiet week instead of sending an empty digest", async () => {
      await t.sql`INSERT INTO alerts (org_id, name, type, config, channels) VALUES (${orgId}, 'GTM', 'event_rule',
        ${t.sql.json({ eventTypes: ["gtm_buyer_moved"], severity: "all" })}, ${t.sql.json(["in_app"])})`;
      expect(await svc.sendWeeklyDigests(NOW)).toEqual([{ orgId, status: "skipped", reason: "Nothing found and nothing spent last week" }]);
    });
  });
});
