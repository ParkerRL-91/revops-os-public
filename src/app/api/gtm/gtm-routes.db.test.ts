// @vitest-environment node
/**
 * The GTM API routes against Postgres.
 *
 * Two things carry this file. Tenancy: this database has no row-level security, so a route that
 * forgets its org filter leaks one customer's prospect list to another, and that only ever
 * surfaces as a support ticket. And authority: exactly one of these endpoints can spend money,
 * and a viewer must not be able to reach it.
 *
 * Opt-in:
 *   TEST_DATABASE_URL=… npx vitest run src/app/api/gtm
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  bindAppDb,
  createTestDatabase,
  hasTestDb,
  seedCrmObjects,
  seedOrg,
  seedUser,
  type TestDatabase,
} from "@/test/test-db";
import type { TenantContext } from "@/types";

vi.mock("@/lib/auth/with-tenant", () => ({ withTenant: vi.fn() }));
import { withTenant } from "@/lib/auth/with-tenant";

type AppDb = typeof import("@/lib/db");
type PlaysRoute = typeof import("./plays/route");
type RunRoute = typeof import("./runs/[runId]/route");
type ConfirmRoute = typeof import("./runs/[runId]/confirm/route");
type SourcesRoute = typeof import("./sources/route");
type DeriveRoute = typeof import("./plays/derive/route");
type CreditsRoute = typeof import("./credits/route");
type PolicyRoute = typeof import("./credits/policy/route");
type BudgetsRoute = typeof import("./credits/budgets/route");
type ListsRoute = typeof import("./lists/route");
type ListRoute = typeof import("./lists/[listId]/route");
type MembersRoute = typeof import("./lists/[listId]/members/route");
type ImportRoute = typeof import("./lists/[listId]/import/route");
type ExportRoute = typeof import("./lists/[listId]/export/route");
type MonitorsRoute = typeof import("./monitors/route");
type MonitorRoute = typeof import("./monitors/[monitorId]/route");
type EstimateRoute = typeof import("./monitors/estimate/route");
type CancelRoute = typeof import("./runs/[runId]/cancel/route");
type RunsRoute = typeof import("./runs/route");

describe.skipIf(!hasTestDb)("the GTM API routes (Postgres)", () => {
  let t: TestDatabase;
  let appDb: AppDb;
  let plays: PlaysRoute;
  let runRoute: RunRoute;
  let confirmRoute: ConfirmRoute;
  let sourcesRoute: SourcesRoute;
  let deriveRoute: DeriveRoute;
  let creditsRoute: CreditsRoute;
  let policyRoute: PolicyRoute;
  let budgetsRoute: BudgetsRoute;
  let listsRoute: ListsRoute;
  let listRoute: ListRoute;
  let membersRoute: MembersRoute;
  let importRoute: ImportRoute;
  let exportRoute: ExportRoute;
  let monitorsRoute: MonitorsRoute;
  let monitorRoute: MonitorRoute;
  let estimateRoute: EstimateRoute;
  let cancelRoute: CancelRoute;
  let runsRoute: RunsRoute;
  let orgA: string;
  let orgB: string;
  let orgOff: string;
  const users: Record<string, string> = {};

  const tenantMock = vi.mocked(withTenant);
  const as = (role: TenantContext["role"], orgId: string) =>
    tenantMock.mockResolvedValue({ orgId, userId: users[orgId], hubId: "hub", role, ownerHubspotId: null });

  beforeAll(async () => {
    t = await createTestDatabase("revops_gtm_routes");
    appDb = await bindAppDb(t.url);
    plays = await import("./plays/route");
    runRoute = await import("./runs/[runId]/route");
    confirmRoute = await import("./runs/[runId]/confirm/route");
    sourcesRoute = await import("./sources/route");
    deriveRoute = await import("./plays/derive/route");
    creditsRoute = await import("./credits/route");
    policyRoute = await import("./credits/policy/route");
    budgetsRoute = await import("./credits/budgets/route");
    listsRoute = await import("./lists/route");
    listRoute = await import("./lists/[listId]/route");
    membersRoute = await import("./lists/[listId]/members/route");
    importRoute = await import("./lists/[listId]/import/route");
    exportRoute = await import("./lists/[listId]/export/route");
    monitorsRoute = await import("./monitors/route");
    monitorRoute = await import("./monitors/[monitorId]/route");
    estimateRoute = await import("./monitors/estimate/route");
    cancelRoute = await import("./runs/[runId]/cancel/route");
    runsRoute = await import("./runs/route");

    orgA = await seedOrg(t.sql, { name: "Org A" });
    orgB = await seedOrg(t.sql, { name: "Org B" });
    orgOff = await seedOrg(t.sql, { name: "Org GTM off" });
    const gtmOn = t.sql.json({ modules: { enabled: { revops: true, gtm: true, quoting: false } } });
    await t.sql`UPDATE organizations SET org_config = ${gtmOn} WHERE id IN (${orgA}, ${orgB})`;
    // A standing cap: without one the spend gate refuses everything.
    await t.sql`INSERT INTO gtm_credit_policies (org_id, provider, monthly_cap) VALUES (${orgA}, 'apollo', 1000000), (${orgB}, 'apollo', 1000000)`;
    users[orgA] = await seedUser(t.sql, orgA);
    users[orgB] = await seedUser(t.sql, orgB);
    users[orgOff] = await seedUser(t.sql, orgOff);
  }, 120_000);

  beforeEach(async () => {
    await t.sql`DELETE FROM gtm_run_accounts`;
    await t.sql`DELETE FROM gtm_account_matches`;
    await t.sql`DELETE FROM gtm_accounts`;
    await t.sql`DELETE FROM gtm_play_runs`;
    await t.sql`DELETE FROM gtm_plays`;
    // Ledger before periods: the ledger references them, and confirm now writes ledger rows.
    await t.sql`DELETE FROM gtm_credit_ledger`;
    await t.sql`DELETE FROM gtm_credit_periods`;
    await t.sql`DELETE FROM gtm_sources`;
  });

  afterEach(() => vi.clearAllMocks());

  afterAll(async () => {
    await appDb?.client?.end?.({ timeout: 5 }).catch(() => {});
    await t?.drop();
  });

  const derive = async (body: unknown) => {
    const res = await deriveRoute.POST(
      new Request("http://localhost/api/gtm/plays/derive", { method: "POST", body: JSON.stringify(body) })
    );
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  const postPlay = async (body: unknown) => {
    const res = await plays.POST(
      new Request("http://localhost/api/gtm/plays", { method: "POST", body: JSON.stringify(body) })
    );
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  const listPlays = async () => {
    const res = await plays.GET();
    return { status: res.status, body: (await res.json()) as { plays?: { id: string; name: string }[]; error?: string } };
  };

  const seedPlay = async (orgId: string, name: string) => {
    const [row] = await t.sql<{ id: string }[]>`
      INSERT INTO gtm_plays (org_id, name, config) VALUES (${orgId}, ${name}, '{}'::jsonb) RETURNING id`;
    return row.id;
  };

  const seedRun = async (orgId: string, playId: string, status = "awaiting_enrichment") => {
    const [row] = await t.sql<{ id: string }[]>`
      INSERT INTO gtm_play_runs (org_id, play_id, run_number, status, config_snapshot)
      VALUES (${orgId}, ${playId}, 1, ${status}, '{}'::jsonb) RETURNING id`;
    return row.id;
  };

  const getRun = async (runId: string) => {
    const res = await runRoute.GET(new Request(`http://localhost/x`), { params: Promise.resolve({ runId }) });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  const confirm = async (runId: string, acceptedAccountIds: unknown) => {
    const res = await confirmRoute.POST(
      new Request("http://localhost/x", { method: "POST", body: JSON.stringify({ acceptedAccountIds }) }),
      { params: Promise.resolve({ runId }) }
    );
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  describe("plays", () => {
    it("lists only the caller org's plays", async () => {
      await seedPlay(orgA, "A play");
      await seedPlay(orgB, "B play");
      as("admin", orgA);
      const { body } = await listPlays();
      expect(body.plays?.map((p) => p.name)).toEqual(["A play"]);
    });

    it("never shows one org another org's plays", async () => {
      await seedPlay(orgA, "A play");
      as("admin", orgB);
      expect((await listPlays()).body.plays).toEqual([]);
    });

    it("lets a viewer read plays but not create one", async () => {
      as("viewer", orgA);
      expect((await listPlays()).status).toBe(200);
      // A play decides who gets contacted and what gets spent.
      expect((await postPlay({ name: "Nope", config: {} })).status).toBe(403);
    });

    it("creates a play for an admin and a manager", async () => {
      for (const role of ["admin", "manager"] as const) {
        as(role, orgA);
        expect((await postPlay({ name: `By ${role}`, config: { industries: ["x"] } })).status, role).toBe(201);
      }
    });

    it("stores a complete config, whatever shape the caller sent", async () => {
      // A row with suppressCustomers missing is a row a run would read as "customers are fair
      // game", so the column is normalized on the way in rather than trusted on the way out.
      as("admin", orgA);
      expect((await postPlay({ name: "Thin", config: { company: { countries: ["France"] } } })).status).toBe(201);
      const [row] = await t.sql<{ config: Record<string, unknown> }[]>`
        SELECT config FROM gtm_plays WHERE org_id = ${orgA} AND name = 'Thin'`;
      expect(row.config.suppression).toMatchObject({ suppressCustomers: true, suppressOpenDeals: true });
      expect(row.config.output).toMatchObject({ maxAccounts: 200 });
      expect(row.config.company).toEqual({ countries: ["France"] });
    });

    it("refuses a play with no name or no config rather than storing a useless row", async () => {
      as("admin", orgA);
      expect((await postPlay({ config: {} })).status).toBe(400);
      expect((await postPlay({ name: "  ", config: {} })).status).toBe(400);
      expect((await postPlay({ name: "No config" })).status).toBe(400);
    });

    it("refuses a body that is not JSON at all", async () => {
      as("admin", orgA);
      const res = await plays.POST(new Request("http://localhost/x", { method: "POST", body: "not json" }));
      expect(res.status).toBe(400);
    });
  });

  describe("reading a run", () => {
    it("returns the run and its decisions", async () => {
      const playId = await seedPlay(orgA, "A play");
      const runId = await seedRun(orgA, playId);
      as("viewer", orgA);
      const { status, body } = await getRun(runId);
      expect(status).toBe(200);
      expect(body.run).toMatchObject({ id: runId });
      expect(body.accounts).toEqual([]);
    });

    it("names the HubSpot record behind each suppression, or says it is no longer synced", async () => {
      const playId = await seedPlay(orgA, "A play");
      const runId = await seedRun(orgA, playId);
      await seedCrmObjects(t.sql, orgA, "companies", [{ hubspotId: "hs-live", properties: { name: "Live Customer Inc" } }]);
      for (const [key, hsId] of [["d:live.com", "hs-live"], ["d:gone.com", "hs-gone"]] as const) {
        const [account] = await t.sql<{ id: string }[]>`
          INSERT INTO gtm_accounts (org_id, entity_key, name) VALUES (${orgA}, ${key}, ${key}) RETURNING id`;
        await t.sql`INSERT INTO gtm_account_matches (org_id, account_id, match_status, hubspot_company_id, matcher_version)
                    VALUES (${orgA}, ${account.id}, 'matched', ${hsId}, 'test')`;
        await t.sql`INSERT INTO gtm_run_accounts (org_id, run_id, account_id, decision, suppression_reason, suppression_evidence)
                    VALUES (${orgA}, ${runId}, ${account.id}, 'suppressed', 'customer', '{}'::jsonb)`;
      }
      as("viewer", orgA);
      const { body } = await getRun(runId);
      const byId = Object.fromEntries((body.accounts as { hubspotCompanyId: string; hubspotCompanyName: string | null; hubspotCompanyStillSynced: boolean }[]).map((a) => [a.hubspotCompanyId, a]));
      expect(byId["hs-live"]).toMatchObject({ hubspotCompanyName: "Live Customer Inc", hubspotCompanyStillSynced: true });
      expect(byId["hs-gone"]).toMatchObject({ hubspotCompanyName: null, hubspotCompanyStillSynced: false });
    });

    it("reads another org's run id as absent, not as data", async () => {
      // 404 and not 403: whether a given id exists is itself another tenant's business.
      const playId = await seedPlay(orgB, "B play");
      const runId = await seedRun(orgB, playId);
      as("admin", orgA);
      expect((await getRun(runId)).status).toBe(404);
    });

    it("404s an id that is not a run at all", async () => {
      as("admin", orgA);
      expect((await getRun("00000000-0000-0000-0000-000000000000")).status).toBe(404);
    });
  });

  describe("the spend gate", () => {
    it("is closed to a viewer", async () => {
      const playId = await seedPlay(orgA, "A play");
      const runId = await seedRun(orgA, playId);
      as("viewer", orgA);
      expect((await confirm(runId, [])).status).toBe(403);
    });

    it("is closed across tenants", async () => {
      const playId = await seedPlay(orgB, "B play");
      const runId = await seedRun(orgB, playId);
      as("admin", orgA);
      expect((await confirm(runId, [])).status).toBe(404);
    });

    it("refuses a run that is not waiting to be confirmed", async () => {
      // Re-confirming an already-authorized run would be a second authorization nobody gave.
      const playId = await seedPlay(orgA, "A play");
      const runId = await seedRun(orgA, playId, "enriching");
      as("admin", orgA);
      expect((await confirm(runId, [])).status).toBe(409);
    });

    it("accepts an empty selection and spends nothing", async () => {
      const playId = await seedPlay(orgA, "A play");
      const runId = await seedRun(orgA, playId);
      as("manager", orgA);
      const { status, body } = await confirm(runId, []);
      expect(status).toBe(200);
      expect(body).toMatchObject({ accepted: 0, reserved: 0, status: "ready_for_review" });
    });

    it("rejects a body whose acceptedAccountIds is not an array", async () => {
      const playId = await seedPlay(orgA, "A play");
      const runId = await seedRun(orgA, playId);
      as("admin", orgA);
      expect((await confirm(runId, "all of them")).status).toBe(400);
    });

    it("answers 400, not 500, when every accepted row was suppressed", async () => {
      const playId = await seedPlay(orgA, "A play");
      const runId = await seedRun(orgA, playId);
      const [account] = await t.sql<{ id: string }[]>`
        INSERT INTO gtm_accounts (org_id, entity_key, name) VALUES (${orgA}, 'd:example.com', 'Example') RETURNING id`;
      await t.sql`
        INSERT INTO gtm_run_accounts (org_id, run_id, account_id, decision, suppression_reason, suppression_evidence)
        VALUES (${orgA}, ${runId}, ${account.id}, 'suppressed', 'customer', '{}'::jsonb)`;
      as("admin", orgA);
      const { status, body } = await confirm(runId, [account.id]);
      expect(status).toBe(400);
      expect(String(body.error)).toMatch(/may be enriched/);
    });

    it("answers 402 and spends nothing when the cap refuses the run", async () => {
      const playId = await seedPlay(orgA, "A play");
      const runId = await seedRun(orgA, playId);
      const [account] = await t.sql<{ id: string }[]>`
        INSERT INTO gtm_accounts (org_id, entity_key, name) VALUES (${orgA}, 'd:ok.com', 'OK') RETURNING id`;
      await t.sql`
        INSERT INTO gtm_run_accounts (org_id, run_id, account_id, decision, suppression_evidence)
        VALUES (${orgA}, ${runId}, ${account.id}, 'included', '{}'::jsonb)`;
      await t.sql`
        INSERT INTO gtm_credit_periods (org_id, provider, unit, period_start, cap, used)
        VALUES (${orgA}, 'apollo', 'credit', date_trunc('month', now() AT TIME ZONE 'UTC'), 0, 0)`;

      as("admin", orgA);
      const { status, body } = await confirm(runId, [account.id]);
      // 402 because this is about money, not about the request being malformed.
      expect(status).toBe(402);
      expect(body).toMatchObject({ needed: 1, remaining: 0 });
      const [run] = await t.sql<{ status: string }[]>`SELECT status FROM gtm_play_runs WHERE id = ${runId}`;
      expect(run.status).toBe("awaiting_enrichment");
    });

    it("records who authorized the spend when it goes through", async () => {
      const playId = await seedPlay(orgA, "A play");
      const runId = await seedRun(orgA, playId);
      const [account] = await t.sql<{ id: string }[]>`
        INSERT INTO gtm_accounts (org_id, entity_key, name) VALUES (${orgA}, 'd:fine.com', 'Fine') RETURNING id`;
      await t.sql`
        INSERT INTO gtm_run_accounts (org_id, run_id, account_id, decision, suppression_evidence)
        VALUES (${orgA}, ${runId}, ${account.id}, 'included', '{}'::jsonb)`;

      as("manager", orgA);
      const { status, body } = await confirm(runId, [account.id]);
      expect(status).toBe(200);
      expect(body).toMatchObject({ accepted: 1, reserved: 1, status: "enriching" });
      const [run] = await t.sql<{ confirmed_by: string }[]>`
        SELECT confirmed_by FROM gtm_play_runs WHERE id = ${runId}`;
      expect(run.confirmed_by).toBe(users[orgA]);
    });
  });

  describe("sources and credits", () => {
    const getSources = async () => {
      const res = await sourcesRoute.GET();
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };

    const seedSource = (orgId: string, provider = "apollo") => t.sql`
      INSERT INTO gtm_sources (org_id, provider, display_name, status, credentials_encrypted)
      VALUES (${orgId}, ${provider}, 'Apollo', 'ok', 'ENCRYPTED-SECRET-VALUE')`;

    it("never returns the credential, encrypted or otherwise", async () => {
      // A key that is never sent cannot leak from a browser cache, a screenshot or a HAR file.
      await seedSource(orgA);
      as("admin", orgA);
      const { status, body } = await getSources();
      expect(status).toBe(200);
      expect(JSON.stringify(body)).not.toContain("ENCRYPTED-SECRET-VALUE");
      expect(JSON.stringify(body)).not.toContain("credentials");
    });

    it("shows only the caller org's sources", async () => {
      await seedSource(orgA);
      await seedSource(orgB);
      as("admin", orgA);
      expect((await getSources()).body.sources).toHaveLength(1);
    });

    it("reports a zero position for an org that has never spent anything", async () => {
      as("viewer", orgA);
      const { body } = await getSources();
      expect(body.balance).toMatchObject({ used: 0, cap: null, remaining: null });
    });

    it("reports this period's position once there is one", async () => {
      await t.sql`
        INSERT INTO gtm_credit_periods (org_id, provider, unit, period_start, cap, used, balance_reported)
        VALUES (${orgA}, 'apollo', 'credit', date_trunc('month', now() AT TIME ZONE 'UTC'), 10000, 1240, 98760)`;
      as("viewer", orgA);
      expect((await getSources()).body.balance).toMatchObject({
        used: 1240,
        cap: 10000,
        remaining: 8760,
        balanceReported: 98760,
      });
    });

    it("names the rates that are still our own reading", async () => {
      as("viewer", orgA);
      const rates = (await getSources()).body.assumedRates as { key: string }[];
      // personMatch and phoneReveal are assumed; companyEnrich is stated by Apollo's contract.
      expect(rates.map((r) => r.key)).toContain("personMatch");
      expect(rates.map((r) => r.key)).not.toContain("companyEnrich");
    });

    describe("connecting and disconnecting Apollo", () => {
      const KEY = "apollo-secret-key-xyz";
      const post = (body: unknown) =>
        sourcesRoute.POST(new Request("http://x/api/gtm/sources", { method: "POST", body: JSON.stringify(body) }));
      const stubApollo = (status: number, body: unknown) =>
        vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status })));
      afterEach(() => vi.unstubAllGlobals());

      it("only an admin can connect a key that carries spend authority", async () => {
        stubApollo(200, { is_logged_in: true });
        for (const role of ["manager", "viewer"] as const) {
          as(role, orgA);
          expect((await post({ apiKey: KEY })).status, role).toBe(403);
        }
      });

      it("asks for a key rather than calling Apollo with nothing", async () => {
        as("admin", orgA);
        expect((await post({ apiKey: "  " })).status).toBe(400);
        expect((await post({})).status).toBe(400);
      });

      it("connects, reports ok, and never echoes, lists or audits the key", async () => {
        stubApollo(200, { is_logged_in: true });
        as("admin", orgA);
        const res = await post({ apiKey: KEY });
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body).toEqual({ status: "ok", reason: null });
        expect(JSON.stringify((await getSources()).body)).not.toContain(KEY);
        const audit = await t.sql`SELECT changes::text AS c FROM audit_log WHERE action = 'gtm_source.connect' AND org_id = ${orgA}`;
        expect(audit.length).toBeGreaterThan(0);
        expect(audit.map((r) => r.c).join(" ")).not.toContain(KEY);
      });

      it("reports a rejected key as invalid_key", async () => {
        stubApollo(401, { error: "Invalid access credentials." });
        as("admin", orgA);
        expect(await (await post({ apiKey: "wrong" })).json()).toMatchObject({ status: "invalid_key" });
      });

      it("disconnect removes the source; only an admin may do it", async () => {
        await seedSource(orgA);
        as("manager", orgA);
        expect((await sourcesRoute.DELETE(new Request("http://x", { method: "DELETE" }))).status).toBe(403);
        as("admin", orgA);
        expect(await (await sourcesRoute.DELETE(new Request("http://x", { method: "DELETE" }))).json()).toEqual({ removed: true });
        expect((await getSources()).body.sources).toHaveLength(0);
      });
    });

    it("is readable by every role, because a spend position nobody can see is not a control", async () => {
      for (const role of ["admin", "manager", "viewer"] as const) {
        as(role, orgA);
        expect((await getSources()).status, role).toBe(200);
      }
    });
  });

  describe("credit controls", () => {
    const put = (route: { PUT: (r: Request) => Promise<Response> }, body: unknown) =>
      route.PUT(new Request("http://x", { method: "PUT", body: JSON.stringify(body) }));
    afterEach(async () => {
      await t.sql`UPDATE gtm_credit_policies SET monthly_cap = 1000000, credit_price = NULL, price_currency = NULL`;
      await t.sql`DELETE FROM gtm_credit_budgets`;
    });

    it("only an admin can change the cap or a budget", async () => {
      for (const role of ["manager", "viewer"] as const) {
        as(role, orgA);
        expect((await put(policyRoute, { monthlyCap: 5 })).status, role).toBe(403);
        expect((await put(budgetsRoute, { scopeType: "monitor", scopeId: "m", monthlyBudget: 5 })).status, role).toBe(403);
      }
    });

    it("rejects a cap that is not a number before storing anything", async () => {
      as("admin", orgA);
      expect((await put(policyRoute, { monthlyCap: "lots" })).status).toBe(400);
      expect((await put(policyRoute, { monthlyCap: -5 })).status).toBe(400);
      expect((await put(policyRoute, {})).status).toBe(400);
    });

    it("saves the cap, applies it this month, and audits before and after", async () => {
      as("admin", orgA);
      const res = await put(policyRoute, { monthlyCap: 250, creditPrice: 0.05, priceCurrency: "usd" });
      expect(res.status).toBe(200);
      expect((await res.json()).policy).toEqual({ monthlyCap: 250, creditPrice: 0.05, priceCurrency: "USD" });
      const body = await (await creditsRoute.GET()).json();
      expect(body.balance.cap).toBe(250);
      expect(body.breakdown.periodStart).toMatch(/-01T00:00:00.000Z$/);
      const audit = await t.sql`SELECT changes::text AS c FROM audit_log WHERE action = 'gtm_credit_policy.update' AND org_id = ${orgA}`;
      expect(audit.at(-1)?.c).toContain('"monthlyCap": 250');
    });

    it("sets a budget that the credits view then reports, for this org only", async () => {
      as("admin", orgA);
      expect((await put(budgetsRoute, { scopeType: "monitor", scopeId: "m-1", name: "Buyer moves", monthlyBudget: 40 })).status).toBe(200);
      expect((await (await creditsRoute.GET()).json()).budgets).toMatchObject([{ name: "Buyer moves", monthlyBudget: 40, used: 0, exhausted: false }]);
      as("admin", orgB);
      expect((await (await creditsRoute.GET()).json()).budgets).toEqual([]);
    });
  });

  describe("lists", () => {
    const json = (body: unknown, method = "POST") => new Request("http://x", { method, body: JSON.stringify(body) });
    const listParams = (listId: string) => ({ params: Promise.resolve({ listId }) });
    const create = async (org: string, body: unknown = { kind: "account", name: "Targets" }) => {
      as("admin", org);
      return (await (await listsRoute.POST(json(body))).json()).id as string;
    };
    afterEach(async () => {
      await t.sql`DELETE FROM gtm_lists`;
    });

    it("lets every role read lists but only admins and managers change them", async () => {
      const id = await create(orgA);
      as("viewer", orgA);
      expect((await listsRoute.GET()).status).toBe(200);
      expect((await listsRoute.POST(json({ kind: "account", name: "x" }))).status).toBe(403);
      expect((await membersRoute.POST(json({ source: "manual", name: "X" }), listParams(id))).status).toBe(403);
      expect((await listRoute.DELETE(json({}, "DELETE"), listParams(id))).status).toBe(403);
      as("manager", orgA);
      expect((await membersRoute.POST(json({ source: "manual", name: "Lakeside Logistics" }), listParams(id))).status).toBe(200);
    });

    it("audits create, add and delete", async () => {
      const id = await create(orgA);
      await membersRoute.POST(json({ source: "manual", domain: "lakeside.example" }), listParams(id));
      await listRoute.DELETE(json({}, "DELETE"), listParams(id));
      const actions = (await t.sql`SELECT action FROM audit_log WHERE org_id = ${orgA} AND entity_id = ${id} ORDER BY created_at`).map((r) => r.action);
      expect(actions).toEqual(["gtm_list.create", "gtm_list.members_add", "gtm_list.delete"]);
    });

    it("previews a CSV without saving and imports on commit", async () => {
      const id = await create(orgA);
      const csv = "Company,Domain\nLakeside,lakeside.example\n,\n";
      const preview = await (await importRoute.POST(json({ csv, commit: false }), listParams(id))).json();
      expect(preview).toMatchObject({ added: 0, preview: { accepted: 1 } });
      expect((await (await listRoute.GET(new Request("http://x"), listParams(id))).json()).total).toBe(0);
      expect((await (await importRoute.POST(json({ csv, commit: true }), listParams(id))).json()).added).toBe(1);
    });

    it("hides another org's list entirely", async () => {
      const id = await create(orgA);
      as("admin", orgB);
      expect((await listRoute.GET(new Request("http://x"), listParams(id))).status).toBe(404);
      expect((await membersRoute.POST(json({ source: "manual", name: "X" }), listParams(id))).status).toBe(404);
      expect((await exportRoute.GET(new Request("http://x"), listParams(id))).status).toBe(404);
    });

    it("exports as a CSV attachment", async () => {
      const id = await create(orgA);
      await membersRoute.POST(json({ source: "manual", name: "Lakeside Logistics", domain: "lakeside.example" }), listParams(id));
      const res = await exportRoute.GET(new Request("http://x"), listParams(id));
      expect(res.headers.get("content-type")).toMatch(/text\/csv/);
      expect(res.headers.get("content-disposition")).toBe('attachment; filename="Targets.csv"');
      expect(await res.text()).toContain("Lakeside Logistics,lakeside.example,Net new,Unassigned owner,manual");
    });
  });

  describe("monitors", () => {
    const json = (body: unknown, method = "POST") => new Request("http://x", { method, body: JSON.stringify(body) });
    const mkList = async (kind: "account" | "person") => {
      const [l] = await t.sql`INSERT INTO gtm_lists (org_id, kind, name) VALUES (${orgA}, ${kind}, 'L') RETURNING id`;
      return String(l.id);
    };
    afterEach(async () => {
      await t.sql`DELETE FROM gtm_lists`;
      await t.sql`DELETE FROM gtm_credit_budgets`;
    });

    it("lets a manager create a free monitor but only an admin a paid one", async () => {
      const acc = await mkList("account");
      const ppl = await mkList("person");
      as("viewer", orgA);
      expect((await monitorsRoute.POST(json({ listId: acc, kind: "new_people", titles: ["X"] }))).status).toBe(403);
      as("manager", orgA);
      expect((await monitorsRoute.POST(json({ listId: acc, kind: "new_people", titles: ["X"] }))).status).toBe(201);
      expect((await monitorsRoute.POST(json({ listId: ppl, kind: "job_changes", monthlyBudget: 5 }))).status).toBe(403);
      as("admin", orgA);
      expect((await monitorsRoute.POST(json({ listId: ppl, kind: "job_changes", monthlyBudget: 5 }))).status).toBe(201);
      expect((await monitorsRoute.POST(json({ listId: ppl, kind: "job_changes" }))).status).toBe(400);
    });

    it("lets only an admin change a budget, and audits changes with before and after", async () => {
      as("admin", orgA);
      const { id } = await (await monitorsRoute.POST(json({ listId: await mkList("person"), kind: "job_changes", monthlyBudget: 5 }))).json();
      const params = { params: Promise.resolve({ monitorId: id }) };
      as("manager", orgA);
      expect((await monitorRoute.PATCH(json({ monthlyBudget: 50 }, "PATCH"), params)).status).toBe(403);
      expect((await monitorRoute.PATCH(json({ enabled: false }, "PATCH"), params)).status).toBe(200);
      as("admin", orgA);
      expect((await monitorRoute.PATCH(json({ monthlyBudget: 50 }, "PATCH"), params)).status).toBe(200);
      const audit = await t.sql`SELECT changes::text AS c FROM audit_log WHERE action = 'gtm_monitor.update' AND entity_id = ${id} ORDER BY created_at`;
      expect(audit.map((r) => r.c).join(" ")).toContain('"monthlyBudget": 50');
      expect(audit.map((r) => r.c).join(" ")).toContain('"enabled": false');
    });

    it("previews buyers for anyone, but only an admin can create the paid buyer monitor", async () => {
      const buyersRoute = await import("./monitors/buyers/route");
      as("viewer", orgA);
      const preview = await (await buyersRoute.GET(new Request("http://x/?wonWithinYears=2&cadence=monthly"))).json();
      expect(preview).toMatchObject({ allBuyers: expect.any(Number), perCheck: expect.any(Object) });
      expect((await buyersRoute.POST(json({ monthlyBudget: 5 }))).status).toBe(403);
      as("admin", orgA);
      expect((await buyersRoute.POST(json({}))).status).toBe(400);
      const res = await buyersRoute.POST(json({ monthlyBudget: 5, wonWithinYears: 0 }));
      expect(res.status).toBe(201);
      const audit = await t.sql`SELECT changes::text AS c FROM audit_log WHERE action = 'gtm_monitor.create' AND org_id = ${orgA} ORDER BY created_at DESC LIMIT 1`;
      expect(audit[0].c).toContain('"preset": "buyers"');
    });

    it("estimates a paid monitor before it exists, and refuses another org's list", async () => {
      const ppl = await mkList("person");
      // Paid estimates count only people with an email in HubSpot (the only ones Apollo can match).
      await t.sql`INSERT INTO crm_objects (org_id, object_type, hubspot_id, properties) VALUES
        (${orgA}, 'contacts', 'est-1', '{"email":"a@x.example"}'::jsonb), (${orgA}, 'contacts', 'est-2', '{"email":"b@x.example"}'::jsonb),
        (${orgA}, 'contacts', 'est-3', '{"email":""}'::jsonb) ON CONFLICT DO NOTHING`;
      await t.sql`INSERT INTO gtm_list_members (org_id, list_id, member_key, hubspot_contact_id, source) VALUES
        (${orgA}, ${ppl}, 'contact:est-1', 'est-1', 'manual'), (${orgA}, ${ppl}, 'contact:est-2', 'est-2', 'manual'), (${orgA}, ${ppl}, 'contact:est-3', 'est-3', 'manual')`;
      as("viewer", orgA);
      const est = await (await estimateRoute.GET(new Request(`http://x/?listId=${ppl}&kind=job_changes&cadence=weekly`))).json();
      expect(est).toMatchObject({ members: 2, perCheck: { max: 2 }, perMonthMax: 9 });
      as("admin", orgB);
      expect((await estimateRoute.GET(new Request(`http://x/?listId=${ppl}&kind=job_changes&cadence=weekly`))).status).toBe(404);
      expect((await (await monitorsRoute.GET(new Request("http://x"))).json()).monitors).toEqual([]);
    });
  });

  describe("monitor kinds", () => {
    const json = (body: unknown) => new Request("http://x", { method: "POST", body: JSON.stringify(body) });

    it("refuses a monitor kind it does not know", async () => {
      const [l] = await t.sql`INSERT INTO gtm_lists (org_id, kind, name) VALUES (${orgA}, 'account', 'L2') RETURNING id`;
      as("admin", orgA);
      const res = await monitorsRoute.POST(json({ listId: l.id, kind: "not_a_kind" }));
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toMatch(/Unknown monitor type/);
    });
  });

  describe("deriving a profile from won deals", () => {
    // The deriver's own logic is covered against Postgres in src/lib/gtm/plays/seed.db.test.ts.
    // What is tested here is the route: that it scopes to the caller's org, that it is open to
    // every role because it spends nothing, and that it refuses a request it cannot honestly
    // serve rather than returning an average of someone's whole book.
    const seedWonDeal = async (orgId: string, suffix: string, over: { industry?: string; country?: string } = {}) => {
      await seedCrmObjects(t.sql, orgId, "companies", [
        {
          hubspotId: `co-${suffix}`,
          properties: {
            name: `Company ${suffix}`,
            domain: `${suffix}.example`,
            industry: over.industry ?? "Computer Software",
            country: over.country ?? "United Kingdom",
            numberofemployees: "4000",
          },
        },
      ]);
      await seedCrmObjects(t.sql, orgId, "deals", [
        { hubspotId: `d-${suffix}`, properties: { dealstage: "closedwon" }, associations: { companies: [`co-${suffix}`] } },
      ]);
    };

    beforeEach(async () => {
      await t.sql`DELETE FROM crm_objects`;
    });

    it("derives a profile from the caller org's deals", async () => {
      await seedWonDeal(orgA, "a1");
      await seedWonDeal(orgA, "a2");
      await seedWonDeal(orgA, "a3");
      as("admin", orgA);
      const { status, body } = await derive({ dealIds: ["d-a1", "d-a2", "d-a3"] });
      expect(status).toBe(200);
      expect(body.seedCount).toBe(3);
      const terms = body.terms as { field: string; value: string }[];
      expect(terms).toContainEqual(expect.objectContaining({ field: "country", value: "United Kingdom" }));
    });

    it("cannot be pointed at another org's deal ids", async () => {
      // The ids are guessable integers in HubSpot, so an unscoped deriver would hand one
      // customer a profile built from another customer's won business.
      await seedWonDeal(orgB, "b1");
      as("admin", orgA);
      const { status, body } = await derive({ dealIds: ["d-b1"] });
      expect(status).toBe(200);
      expect(body.seedCount).toBe(0);
      expect(body.companies).toEqual([]);
    });

    it("is open to a viewer, because it reads the mirror and spends nothing", async () => {
      await seedWonDeal(orgA, "a1");
      for (const role of ["admin", "manager", "viewer"] as const) {
        as(role, orgA);
        expect((await derive({ dealIds: ["d-a1"] })).status, role).toBe(200);
      }
    });

    it("refuses more seeds than a lookalike can mean anything over", async () => {
      as("admin", orgA);
      const tooMany = Array.from({ length: deriveRoute.MAX_SEED_DEALS + 1 }, (_, i) => `d-${i}`);
      expect((await derive({ dealIds: tooMany })).status).toBe(400);
      // The boundary itself is allowed.
      expect((await derive({ dealIds: tooMany.slice(0, deriveRoute.MAX_SEED_DEALS) })).status).toBe(200);
    });

    it("refuses a body with no dealIds array", async () => {
      as("admin", orgA);
      expect((await derive({})).status).toBe(400);
      expect((await derive({ dealIds: "d-1" })).status).toBe(400);
      const res = await deriveRoute.POST(new Request("http://localhost/x", { method: "POST", body: "not json" }));
      expect(res.status).toBe(400);
    });

    it("says so plainly when the deals are not in the mirror, rather than inventing a profile", async () => {
      as("admin", orgA);
      const { status, body } = await derive({ dealIds: ["nope-1", "nope-2"] });
      expect(status).toBe(200);
      expect(body.seedCount).toBe(0);
      expect((body.notes as string[]).join(" ")).toContain("not in the mirror");
    });
  });

  describe("signals", () => {
    let signalsRoute: typeof import("./signals/route");
    let signalRoute: typeof import("./signals/[signalId]/route");
    let revealRoute: typeof import("./signals/[signalId]/reveal/route");

    beforeAll(async () => {
      signalsRoute = await import("./signals/route");
      signalRoute = await import("./signals/[signalId]/route");
      revealRoute = await import("./signals/[signalId]/reveal/route");
    });

    beforeEach(async () => {
      await t.sql`DELETE FROM gtm_signals`;
    });

    const seedSignal = async (orgId: string, type = "new_target_person") => {
      const [r] = await t.sql<{ id: string }[]>`INSERT INTO gtm_signals (org_id, type, subject, evidence)
        VALUES (${orgId}, ${type}, ${t.sql.json({ personName: "Bo", accountName: "Lakeside", providerId: "ap-1" })}, '{}'::jsonb) RETURNING id`;
      return r.id;
    };
    const patch = (id: string, body: unknown) =>
      signalRoute.PATCH(new Request("http://localhost/x", { method: "PATCH", body: JSON.stringify(body) }), { params: Promise.resolve({ signalId: id }) });
    const reveal = (id: string, body: unknown) =>
      revealRoute.POST(new Request("http://localhost/x", { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ signalId: id }) });

    it("lists only the caller org's signals, to every role", async () => {
      await seedSignal(orgA);
      await seedSignal(orgB);
      as("viewer", orgA);
      const body = (await (await signalsRoute.GET(new Request("http://localhost/api/gtm/signals"))).json()) as { total: number };
      expect(body.total).toBe(1);
    });

    it("lets only an admin or manager act, and only on the caller org's signal", async () => {
      const id = await seedSignal(orgA);
      as("viewer", orgA);
      expect((await patch(id, { action: "dismiss", reason: "no" })).status).toBe(403);
      expect((await reveal(id, { confirm: true })).status).toBe(403);
      as("admin", orgB);
      expect((await patch(id, { action: "dismiss", reason: "no" })).status).toBe(404);
      as("manager", orgA);
      expect((await patch(id, { action: "dismiss", reason: "" })).status).toBe(400);
      expect((await patch(id, { action: "dismiss", reason: "Already in touch" })).status).toBe(200);
      const [audit] = await t.sql`SELECT action FROM audit_log WHERE entity_id = ${id}`;
      expect(audit?.action).toBe("gtm_signal.dismiss");
    });

    it("lets an admin create an alert rule for the GTM signal events", async () => {
      const alertsRoute = await import("../alerts/route");
      const { NextRequest } = await import("next/server");
      as("admin", orgA);
      const res = await alertsRoute.POST(
        new NextRequest("http://localhost/api/alerts", { method: "POST", body: JSON.stringify({ name: "New prospects", eventTypes: ["gtm_new_prospect", "gtm_buyer_moved", "gtm_new_target_person"], severity: "all", channels: ["in_app"] }) })
      );
      expect(res.status, JSON.stringify(await res.clone().json())).toBeLessThan(300);
    });

    describe("routing", () => {
      let routingRoute: typeof import("./routing/route");
      const owners = [
        { id: "own-a", firstName: "Ann", lastName: "Owner", email: "ann@a.test" },
        { id: "own-b", firstName: "Ben", lastName: "Owner", email: "ben@a.test" },
      ];

      beforeAll(async () => {
        routingRoute = await import("./routing/route");
        await t.sql`INSERT INTO app_config (key, value) VALUES (${`hubspot_owners:${orgA}`}, ${JSON.stringify({ owners })}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
      });

      beforeEach(async () => {
        await t.sql`DELETE FROM gtm_routing_settings`;
        await t.sql`DELETE FROM audit_log WHERE action LIKE 'gtm_routing.%' OR action = 'gtm_signal.reassign'`;
      });

      const put = (body: unknown) => routingRoute.PUT(new Request("http://localhost/api/gtm/routing", { method: "PUT", body: JSON.stringify(body) }));

      it("lets only an admin or manager reassign, only within the caller org, and audits it", async () => {
        const id = await seedSignal(orgA);
        as("viewer", orgA);
        expect((await patch(id, { action: "reassign", ownerId: "own-b" })).status).toBe(403);
        as("admin", orgB);
        expect((await patch(id, { action: "reassign", ownerId: "own-b" })).status).toBe(404);
        as("manager", orgA);
        expect((await patch(id, { action: "reassign", ownerId: "own-nobody" })).status).toBe(400);
        const ok = await patch(id, { action: "reassign", ownerId: "own-b" });
        expect(ok.status).toBe(200);
        const [row] = await t.sql`SELECT assigned_owner_id FROM gtm_signals WHERE id = ${id}`;
        expect(row.assigned_owner_id).toBe("own-b");
        const [audit] = await t.sql`SELECT action, changes FROM audit_log WHERE entity_id = ${id} AND action = 'gtm_signal.reassign'`;
        expect(audit?.changes).toMatchObject({ assignedOwnerId: { before: null, after: "own-b" } });
      });

      it("lets only an admin change routing, validates it, and audits the change", async () => {
        as("manager", orgA);
        expect((await put({ timezone: "Europe/London" })).status).toBe(403);
        as("admin", orgA);
        expect((await put({ timezone: "Nowhere/Land" })).status).toBe(400);
        expect((await put({ poolOwnerIds: ["own-nobody"] })).status).toBe(400);
        const ok = await put({ timezone: "Europe/London", poolOwnerIds: ["own-a"], deadlineDays: { title_changed: 3 } });
        expect(ok.status).toBe(200);
        const body = (await ok.json()) as { timezone: string; effectiveDeadlines: Record<string, number> };
        expect(body.timezone).toBe("Europe/London");
        expect(body.effectiveDeadlines).toMatchObject({ title_changed: 3, person_moved_new_prospect: 2, new_target_person: 5 });
        const [audit] = await t.sql`SELECT action FROM audit_log WHERE action = 'gtm_routing.update' AND org_id = ${orgA}`;
        expect(audit?.action).toBe("gtm_routing.update");
        as("viewer", orgB);
        const other = (await (await routingRoute.GET()).json()) as { timezone: string };
        expect(other.timezone).toBe("UTC");
      });

      it("answers assignedTo=me with the viewer's own HubSpot owner's signals", async () => {
        const mine = await seedSignal(orgA);
        await seedSignal(orgA);
        await t.sql`UPDATE gtm_signals SET assigned_owner_id = 'own-a' WHERE id = ${mine}`;
        tenantMock.mockResolvedValue({ orgId: orgA, userId: users[orgA], hubId: "hub", role: "viewer", ownerHubspotId: "own-a" });
        const body = (await (await signalsRoute.GET(new Request("http://localhost/api/gtm/signals?assignedTo=me&status=new"))).json()) as {
          signals: { id: string; assigneeName: string }[];
          counts: { mine: number };
          viewerOwnerId: string;
        };
        expect(body.signals.map((s) => [s.id, s.assigneeName])).toEqual([[mine, "Ann Owner"]]);
        expect(body.counts.mine).toBe(1);
        expect(body.viewerOwnerId).toBe("own-a");
      });
    });

    it("never spends on a reveal without an explicit confirm, and says so when Apollo is not connected", async () => {
      const id = await seedSignal(orgA);
      as("admin", orgA);
      const unconfirmed = await reveal(id, {});
      expect(unconfirmed.status).toBe(400);
      expect(((await unconfirmed.json()) as { estimate?: unknown }).estimate).toBeTruthy();
      const noSource = await reveal(id, { confirm: true });
      expect(noSource.status).toBe(409);
      expect((await t.sql`SELECT count(*)::int AS n FROM gtm_credit_ledger`)[0].n).toBe(0);
    });
  });

  describe("monitoring reports", () => {
    beforeEach(async () => {
      await t.sql`DELETE FROM gtm_signals`;
    });

    it("reports, drills and exports only the caller org's signals, to every role", async () => {
      const recent = new Date(Date.now() - 3_600_000).toISOString();
      await t.sql`INSERT INTO gtm_signals (org_id, type, subject, evidence, status, created_at) VALUES
        (${orgA}, 'title_changed', '{"personName":"Cy"}'::jsonb, '{}'::jsonb, 'actioned', ${recent}),
        (${orgB}, 'title_changed', '{"personName":"Bo"}'::jsonb, '{}'::jsonb, 'actioned', ${recent}),
        (${orgB}, 'title_changed', '{"personName":"Di"}'::jsonb, '{}'::jsonb, 'new', ${recent})`;
      const reports = await import("./reports/route");
      const drill = await import("./reports/drill/route");
      const exp = await import("./reports/export/route");
      as("viewer", orgA);
      const body = (await (await reports.GET(new Request("http://localhost/api/gtm/reports"))).json()) as { totals: { signals: number }; weeks: { weekStart: string }[] };
      expect(body.totals.signals).toBe(1);
      const d = (await (await drill.GET(new Request(`http://localhost/x?week=${body.weeks[0].weekStart}`))).json()) as { signals: unknown[] };
      expect(d.signals).toHaveLength(1);
      expect((await drill.GET(new Request("http://localhost/x?week=last-week"))).status).toBe(400);
      const csv = await exp.GET(new Request("http://localhost/x"));
      expect(csv.headers.get("content-type")).toContain("text/csv");
      expect((await csv.text()).trim().split("\n").at(-1)).toBe(",report_total,1,1,0,0,0");
    });

    it("refuses the digest cron without the cron secret", async () => {
      const cron = await import("../cron/gtm-digest/route");
      const { NextRequest } = await import("next/server");
      const res = await cron.GET(new NextRequest("http://localhost/api/cron/gtm-digest", { headers: { authorization: "Bearer wrong" } }));
      expect([401, 500]).toContain(res.status);
    });
  });

  describe("cancelling and listing runs", () => {
    const cancel = async (runId: string) => {
      const res = await cancelRoute.POST(new Request("http://localhost/x", { method: "POST" }), { params: Promise.resolve({ runId }) });
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };
    const listRuns = async (query = "") => {
      const res = await runsRoute.GET(new Request(`http://localhost/api/gtm/runs${query}`));
      return { status: res.status, body: (await res.json()) as { runs?: Record<string, unknown>[]; error?: string } };
    };

    it("lets a viewer change nothing, and reads another org's run as absent", async () => {
      const playId = await seedPlay(orgA, "A play");
      const runId = await seedRun(orgA, playId);
      as("viewer", orgA);
      expect((await cancel(runId)).status).toBe(403);
      as("admin", orgB);
      expect((await cancel(runId)).status).toBe(404);
      const [run] = await t.sql`SELECT status FROM gtm_play_runs WHERE id = ${runId}`;
      expect(run.status).toBe("awaiting_enrichment");
    });

    it("cancels a waiting run and audits who did it", async () => {
      const playId = await seedPlay(orgA, "A play");
      const runId = await seedRun(orgA, playId);
      as("manager", orgA);
      const { status } = await cancel(runId);
      expect(status).toBe(200);
      const [run] = await t.sql`SELECT status FROM gtm_play_runs WHERE id = ${runId}`;
      expect(run.status).toBe("cancelled");
      const audit = await t.sql`SELECT user_id, entity_id FROM audit_log WHERE action = 'gtm_run.cancel' AND org_id = ${orgA}`;
      expect(audit.map((a) => [String(a.user_id), String(a.entity_id)])).toEqual([[users[orgA], runId]]);
      expect((await cancel(runId)).status).toBe(409);
    });

    it("lists only the caller org's runs, filters by play, and settles to the ledger", async () => {
      const playA = await seedPlay(orgA, "A play");
      const otherPlayA = await seedPlay(orgA, "Another A play");
      const runA = await seedRun(orgA, playA, "ready_for_review");
      await seedRun(orgA, otherPlayA, "failed");
      await seedRun(orgB, await seedPlay(orgB, "B play"));
      await t.sql`INSERT INTO gtm_credit_ledger (org_id, provider, run_id, scope_type, scope_id, entry_type, operation, estimated, actual)
                  VALUES (${orgA}, 'apollo', ${runA}, 'run', ${runA}, 'settle', 'searchCompanies', 1, 1),
                         (${orgA}, 'apollo', ${runA}, 'run', ${runA}, 'settle', 'enrichCompany', 5, 4),
                         (${orgA}, 'apollo', ${runA}, 'run', ${runA}, 'reserve', 'enrichCompany', 5, NULL)`;
      as("viewer", orgA);
      const all = await listRuns();
      expect(all.status).toBe(200);
      expect(all.body.runs).toHaveLength(2);
      const one = await listRuns(`?playId=${playA}`);
      expect(one.body.runs).toEqual([expect.objectContaining({ id: runA, playName: "A play", status: "ready_for_review", settled: 5, reserved: 0 })]);
      expect((await listRuns("?playId=not-a-play")).status).toBe(400);
    });
  });

  describe("module switch", () => {
    it("answers 404 and writes nothing for a read and a create while the GTM module is off", async () => {
      as("admin", orgOff);
      await seedPlay(orgOff, "Hidden play");
      const read = await listPlays();
      expect(read.status).toBe(404);
      expect(read.body.plays).toBeUndefined();
      const create = await postPlay({ name: "Should not exist", config: {} });
      expect(create.status).toBe(404);
      const rows = await t.sql`SELECT name FROM gtm_plays WHERE org_id = ${orgOff}`;
      expect(rows.map((r) => r.name)).toEqual(["Hidden play"]);
      const audit = await t.sql`SELECT 1 FROM audit_log WHERE org_id = ${orgOff}`;
      expect(audit).toHaveLength(0);
    });

    it("serves the same reads and creates once the module is turned on", async () => {
      as("admin", orgOff);
      await seedPlay(orgOff, "Hidden play");
      await t.sql`UPDATE organizations SET org_config = ${t.sql.json({ modules: { enabled: { revops: true, gtm: true, quoting: false } } })} WHERE id = ${orgOff}`;
      try {
        const read = await listPlays();
        expect(read.status).toBe(200);
        expect(read.body.plays?.map((p) => p.name)).toEqual(["Hidden play"]);
        expect((await postPlay({ name: "Now allowed", config: { objective: "x" } })).status).toBe(201);
      } finally {
        await t.sql`UPDATE organizations SET org_config = NULL WHERE id = ${orgOff}`;
      }
    });
  });
});
