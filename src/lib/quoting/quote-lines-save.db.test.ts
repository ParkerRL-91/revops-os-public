// @vitest-environment node
/**
 * The Line items step saves staged lines on their own, and a builder save that carries no
 * lines keeps them. Opt-in: TEST_DATABASE_URL=… npx vitest run src/lib/quoting/quote-lines-save.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";

describe.skipIf(!hasTestDb)("quote line saves", () => {
  let t: TestDatabase;
  let appDb: typeof import("@/lib/db");
  let service: typeof import("./service");
  let orgA: string, orgB: string, userA: string;
  const line = { key: "n1", hubspotId: null, productId: "9", sku: "S", name: "Seat", quantity: 2, startDate: null, uplift: null, baseline: null, removed: false };

  beforeAll(async () => {
    t = await createTestDatabase("revops_quote_lines_save");
    appDb = await bindAppDb(t.url);
    service = await import("./service");
    orgA = await seedOrg(t.sql, { name: "Lines A" });
    orgB = await seedOrg(t.sql, { name: "Lines B" });
    userA = await seedUser(t.sql, orgA, { role: "admin" });
  }, 180_000);

  afterAll(async () => {
    await appDb?.client?.end?.({ timeout: 5 }).catch(() => {});
    await t?.drop();
  });

  const access = (orgId: string) => ({ mode: "OPEN" as const, userId: userA, role: "ADMIN" as const, hubspotOwnerId: null, visibleOwnerIds: null, orgId });

  async function quote(payload: unknown) {
    const [row] = await t.sql<{ id: string }[]>`
      INSERT INTO quoting_quotes (org_id, deal_id, created_by_user_id, name, payload) VALUES (${orgA}, 'D1', ${userA}, 'Q', ${t.sql.json(payload as never)}) RETURNING id`;
    return row.id;
  }
  const payloadOf = async (id: string) => (await t.sql<{ payload: Record<string, unknown> }[]>`SELECT payload FROM quoting_quotes WHERE id = ${id}`)[0].payload;

  it("keeps the staged lines when the builder saves a payload without them", async () => {
    const id = await quote({ details: { title: "Old" }, lines: [line] });
    await service.saveQuote({ orgId: orgA, quoteId: id, access: access(orgA), payload: { details: { title: "New" } }, contextLoadedAt: new Date() });
    const saved = await payloadOf(id);
    expect(saved.details).toEqual({ title: "New" });
    expect(saved.lines).toEqual([line]);
  });

  it("replaces the lines when a save carries them", async () => {
    const id = await quote({ lines: [line] });
    await service.saveQuote({ orgId: orgA, quoteId: id, access: access(orgA), payload: { lines: [] }, contextLoadedAt: new Date() });
    expect((await payloadOf(id)).lines).toEqual([]);
  });

  it("saves only the lines and leaves the rest of the draft as it is", async () => {
    const id = await quote({ details: { title: "Keep me" }, order: ["a"] });
    expect((await service.saveQuoteLines({ orgId: orgA, quoteId: id, access: access(orgA), lines: [line] })).status).toBe("ok");
    expect(await payloadOf(id)).toEqual({ details: { title: "Keep me" }, order: ["a"], lines: [line] });
  });

  it("does not find another org's quote", async () => {
    const id = await quote({});
    expect((await service.saveQuoteLines({ orgId: orgB, quoteId: id, access: access(orgB), lines: [line] })).status).toBe("not_found");
    expect((await payloadOf(id)).lines).toBeUndefined();
  });
});
