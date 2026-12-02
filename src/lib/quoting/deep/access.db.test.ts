// @vitest-environment node
/**
 * Access modes through the real /api/quoting routes: OPEN, QUOTE_OWNERSHIP,
 * DEAL_OWNERSHIP and TEAMS, each as a rep, a manager and an admin (plus an unmapped rep), over
 * listing, opening, editing and creating quotes, the board, the builder context and the pricing
 * preview; then cross-org isolation. Quoting maps every non-admin RevOps role to the REP role for
 * access (see access.ts), so a manager is scoped exactly like a rep.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";
import type { TenantContext } from "@/types";

vi.mock("@/lib/auth/with-tenant", () => ({ withTenant: vi.fn() }));
vi.mock("@/lib/hubspot/batch-update", () => ({ getHubSpotClient: vi.fn() }));
import { withTenant } from "@/lib/auth/with-tenant";
import { getHubSpotClient } from "@/lib/hubspot/batch-update";
import { body, call, fakeHubspot, lines, world, type Json } from "./route-harness";

type Actor = "rep" | "mate" | "mgr" | "admin" | "unmapped";
const ROLE: Record<Actor, TenantContext["role"]> = { rep: "viewer", mate: "viewer", mgr: "manager", admin: "admin", unmapped: "viewer" };
const OWNER: Record<Actor, string | null> = { rep: "hs-rep", mate: "hs-mate", mgr: "hs-mgr", admin: null, unmapped: null };
const DEALS = { dRep: "hs-rep", dMate: "hs-mate", dMgr: "hs-mgr", dOther: "hs-x" } as const;
type Deal = keyof typeof DEALS;
const ALL_DEALS = Object.keys(DEALS) as Deal[];
type Mode = "OPEN" | "QUOTE_OWNERSHIP" | "DEAL_OWNERSHIP" | "TEAMS";

/** Deals each actor may work under each mode. The rep and their teammate share a team. */
const VISIBLE: Record<Mode, Record<Actor, Deal[]>> = {
  OPEN: { rep: ALL_DEALS, mate: ALL_DEALS, mgr: ALL_DEALS, admin: ALL_DEALS, unmapped: ALL_DEALS },
  QUOTE_OWNERSHIP: { rep: ALL_DEALS, mate: ALL_DEALS, mgr: ALL_DEALS, admin: ALL_DEALS, unmapped: ALL_DEALS },
  DEAL_OWNERSHIP: { rep: ["dRep"], mate: ["dMate"], mgr: ["dMgr"], admin: ALL_DEALS, unmapped: [] },
  TEAMS: { rep: ["dRep", "dMate"], mate: ["dRep", "dMate"], mgr: ["dMgr"], admin: ALL_DEALS, unmapped: [] },
};

describe.skipIf(!hasTestDb)("quoting access modes", () => {
  let t: TestDatabase;
  let orgA: string;
  let orgB: string;
  const u = {} as Record<Actor, string>;
  let adminB: string;
  /** quote id -> { deal, creator } */
  const quotes = new Map<string, { deal: Deal; creator: Actor }>();

  const as = (who: Actor) => vi.mocked(withTenant).mockResolvedValue({ orgId: orgA, userId: u[who], hubId: "hub", role: ROLE[who], ownerHubspotId: null });
  const asAdminB = () => vi.mocked(withTenant).mockResolvedValue({ orgId: orgB, userId: adminB, hubId: "hub", role: "admin", ownerHubspotId: null });

  async function setMode(mode: Mode) {
    as("admin");
    await body(await call("settings/access", "PUT", { body: { accessMode: mode } }), 200);
  }

  beforeAll(async () => {
    t = await createTestDatabase("revops_quoting_access");
    await bindAppDb(t.url);
    orgA = await seedOrg(t.sql, { name: "Access A" });
    orgB = await seedOrg(t.sql, { name: "Access B" });
    for (const who of Object.keys(ROLE) as Actor[]) {
      u[who] = await seedUser(t.sql, orgA, { role: ROLE[who] });
      if (OWNER[who]) await t.sql`UPDATE users SET hubspot_owner_id = ${OWNER[who]} WHERE id = ${u[who]}`;
    }
    adminB = await seedUser(t.sql, orgB, { role: "admin" });
    for (const org of [orgA, orgB]) {
      await t.sql`UPDATE organizations SET org_config = ${t.sql.json({ modules: { enabled: { revops: true, gtm: false, quoting: true }, quotingPricing: true } })} WHERE id = ${org}`;
    }
    world.deals = Object.fromEntries(
      ALL_DEALS.map((d) => [d, { owner: DEALS[d], name: `Deal ${d}`, currency: "USD", lines: lines(d, [["Seat-A", 100, 2]]) }])
    );
    vi.mocked(getHubSpotClient).mockImplementation(async () => fakeHubspot() as never);

    as("admin");
    await body(await call("teams", "POST", { body: { name: "East", memberIds: [u.rep, u.mate] } }), 201);
    await setMode("OPEN");
    // Every actor authors a quote on every deal while the org is OPEN.
    for (const who of ["rep", "mate", "mgr", "admin"] as Actor[]) {
      for (const deal of ALL_DEALS) {
        as(who);
        const q = (await body(await call("quotes", "POST", { body: { dealId: deal, name: `${who} on ${deal}` } }), 201)).quote;
        quotes.set(q.id, { deal, creator: who });
      }
    }
  }, 180_000);

  afterAll(async () => {
    await t?.drop();
  });

  const MODES: Mode[] = ["OPEN", "QUOTE_OWNERSHIP", "DEAL_OWNERSHIP", "TEAMS"];
  const ACTORS: Actor[] = ["rep", "mgr", "admin", "unmapped"];

  for (const mode of MODES) {
    describe(mode, () => {
      for (const actor of ACTORS) {
        it(`as ${actor}: lists, opens, edits and creates exactly what the mode allows`, async () => {
          await setMode(mode);
          as(actor);
          const visible = VISIBLE[mode][actor];
          const canEdit = (creator: Actor, deal: Deal) =>
            actor === "admin" || mode === "OPEN" ? true : mode === "QUOTE_OWNERSHIP" ? creator === actor : visible.includes(deal);

          for (const deal of ALL_DEALS) {
            const listed = (await body(await call("quotes", "GET", { query: `?dealId=${deal}` }), 200)).quotes as Json[];
            const expected = [...quotes].filter(([, q]) => q.deal === deal && visible.includes(deal)).map(([id]) => id).sort();
            expect(listed.map((q) => q.id).sort(), `${mode} ${actor} list ${deal}`).toEqual(expected);
            for (const q of listed) expect(q.canEdit, `${mode} ${actor} canEdit ${q.name}`).toBe(canEdit(quotes.get(q.id)!.creator, deal));

            const create = await call("quotes", "POST", { body: { dealId: deal, name: "probe" } });
            expect(create.status, `${mode} ${actor} create on ${deal}`).toBe(visible.includes(deal) ? 201 : 403);
            if (create.status === 201) {
              as("admin");
              await call("quotes/[quoteId]", "DELETE", { params: { quoteId: (await create.json()).quote.id } });
              as(actor);
            }

            const ctx = await call("context/[dealId]", "GET", { params: { dealId: deal } });
            expect(ctx.status, `${mode} ${actor} builder ${deal}`).toBe(visible.includes(deal) ? 200 : 403);
            const preview = await call("pricing/preview/[dealId]", "GET", { params: { dealId: deal } });
            expect(preview.status, `${mode} ${actor} preview ${deal}`).toBe(visible.includes(deal) ? 200 : 403);
          }

          for (const [quoteId, q] of quotes) {
            const open = await call("quotes/[quoteId]", "GET", { params: { quoteId } });
            expect(open.status, `${mode} ${actor} open ${q.creator}/${q.deal}`).toBe(visible.includes(q.deal) ? 200 : 404);
            const save = await call("quotes/[quoteId]", "PUT", { params: { quoteId }, body: { payload: { details: { title: `edited by ${actor}` } } } });
            const want = !visible.includes(q.deal) ? 404 : canEdit(q.creator, q.deal) ? 200 : 403;
            expect(save.status, `${mode} ${actor} save ${q.creator}/${q.deal}`).toBe(want);
          }

          const board = await body(await call("quotes/board", "GET", { query: "?view=all" }), 200);
          const onBoard = (Object.values(board.columns) as Json[][]).flat().map((c) => String(c.id).replace(/^quote-/, ""));
          const expectedBoard = [...quotes].filter(([, q]) => visible.includes(q.deal)).map(([id]) => id);
          expect(onBoard.sort(), `${mode} ${actor} board`).toEqual(expectedBoard.sort());
        });
      }
    });
  }

  it("a deal reassigned in HubSpot moves its quotes with it once the builder re-reads the owner", async () => {
    await setMode("DEAL_OWNERSHIP");
    world.deals.dOther.owner = "hs-rep";
    as("admin");
    await body(await call("context/[dealId]", "GET", { params: { dealId: "dOther" } }), 200);
    as("rep");
    const listed = (await body(await call("quotes", "GET", { query: "?dealId=dOther" }), 200)).quotes as Json[];
    expect(listed).toHaveLength(4);
    world.deals.dOther.owner = "hs-x";
    as("admin");
    await body(await call("context/[dealId]", "GET", { params: { dealId: "dOther" } }), 200);
    as("rep");
    expect((await body(await call("quotes", "GET", { query: "?dealId=dOther" }), 200)).quotes).toEqual([]);
    await setMode("OPEN");
  });

  it("another org's admin sees, opens, edits, deletes and decides nothing of this org", async () => {
    await setMode("OPEN");
    const [quoteId] = [...quotes.keys()];
    asAdminB();
    for (const deal of ALL_DEALS) {
      expect((await body(await call("quotes", "GET", { query: `?dealId=${deal}` }), 200)).quotes).toEqual([]);
    }
    expect((await call("quotes/[quoteId]", "GET", { params: { quoteId } })).status).toBe(404);
    expect((await call("quotes/[quoteId]", "PUT", { params: { quoteId }, body: { payload: {} } })).status).toBe(404);
    expect((await call("quotes/[quoteId]", "DELETE", { params: { quoteId } })).status).toBe(404);
    expect((await call("quotes/[quoteId]/primary", "POST", { params: { quoteId } })).status).toBe(404);
    expect((await call("export/preview", "POST", { body: { quoteId } })).status).toBe(404);
    expect((await call("approvals", "POST", { body: { quoteId, buildId: "x-org" } })).status).toBe(404);
    const board = await body(await call("quotes/board", "GET", { query: "?view=all" }), 200);
    expect((Object.values(board.columns) as Json[][]).flat()).toEqual([]);
    const [{ n }] = await t.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM quoting_quotes WHERE org_id = ${orgA}`;
    expect(n).toBe(16);
  });
});
