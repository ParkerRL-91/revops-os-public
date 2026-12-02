// @vitest-environment node
/**
 * The monitor engine against a real database with a scripted in-process provider.
 * No test reaches Apollo; every paid call goes through the real credit ledger.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/lib/gtm/monitors/engine.db.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedCrmObjects, seedOrg, type TestDatabase } from "@/test/test-db";
import type { GtmProvider, PeopleQuery, PersonRef, ProviderPerson } from "../providers/types";

type Engine = typeof import("./engine");

const NOW = new Date("2026-11-06T12:00:00.000Z");

function person(over: Partial<ProviderPerson>): ProviderPerson {
  return {
    providerId: "p", firstName: null, lastName: null, fullName: "Someone", title: "Sales Director", seniority: null, department: null,
    email: null, emailStatus: "not_revealed", linkedinUrl: null, countryCode: "US", companyDomain: null, companyName: null, raw: {}, ...over,
  };
}

/** A provider whose answers the test scripts: people per domain, and where each email works now. */
function fakeProvider() {
  const state = {
    peopleByDomain: new Map<string, ProviderPerson[]>(),
    jobByEmail: new Map<string, { domain: string; name: string; title: string }>(),
    fail: false,
    calls: { search: 0, match: 0 },
  };
  const provider = {
    key: "apollo",
    adapterVersion: "test",
    capabilities: {} as never,
    verify: async () => ({ ok: true as const, capabilities: {} as never }),
    searchCompanies: async () => ({ items: [], nextCursor: null, totalEstimate: 0, cost: { unit: "credit" as const, quantity: 0 } }),
    async searchPeople(q: PeopleQuery) {
      state.calls.search++;
      if (state.fail) throw new Error("Apollo returned 503");
      const items = (q.organizationDomains ?? []).flatMap((d) => state.peopleByDomain.get(d) ?? []);
      return { items, nextCursor: null, totalEstimate: items.length, cost: { unit: "credit" as const, quantity: 0 } };
    },
    async enrichPeople(refs: PersonRef[]) {
      state.calls.match++;
      if (state.fail) throw new Error("Apollo returned 503");
      const job = state.jobByEmail.get(refs[0].email ?? "");
      const items = job ? [person({ providerId: `m-${refs[0].email}`, fullName: "Matched Person", title: job.title, companyDomain: job.domain, companyName: job.name })] : [];
      return { items, nextCursor: null, totalEstimate: items.length, cost: { unit: "credit" as const, quantity: items.length } };
    },
    estimate: () => ({ unit: "credit" as const, expected: 0, min: 0, max: 0, verified: true, notes: [] }),
  } as unknown as GtmProvider;
  return { provider, state };
}

describe.skipIf(!hasTestDb)("the monitor engine", () => {
  let t: TestDatabase;
  let appDb: typeof import("@/lib/db");
  let engine: Engine;
  let orgId: string;
  let otherOrgId: string;

  beforeAll(async () => {
    t = await createTestDatabase("revops_gtm_monitors");
    appDb = await bindAppDb(t.url);
    engine = await import("./engine");
    orgId = await seedOrg(t.sql, { name: "Monitor Org" });
    otherOrgId = await seedOrg(t.sql, { name: "Other" });
    await seedCrmObjects(t.sql, orgId, "companies", [
      { hubspotId: "co-1", properties: { name: "Acme Corp", domain: "acme.example" } },
      { hubspotId: "co-2", properties: { name: "Lakeside", domain: "lakeside.example" } },
    ]);
    await seedCrmObjects(t.sql, orgId, "contacts", [
      { hubspotId: "c-1", properties: { email: "ada@acme.example", firstname: "Ada", lastname: "Lane" }, associations: { companies: ["co-1"] } },
      { hubspotId: "c-2", properties: { email: "bo@lakeside.example", firstname: "Bo", lastname: "Grant" }, associations: { companies: ["co-2"] } },
      { hubspotId: "c-3", properties: { email: "cy@lakeside.example", firstname: "Cy", lastname: "Shaw" }, associations: { companies: ["co-2"] } },
    ]);
  }, 120_000);

  afterAll(async () => {
    await appDb?.client?.end?.({ timeout: 5 }).catch(() => {});
    await t?.drop();
  });

  beforeEach(async () => {
    await t.sql`DELETE FROM gtm_signals`;
    await t.sql`DELETE FROM gtm_lists`;
    await t.sql`DELETE FROM gtm_credit_ledger`;
    await t.sql`DELETE FROM gtm_credit_budget_periods`;
    await t.sql`DELETE FROM gtm_credit_budgets`;
    await t.sql`DELETE FROM gtm_credit_periods`;
    await t.sql`DELETE FROM gtm_credit_policies`;
    await t.sql`INSERT INTO gtm_credit_policies (org_id, provider, monthly_cap) VALUES (${orgId}, 'apollo', 1000)`;
  });

  const accountList = async (domains: string[]) => {
    const [l] = await t.sql`INSERT INTO gtm_lists (org_id, kind, name) VALUES (${orgId}, 'account', 'Targets') RETURNING id`;
    for (const d of domains) {
      await t.sql`INSERT INTO gtm_list_members (org_id, list_id, member_key, name, domain, source) VALUES (${orgId}, ${l.id}, ${"d:" + d}, ${d}, ${d}, 'manual')`;
    }
    return String(l.id);
  };
  const peopleList = async (contactIds: string[]) => {
    const [l] = await t.sql`INSERT INTO gtm_lists (org_id, kind, name) VALUES (${orgId}, 'person', 'Buyers') RETURNING id`;
    for (const c of contactIds) {
      await t.sql`INSERT INTO gtm_list_members (org_id, list_id, member_key, hubspot_contact_id, source) VALUES (${orgId}, ${l.id}, ${"contact:" + c}, ${c}, 'hubspot')`;
    }
    return String(l.id);
  };
  const deps = (provider: GtmProvider, over: Record<string, unknown> = {}) => ({ now: () => NOW, providerFor: async () => provider, maxMembers: 100, ...over });
  const signals = async () => t.sql`SELECT type, subject, evidence, credits::float AS credits FROM gtm_signals ORDER BY created_at`;

  describe("creating", () => {
    it("matches the monitor type to the list type and requires titles for new-people monitors", async () => {
      const acc = await accountList(["acme.example"]);
      const ppl = await peopleList(["c-1"]);
      await expect(engine.createMonitor({ orgId, userId: null, listId: acc, name: "", kind: "job_changes", monthlyBudget: 5 })).rejects.toThrow(/watch people lists/);
      await expect(engine.createMonitor({ orgId, userId: null, listId: ppl, name: "", kind: "new_people", titles: ["x"] })).rejects.toThrow(/watch account lists/);
      await expect(engine.createMonitor({ orgId, userId: null, listId: acc, name: "", kind: "new_people", titles: [] })).rejects.toThrow(/at least one job title/);
    });

    it("requires a budget before a paid monitor can exist", async () => {
      const ppl = await peopleList(["c-1"]);
      await expect(engine.createMonitor({ orgId, userId: null, listId: ppl, name: "", kind: "job_changes" })).rejects.toThrow(/needs a monthly credit budget/);
    });

    it("estimates per check and per month from members, cadence and the person-match rate", async () => {
      const ppl = await peopleList(["c-1", "c-2", "c-3"]);
      const monthly = await engine.monitorEstimate(orgId, ppl, "job_changes", "monthly");
      expect(monthly).toMatchObject({ members: 3, perCheck: { max: 3, verified: false }, perMonthMax: 3 });
      expect((await engine.monitorEstimate(orgId, ppl, "job_changes", "weekly")).perMonthMax).toBe(14);
      expect((await engine.monitorEstimate(orgId, await accountList(["x.org"]), "new_people", "weekly")).perMonthMax).toBe(0);
    });
  });

  describe("new people at accounts (free)", () => {
    it("baselines first, then signals only newly appeared people, storing nothing about non-storable ones", async () => {
      const { provider, state } = fakeProvider();
      const acc = await accountList(["acme.example"]);
      const { id } = await engine.createMonitor({ orgId, userId: null, listId: acc, name: "", kind: "new_people", titles: ["Sales Director"] });
      state.peopleByDomain.set("acme.example", [person({ providerId: "a", fullName: "Existing US", countryCode: "US" })]);
      const first = await engine.stepMonitor(id, deps(provider));
      expect(first).toMatchObject({ outcome: "completed", membersChecked: 1, signals: 0 });

      state.peopleByDomain.set("acme.example", [
        person({ providerId: "a", countryCode: "US" }),
        person({ providerId: "b", fullName: "Nora Wells", title: "Head of Revenue", countryCode: "AU" }),
        person({ providerId: "c", fullName: "New Dutch", countryCode: "NL" }),
      ]);
      await t.sql`UPDATE gtm_monitors SET next_check_at = ${NOW} WHERE id = ${id}`;
      const second = await engine.stepMonitor(id, deps(provider));
      expect(second).toMatchObject({ outcome: "completed", signals: 2 });
      const sig = await signals();
      expect(sig.map((s) => s.type).sort()).toEqual(["new_target_people_count", "new_target_person"]);
      expect(sig.find((s) => s.type === "new_target_person")?.subject).toMatchObject({ personName: "Nora Wells", title: "Head of Revenue" });
      expect(sig.find((s) => s.type === "new_target_person")?.evidence.previousObservedAt).toBeTruthy();
      expect(JSON.stringify(await t.sql`SELECT state FROM gtm_monitor_snapshots`)).not.toContain('"c"');
      expect(JSON.stringify(sig)).not.toContain("New Dutch");
      const [ledger] = await t.sql`SELECT count(*)::int AS n FROM gtm_credit_ledger`;
      expect(ledger.n).toBe(0);
    });
  });

  describe("job changes (paid)", () => {
    it("reserves under the monitor's budget, baselines, then reports a move and a title change", async () => {
      const { provider, state } = fakeProvider();
      const ppl = await peopleList(["c-1", "c-2"]);
      const { id } = await engine.createMonitor({ orgId, userId: null, listId: ppl, name: "Buyers", kind: "job_changes", monthlyBudget: 50 });
      state.jobByEmail.set("ada@acme.example", { domain: "acme.example", name: "Acme Corp", title: "Sales Director" });
      state.jobByEmail.set("bo@lakeside.example", { domain: "lakeside.example", name: "Lakeside", title: "Account Executive" });
      expect(await engine.stepMonitor(id, deps(provider))).toMatchObject({ outcome: "completed", signals: 0, credits: 2 });
      const scoped = await t.sql`SELECT DISTINCT scope_type, scope_id FROM gtm_credit_ledger`;
      expect(scoped).toEqual([{ scope_type: "monitor", scope_id: id }]);

      state.jobByEmail.set("ada@acme.example", { domain: "globex.example", name: "Globex", title: "Head of Revenue" });
      state.jobByEmail.set("bo@lakeside.example", { domain: "lakeside.example", name: "Lakeside", title: "Lead Account Executive" });
      await t.sql`UPDATE gtm_monitors SET next_check_at = ${NOW} WHERE id = ${id}`;
      expect(await engine.stepMonitor(id, deps(provider))).toMatchObject({ outcome: "completed", signals: 2, credits: 2 });
      const sig = await signals();
      expect(sig.find((s) => s.type === "person_moved")).toMatchObject({ subject: { from: { employerDomain: "acme.example" }, to: { employerDomain: "globex.example", title: "Head of Revenue" } }, credits: 1 });
      expect(sig.find((s) => s.type === "title_changed")?.subject.to.title).toBe("Lead Account Executive");
    });

    it("pauses without calling Apollo when the budget cannot cover the batch", async () => {
      const { provider, state } = fakeProvider();
      const ppl = await peopleList(["c-1", "c-2", "c-3"]);
      const { id } = await engine.createMonitor({ orgId, userId: null, listId: ppl, name: "Tight", kind: "job_changes", monthlyBudget: 2 });
      const r = await engine.stepMonitor(id, deps(provider));
      expect(r.outcome).toBe("paused_budget");
      expect(state.calls.match).toBe(0);
      const [m] = await t.sql`SELECT status, status_reason FROM gtm_monitors WHERE id = ${id}`;
      expect(m.status).toBe("paused_budget");
      expect(m.status_reason).toMatch(/Budget reached; paid checks resume \d{4}-\d{2}-01/);
      const [c] = await t.sql`SELECT status FROM gtm_monitor_checks WHERE monitor_id = ${id}`;
      expect(c.status).toBe("stopped_budget");
    });

    it("says no cap is set when the org has none", async () => {
      await t.sql`DELETE FROM gtm_credit_policies`;
      const { provider } = fakeProvider();
      const { id } = await engine.createMonitor({ orgId, userId: null, listId: await peopleList(["c-1"]), name: "x", kind: "job_changes", monthlyBudget: 5 });
      expect(await engine.stepMonitor(id, deps(provider))).toMatchObject({ outcome: "paused_budget", detail: expect.stringMatching(/No monthly credit cap/) });
    });

    it("keeps free monitors running while a paid one is paused", async () => {
      const { provider, state } = fakeProvider();
      const paid = await engine.createMonitor({ orgId, userId: null, listId: await peopleList(["c-1", "c-2"]), name: "Paid", kind: "job_changes", monthlyBudget: 0 });
      const free = await engine.createMonitor({ orgId, userId: null, listId: await accountList(["lakeside.example"]), name: "Free", kind: "new_people", titles: ["Sales Director"] });
      state.peopleByDomain.set("lakeside.example", []);
      const results = await engine.runDueMonitors(deps(provider));
      expect(results.find((r) => r.monitorId === paid.id)?.outcome).toBe("paused_budget");
      expect(results.find((r) => r.monitorId === free.id)?.outcome).toBe("completed");
    });

    it("applies a changed budget to the next step, and reverting it pauses again", async () => {
      const { provider, state } = fakeProvider();
      state.jobByEmail.set("ada@acme.example", { domain: "acme.example", name: "Acme", title: "X" });
      const { id } = await engine.createMonitor({ orgId, userId: null, listId: await peopleList(["c-1"]), name: "B", kind: "job_changes", monthlyBudget: 0 });
      expect((await engine.stepMonitor(id, deps(provider))).outcome).toBe("paused_budget");
      await engine.updateMonitor({ orgId, monitorId: id, monthlyBudget: 5 });
      expect((await engine.stepMonitor(id, deps(provider))).outcome).toBe("completed");
      await engine.updateMonitor({ orgId, monitorId: id, monthlyBudget: 0 });
      await t.sql`UPDATE gtm_monitors SET next_check_at = ${NOW} WHERE id = ${id}`;
      expect((await engine.stepMonitor(id, deps(provider))).outcome).toBe("paused_budget");
    });
  });

  it("fails a check on a provider error and keeps the previous snapshot", async () => {
    const { provider, state } = fakeProvider();
    const acc = await accountList(["acme.example"]);
    const { id } = await engine.createMonitor({ orgId, userId: null, listId: acc, name: "", kind: "new_people", titles: ["Sales Director"] });
    state.peopleByDomain.set("acme.example", [person({ providerId: "a" })]);
    await engine.stepMonitor(id, deps(provider));
    const before = await t.sql`SELECT state FROM gtm_monitor_snapshots`;
    state.fail = true;
    await t.sql`UPDATE gtm_monitors SET next_check_at = ${NOW} WHERE id = ${id}`;
    expect(await engine.stepMonitor(id, deps(provider))).toMatchObject({ outcome: "failed", detail: "Apollo returned 503" });
    expect(await t.sql`SELECT state FROM gtm_monitor_snapshots`).toEqual(before);
    const [m] = await t.sql`SELECT status, status_reason FROM gtm_monitors WHERE id = ${id}`;
    expect(m).toEqual({ status: "failed", status_reason: "Last check failed: Apollo returned 503" });
    const checks = await t.sql`SELECT status, error FROM gtm_monitor_checks WHERE monitor_id = ${id} ORDER BY started_at`;
    expect(checks.at(-1)).toEqual({ status: "failed", error: "Apollo returned 503" });
    expect(checks.some((c) => c.status === "completed" && c.error === null)).toBe(true);
  });

  it("works through a large list across steps and completes one check", async () => {
    const { provider } = fakeProvider();
    const acc = await accountList(["a.org", "b.org", "c.org", "d.org", "e.org"]);
    const { id } = await engine.createMonitor({ orgId, userId: null, listId: acc, name: "", kind: "new_people", titles: ["X"] });
    const small = deps(provider, { maxMembers: 2 });
    expect((await engine.stepMonitor(id, small)).outcome).toBe("progress");
    expect((await engine.stepMonitor(id, small)).outcome).toBe("progress");
    expect((await engine.stepMonitor(id, small)).outcome).toBe("completed");
    const checks = await t.sql`SELECT status, members_checked FROM gtm_monitor_checks WHERE monitor_id = ${id}`;
    expect(checks).toEqual([{ status: "completed", members_checked: 5 }]);
    expect((await t.sql`SELECT count(*)::int AS n FROM gtm_monitor_snapshots WHERE monitor_id = ${id}`)[0].n).toBe(5);
  });

  it("waits, rather than failing, until Apollo is connected", async () => {
    const { id } = await engine.createMonitor({ orgId, userId: null, listId: await accountList(["x.org"]), name: "", kind: "new_people", titles: ["X"] });
    expect((await engine.stepMonitor(id, { now: () => NOW, providerFor: async () => null, maxMembers: 10 })).outcome).toBe("waiting_source");
    const [m] = await t.sql`SELECT status FROM gtm_monitors WHERE id = ${id}`;
    expect(m.status).toBe("waiting_source");
  });

  it("moves the next check when the cadence changes", async () => {
    const { provider } = fakeProvider();
    const { id } = await engine.createMonitor({ orgId, userId: null, listId: await accountList(["x.org"]), name: "", kind: "new_people", titles: ["X"], cadence: "monthly" });
    await engine.stepMonitor(id, deps(provider));
    const next = async () => (await t.sql`SELECT next_check_at FROM gtm_monitors WHERE id = ${id}`)[0].next_check_at as Date;
    expect((await next()).toISOString()).toBe("2026-12-06T12:00:00.000Z");
    await engine.updateMonitor({ orgId, monitorId: id, cadence: "weekly" });
    expect((await next()).toISOString()).toBe("2026-11-13T12:00:00.000Z");
    await engine.updateMonitor({ orgId, monitorId: id, cadence: "monthly" });
    expect((await next()).toISOString()).toBe("2026-12-06T12:00:00.000Z");
  });

  it("keeps monitors to their own org and names them for a list's delete confirmation", async () => {
    const acc = await accountList(["x.org"]);
    const { id } = await engine.createMonitor({ orgId, userId: null, listId: acc, name: "Watch targets", kind: "new_people", titles: ["X"] });
    await expect(engine.updateMonitor({ orgId: otherOrgId, monitorId: id, enabled: false })).rejects.toThrow(/No such monitor/);
    expect(await engine.listMonitors(otherOrgId)).toEqual([]);
    await expect(engine.createMonitor({ orgId: otherOrgId, userId: null, listId: acc, name: "", kind: "new_people", titles: ["X"] })).rejects.toThrow(/No such list/);
    expect(await engine.monitorNamesOnList(orgId, acc)).toEqual(["Watch targets"]);
  });
});
