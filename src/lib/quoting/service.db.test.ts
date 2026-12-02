// @vitest-environment node
/**
 * Quote service against real quoting_* rows — tenant isolation, the four access
 * modes with two owners and one team (the full matrix), and one primary quote per deal.
 *
 * Opt-in:
 *   TEST_DATABASE_URL=… npx vitest run src/lib/quoting/service.db.test.ts
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";
import type { AccessMode } from "./access";

type Service = typeof import("./service");
type Teams = typeof import("./teams");

describe.skipIf(!hasTestDb)("Quoting quote service", () => {
  let t: TestDatabase;
  let svc: Service;
  let teams: Teams;
  let orgA: string;
  let orgB: string;
  let rep1: string;
  let rep2: string;
  let rep3: string;
  let unmapped: string;
  let admin: string;
  let repB: string;
  const quoteByDeal: Record<string, string> = {};

  const caller = (userId: string, hubspotOwnerId: string | null, role = "viewer") => ({ userId, role, hubspotOwnerId });

  async function setMode(orgId: string, mode: AccessMode) {
    await t.sql`INSERT INTO quoting_settings (org_id, access_mode) VALUES (${orgId}, ${mode})
                ON CONFLICT (org_id) DO UPDATE SET access_mode = ${mode}`;
  }

  async function primaryCount(orgId: string, dealId: string) {
    const [row] = await t.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM quoting_quotes WHERE org_id = ${orgId} AND deal_id = ${dealId} AND is_primary`;
    return row.n;
  }

  beforeAll(async () => {
    t = await createTestDatabase("revops_quoting_svc");
    await bindAppDb(t.url);
    svc = await import("./service");
    teams = await import("./teams");
    orgA = await seedOrg(t.sql);
    orgB = await seedOrg(t.sql);
    rep1 = await seedUser(t.sql, orgA, { role: "viewer" });
    rep2 = await seedUser(t.sql, orgA, { role: "viewer" });
    rep3 = await seedUser(t.sql, orgA, { role: "viewer" });
    unmapped = await seedUser(t.sql, orgA, { role: "viewer" });
    admin = await seedUser(t.sql, orgA, { role: "admin" });
    repB = await seedUser(t.sql, orgB, { role: "viewer" });
    await t.sql`UPDATE users SET hubspot_owner_id = 'hs-1' WHERE id = ${rep1}`;
    await t.sql`UPDATE users SET hubspot_owner_id = 'hs-2' WHERE id = ${rep2}`;
    await t.sql`UPDATE users SET hubspot_owner_id = 'hs-3' WHERE id = ${rep3}`;
    await t.sql`UPDATE users SET hubspot_owner_id = 'hs-1' WHERE id = ${repB}`;
    await teams.createTeam(orgA, { name: "East", memberIds: [rep1, rep2] });

    await setMode(orgA, "OPEN");
    const open = (userId: string, owner: string | null) => svc.loadAccessContext(orgA, caller(userId, owner));
    // d1 is rep1's deal but rep3 created its quote; d2 rep2's; d3 rep3's; d0 has no owner.
    for (const [dealId, owner, creator, creatorOwner] of [
      ["d1", "hs-1", rep3, "hs-3"],
      ["d2", "hs-2", rep2, "hs-2"],
      ["d3", "hs-3", rep1, "hs-1"],
      ["d0", null, rep1, "hs-1"],
    ] as const) {
      const q = await svc.createQuote({
        orgId: orgA,
        dealId,
        access: await open(creator, creatorOwner),
        name: `Quote ${dealId}`,
        makePrimary: false,
        dealOwnerId: owner,
      });
      quoteByDeal[dealId] = q.id;
    }
    const bAccess = await svc.loadAccessContext(orgB, caller(repB, "hs-1"));
    quoteByDeal.b1 = (
      await svc.createQuote({ orgId: orgB, dealId: "d1", access: bAccess, name: "Org B quote", makePrimary: false, dealOwnerId: "hs-1" })
    ).id;
  }, 60_000);

  afterAll(async () => {
    const { client } = await import("@/lib/db");
    await client.end({ timeout: 5 });
    await t?.drop();
  });

  describe("tenant isolation", () => {
    it("two orgs with the same deal id never see each other's quotes", async () => {
      await setMode(orgA, "OPEN");
      const a = await svc.listQuotes(orgA, "d1", await svc.loadAccessContext(orgA, caller(admin, null, "admin")));
      expect(a.map((q) => q.name)).toEqual(["Quote d1"]);
      const b = await svc.listQuotes(orgB, "d1", await svc.loadAccessContext(orgB, caller(repB, "hs-1")));
      expect(b.map((q) => q.name)).toEqual(["Org B quote"]);
    });

    it("an org A caller cannot locate, edit or delete an org B quote by id", async () => {
      const access = await svc.loadAccessContext(orgA, caller(admin, null, "admin"));
      expect((await svc.locateQuote(orgA, quoteByDeal.b1, access, "view")).status).toBe("not_found");
      expect((await svc.saveQuote({ orgId: orgA, quoteId: quoteByDeal.b1, access, payload: { x: 1 }, contextLoadedAt: new Date() })).status).toBe("not_found");
      expect((await svc.deleteQuote(orgA, quoteByDeal.b1, access)).status).toBe("not_found");
      const [row] = await t.sql<{ payload: unknown }[]>`SELECT payload FROM quoting_quotes WHERE id = ${quoteByDeal.b1}`;
      expect(row.payload).toBeNull();
    });
  });

  describe("loadAccessContext (access matrix)", () => {
    it("defaults to OPEN with no settings row", async () => {
      const ctx = await svc.loadAccessContext(orgB, caller(repB, "hs-1"));
      expect(ctx.mode).toBe("OPEN");
      expect(ctx.visibleOwnerIds).toBeNull();
    });

    it("is unrestricted for an admin in every mode", async () => {
      await setMode(orgA, "TEAMS");
      expect((await svc.loadAccessContext(orgA, caller(admin, "hs-9", "admin"))).visibleOwnerIds).toBeNull();
    });

    it("DEAL_OWNERSHIP scopes to the mapped owner; an unmapped user sees no deals", async () => {
      await setMode(orgA, "DEAL_OWNERSHIP");
      expect((await svc.loadAccessContext(orgA, caller(rep1, "hs-1"))).visibleOwnerIds).toEqual(["hs-1"]);
      expect((await svc.loadAccessContext(orgA, caller(unmapped, null))).visibleOwnerIds).toEqual([]);
    });

    it("TEAMS collects teammate owner ids; a user on no team sees only their own", async () => {
      await setMode(orgA, "TEAMS");
      const ctx = await svc.loadAccessContext(orgA, caller(rep1, "hs-1"));
      expect(new Set(ctx.visibleOwnerIds)).toEqual(new Set(["hs-1", "hs-2"]));
      expect((await svc.loadAccessContext(orgA, caller(rep3, "hs-3"))).visibleOwnerIds).toEqual(["hs-3"]);
    });
  });

  describe("two owners and one team across the four modes (rep1 on team East with rep2)", () => {
    async function view(mode: AccessMode) {
      await setMode(orgA, mode);
      const access = await svc.loadAccessContext(orgA, caller(rep1, "hs-1"));
      const out: Record<string, { view: boolean; edit: boolean }> = {};
      for (const dealId of ["d0", "d1", "d2", "d3"]) {
        const v = await svc.locateQuote(orgA, quoteByDeal[dealId], access, "view");
        const e = await svc.locateQuote(orgA, quoteByDeal[dealId], access, "edit");
        out[dealId] = { view: v.status === "ok", edit: e.status === "ok" };
      }
      return out;
    }

    it("OPEN: every quote is visible and editable", async () => {
      expect(await view("OPEN")).toEqual({
        d0: { view: true, edit: true },
        d1: { view: true, edit: true },
        d2: { view: true, edit: true },
        d3: { view: true, edit: true },
      });
    });

    it("QUOTE_OWNERSHIP: everything visible, only rep1's own quotes editable", async () => {
      expect(await view("QUOTE_OWNERSHIP")).toEqual({
        d0: { view: true, edit: true },
        d1: { view: true, edit: false },
        d2: { view: true, edit: false },
        d3: { view: true, edit: true },
      });
    });

    it("DEAL_OWNERSHIP: only rep1's deal, including a quote someone else created on it", async () => {
      expect(await view("DEAL_OWNERSHIP")).toEqual({
        d0: { view: false, edit: false },
        d1: { view: true, edit: true },
        d2: { view: false, edit: false },
        d3: { view: false, edit: false },
      });
    });

    it("TEAMS: rep1's and teammate rep2's deals", async () => {
      expect(await view("TEAMS")).toEqual({
        d0: { view: false, edit: false },
        d1: { view: true, edit: true },
        d2: { view: true, edit: true },
        d3: { view: false, edit: false },
      });
    });

    it("TEAMS: the deal list is filtered in SQL, not after the fact", async () => {
      await setMode(orgA, "TEAMS");
      const access = await svc.loadAccessContext(orgA, caller(rep3, "hs-3"));
      expect((await svc.listQuotes(orgA, "d1", access)).length).toBe(0);
      expect((await svc.listQuotes(orgA, "d3", access)).map((q) => q.canEdit)).toEqual([true]);
    });
  });

  describe("one primary quote per deal", () => {
    it("the first quote is primary; a later makePrimary quote from another creator demotes it", async () => {
      await setMode(orgA, "OPEN");
      const a1 = await svc.loadAccessContext(orgA, caller(rep1, "hs-1"));
      const a2 = await svc.loadAccessContext(orgA, caller(rep2, "hs-2"));
      const first = await svc.createQuote({ orgId: orgA, dealId: "p1", access: a1, name: "A", makePrimary: false, dealOwnerId: "hs-1" });
      expect(first.isPrimary).toBe(true);
      const second = await svc.createQuote({ orgId: orgA, dealId: "p1", access: a2, name: "B", makePrimary: false, dealOwnerId: "hs-1" });
      expect(second.isPrimary).toBe(false);
      const third = await svc.createQuote({ orgId: orgA, dealId: "p1", access: a2, name: "C", makePrimary: true, dealOwnerId: "hs-1" });
      expect(third.isPrimary).toBe(true);
      expect(await primaryCount(orgA, "p1")).toBe(1);

      expect((await svc.setPrimary(orgA, first.id, a1)).status).toBe("ok");
      expect(await primaryCount(orgA, "p1")).toBe(1);
      const list = await svc.listQuotes(orgA, "p1", a1);
      expect(list[0]).toMatchObject({ id: first.id, isPrimary: true });
    });

    it("deleting the primary promotes the most recent sibling; the last quote cannot be deleted", async () => {
      await setMode(orgA, "OPEN");
      const a1 = await svc.loadAccessContext(orgA, caller(rep1, "hs-1"));
      const x = await svc.createQuote({ orgId: orgA, dealId: "p2", access: a1, name: "X", makePrimary: false, dealOwnerId: "hs-1" });
      const y = await svc.createQuote({ orgId: orgA, dealId: "p2", access: a1, name: "Y", makePrimary: false, dealOwnerId: "hs-1" });
      expect((await svc.deleteQuote(orgA, x.id, a1)).status).toBe("ok");
      expect(await primaryCount(orgA, "p2")).toBe(1);
      expect((await svc.listQuotes(orgA, "p2", a1))[0]).toMatchObject({ id: y.id, isPrimary: true });
      await expect(svc.deleteQuote(orgA, y.id, a1)).rejects.toBeInstanceOf(svc.LastQuoteError);
      const [audit] = await t.sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM audit_log WHERE org_id = ${orgA} AND action = 'quoting_quote.delete' AND entity_id = ${x.id}`;
      expect(audit.n).toBe(1);
    });

    it("a delete racing a real export never silently cascades away a committed export version", async () => {
      await setMode(orgA, "OPEN");
      const a1 = await svc.loadAccessContext(orgA, caller(rep1, "hs-1"));
      await svc.createQuote({ orgId: orgA, dealId: "p3", access: a1, name: "Keep", makePrimary: false, dealOwnerId: "hs-1" });
      const target = await svc.createQuote({ orgId: orgA, dealId: "p3", access: a1, name: "Exported", makePrimary: false, dealOwnerId: "hs-1" });
      const [build] = await t.sql<{ id: string }[]>`
        INSERT INTO quoting_quote_builds (org_id, quote_id, build_key, deal_id, status, approval_state, created_by_user_id)
        VALUES (${orgA}, ${target.id}, 'lock-order', 'p3', 'PENDING', 'DRAFT', ${rep1}) RETURNING id`;
      // Opens a window after the delete has read its impact, so an unlocked export can slip in.
      await t.sql`CREATE OR REPLACE FUNCTION slow_quote_delete_fn() RETURNS trigger AS $$ BEGIN PERFORM pg_sleep(0.6); RETURN OLD; END $$ LANGUAGE plpgsql`;
      await t.sql`CREATE TRIGGER slow_quote_delete BEFORE DELETE ON quoting_quotes FOR EACH ROW EXECUTE FUNCTION slow_quote_delete_fn()`;
      try {
        const exporter = await import("./pdf/export");
        const renderer = new (await import("./pdf/renderer")).FakePdfRenderer();
        const hubspot = {
          getDeal: async () => ({ properties: { dealname: "Deal", deal_currency_code: "USD", hubspot_owner_id: "hs-1" }, associations: {} }),
          getCompany: async () => ({ properties: { name: "Co" } }),
          batchReadLineItems: async () => [],
          uploadFile: async () => ({ id: "file-1", url: "https://files.example/file-1" }),
          createDealNote: async () => ({ id: "note-1" }),
        };
        const deletion = svc.deleteQuote(orgA, target.id, a1).then(
          () => "deleted" as const,
          (e) => (e instanceof svc.ExportedQuoteError ? ("refused" as const) : Promise.reject(e))
        );
        await new Promise((r) => setTimeout(r, 150));
        const exported = await exporter.exportQuote(
          {
            orgId: orgA,
            userId: rep1,
            quoteId: target.id,
            buildId: build.id,
            content: {
              title: "Deal quote",
              validUntil: "2026-12-31",
              quoteDate: "2026-11-08",
              contentHash: "a".repeat(64),
              approvalRequired: false,
              columnConfig: (await import("./templates")).defaultColumnConfig(),
              headerConfig: (await import("./templates")).defaultHeaderConfig(),
              sections: [],
            },
          },
          { hubspot: hubspot as never, renderer, sleep: async () => {} }
        );
        const outcome = await deletion;
        const [quoteRow] = await t.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM quoting_quotes WHERE id = ${target.id}`;
        const [versionRow] = await t.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM quoting_export_versions WHERE quote_id = ${target.id}`;
        if (exported.ok) {
          expect(outcome).toBe("refused");
          expect(quoteRow.n).toBe(1);
          expect(versionRow.n).toBe(1);
        } else {
          expect(exported).toMatchObject({ reason: "not_found" });
          expect(outcome).toBe("deleted");
          expect(quoteRow.n).toBe(0);
        }
      } finally {
        await t.sql`DROP TRIGGER IF EXISTS slow_quote_delete ON quoting_quotes`;
        await t.sql`DROP FUNCTION IF EXISTS slow_quote_delete_fn()`;
      }
    });

    it("primary changes on one org never touch the other org's quote on the same deal id", async () => {
      await setMode(orgA, "OPEN");
      const a1 = await svc.loadAccessContext(orgA, caller(rep1, "hs-1"));
      await svc.createQuote({ orgId: orgA, dealId: "d1", access: a1, name: "A d1 again", makePrimary: true, dealOwnerId: "hs-1" });
      expect(await primaryCount(orgB, "d1")).toBe(1);
    });
  });

  describe("one primary quote per deal is a database constraint", () => {
    const insertQuote = (orgId: string, dealId: string, userId: string, isPrimary: boolean, updatedAt = "now()") =>
      t.sql.unsafe(
        `INSERT INTO quoting_quotes (org_id, deal_id, created_by_user_id, name, is_primary, updated_at)
         VALUES ('${orgId}', '${dealId}', '${userId}', 'raw', ${isPrimary}, ${updatedAt === "now()" ? "now()" : `'${updatedAt}'`})`
      );

    it("the database rejects a second primary row for the same org and deal", async () => {
      await insertQuote(orgA, "ix1", rep1, true);
      await expect(insertQuote(orgA, "ix1", rep2, true)).rejects.toMatchObject({ code: "23505" });
      await insertQuote(orgA, "ix1", rep2, false);
      expect(await primaryCount(orgA, "ix1")).toBe(1);
    });

    it("two orgs may each hold a primary on the same deal id", async () => {
      await insertQuote(orgA, "ix2", rep1, true);
      await insertQuote(orgB, "ix2", repB, true);
      expect(await primaryCount(orgA, "ix2")).toBe(1);
      expect(await primaryCount(orgB, "ix2")).toBe(1);
    });

    it("QUOTE_OWNERSHIP: concurrent makePrimary creates from two creators leave exactly one primary", async () => {
      await setMode(orgA, "QUOTE_OWNERSHIP");
      const a1 = await svc.loadAccessContext(orgA, caller(rep1, "hs-1"));
      const a2 = await svc.loadAccessContext(orgA, caller(rep2, "hs-2"));
      await svc.createQuote({ orgId: orgA, dealId: "ix3", access: a1, name: "seed", makePrimary: false, dealOwnerId: "hs-1" });
      const made = await Promise.all(
        [a1, a2, a1, a2].map((access, i) =>
          svc.createQuote({ orgId: orgA, dealId: "ix3", access, name: `c${i}`, makePrimary: true, dealOwnerId: "hs-1" })
        )
      );
      expect(made).toHaveLength(4);
      expect(await primaryCount(orgA, "ix3")).toBe(1);
    });

    it("QUOTE_OWNERSHIP: creators promote each other's quotes by turns and the old primary is always demoted", async () => {
      await setMode(orgA, "QUOTE_OWNERSHIP");
      const a1 = await svc.loadAccessContext(orgA, caller(rep1, "hs-1"));
      const a2 = await svc.loadAccessContext(orgA, caller(rep2, "hs-2"));
      const q1 = await svc.createQuote({ orgId: orgA, dealId: "ix4", access: a1, name: "r1", makePrimary: false, dealOwnerId: "hs-1" });
      const q2 = await svc.createQuote({ orgId: orgA, dealId: "ix4", access: a2, name: "r2", makePrimary: false, dealOwnerId: "hs-1" });
      expect((await svc.setPrimary(orgA, q2.id, a2)).status).toBe("ok");
      expect((await svc.setPrimary(orgA, q1.id, a1)).status).toBe("ok");
      await Promise.all([svc.setPrimary(orgA, q2.id, a2), svc.setPrimary(orgA, q1.id, a1)]);
      expect(await primaryCount(orgA, "ix4")).toBe(1);
    });

    it("the migration demotes duplicate primaries (keeping the newest) so the index applies to existing data", async () => {
      const mig = await createTestDatabase("revops_quoting_mig", { migrate: false });
      try {
        const journal = JSON.parse(readFileSync(path.resolve(process.cwd(), "drizzle/meta/_journal.json"), "utf8")) as {
          entries: { tag: string }[];
        };
        const ownTag = journal.entries.map((e) => e.tag).find((tag) => tag.includes("quoting_one_primary_per_deal"));
        expect(ownTag, "journal entry for the one-primary-per-deal migration").toBeDefined();
        const run = async (tag: string) => {
          const text = readFileSync(path.resolve(process.cwd(), "drizzle", `${tag}.sql`), "utf8");
          for (const stmt of text.split("--> statement-breakpoint")) if (stmt.trim()) await mig.sql.unsafe(stmt);
        };
        for (const e of journal.entries) if (e.tag !== ownTag) await run(e.tag);

        const org = await seedOrg(mig.sql);
        const other = await seedOrg(mig.sql);
        const u = await seedUser(mig.sql, org, { role: "viewer" });
        const v = await seedUser(mig.sql, other, { role: "viewer" });
        const ins = async (o: string, usr: string, deal: string, primary: boolean, at: string) => {
          const [r] = await mig.sql<{ id: string }[]>`
            INSERT INTO quoting_quotes (org_id, deal_id, created_by_user_id, name, is_primary, updated_at)
            VALUES (${o}, ${deal}, ${usr}, 'dup', ${primary}, ${at}) RETURNING id`;
          return r.id;
        };
        const oldest = await ins(org, u, "dup1", true, "2026-01-01T00:00:00Z");
        const newest = await ins(org, u, "dup1", true, "2026-03-01T00:00:00Z");
        const middle = await ins(org, u, "dup1", true, "2026-02-01T00:00:00Z");
        const lone = await ins(org, u, "solo", true, "2026-01-01T00:00:00Z");
        const otherOrg = await ins(other, v, "dup1", true, "2026-01-01T00:00:00Z");

        await run(ownTag!);

        const rows = await mig.sql<{ id: string; is_primary: boolean }[]>`SELECT id, is_primary FROM quoting_quotes`;
        const primary = new Set(rows.filter((r) => r.is_primary).map((r) => r.id));
        expect(primary).toEqual(new Set([newest, lone, otherOrg]));
        expect(primary.has(oldest) || primary.has(middle)).toBe(false);
        expect(rows).toHaveLength(5);
      } finally {
        await mig.drop();
      }
    }, 60_000);
  });

  describe("content hash", () => {
    it("saving stores a sha256 of the canonical payload, stable under key order", async () => {
      await setMode(orgA, "OPEN");
      const a1 = await svc.loadAccessContext(orgA, caller(rep1, "hs-1"));
      const saved = await svc.saveQuote({ orgId: orgA, quoteId: quoteByDeal.d3, access: a1, payload: { b: 2, a: [1, { d: 4, c: 3 }] }, contextLoadedAt: new Date() });
      expect(saved.status).toBe("ok");
      const [row] = await t.sql<{ content_hash: string }[]>`SELECT content_hash FROM quoting_quotes WHERE id = ${quoteByDeal.d3}`;
      expect(row.content_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(row.content_hash).toBe(svc.contentHash({ a: [1, { c: 3, d: 4 }], b: 2 }));
    });
  });
});
