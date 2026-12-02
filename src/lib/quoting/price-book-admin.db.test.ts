// @vitest-environment node
/**
 * Price book administration on Postgres: books, drafts, the impact preview, token-bound
 * apply, deactivation baselines, the switch guard and org isolation. HubSpot is an in-memory fake.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/lib/quoting/price-book-admin.db.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";
import type { DealContextReader } from "./context";
import type { AuditEvent } from "./price-book-admin";

const USERS_STEPS = [{ type: "tiered", mode: "graduated", tiers: [{ upTo: 50, unitPrice: { AUD: 899 } }, { upTo: 100, unitPrice: { AUD: 699 } }, { upTo: null, unitPrice: { AUD: 549 } }] }];

describe.skipIf(!hasTestDb)("price book administration", () => {
  let t: TestDatabase;
  let appDb: typeof import("@/lib/db");
  let admin: typeof import("./price-book-admin");
  let orgA: string, orgB: string, userA: string, userB: string;
  let events: AuditEvent[];
  const audit = async (e: AuditEvent) => {
    events.push(e);
  };
  const ctx = (orgId: string, userId: string) => ({ orgId, userId, hubId: "hub", role: "admin" as const, ownerHubspotId: null });

  // One open deal 501 (AUD) with a Users line of 60 at HubSpot's 899, a Year 2 line, and a Platform line.
  const lines: Record<string, Record<string, string>> = {
    101: { name: "Users", hs_product_id: "P-USERS", quantity: "60", price: "899", amount: "53940" },
    102: { name: "Users – Year 2", hs_product_id: "P-USERS", quantity: "20", price: "925.97", amount: "18519.4", hs_recurring_billing_start_date: "2036-01-01" },
    103: { name: "Platform", hs_product_id: "P-PLATFORM", quantity: "1", price: "32500", amount: "32500" },
  };
  const reader: DealContextReader = {
    getDeal: async () => ({ properties: { dealname: "Deal One", deal_currency_code: "AUD" }, associations: { line_items: { results: Object.keys(lines).map((id) => ({ id })) } } }),
    getCompany: async () => ({ properties: {} }),
    batchReadLineItems: async (ids) => ids.map((id) => ({ id, properties: lines[id] })),
  };

  async function setSwitch(org: string, user: string, priceBook: boolean) {
    const { writeValidatedConfigSection: write } = await import("@/lib/config/write-section");
    return write({ ctx: ctx(org, user), key: "modules", partial: { enabled: { revops: true, gtm: false, quoting: true }, quotingPricing: true, quotingPriceBook: priceBook } });
  }

  async function bookAndEntry(org = orgA, user = userA) {
    const book = await admin.savePriceBook({ orgId: org, userId: user, name: `Standard ${Math.random()}`, description: null, when: null, priority: 100, audit });
    if (book.status !== "saved") throw new Error(book.status);
    const entry = await admin.savePriceBookEntry({ orgId: org, userId: user, bookId: book.book.id, productId: "P-USERS", productName: "Users", productSku: "USR", steps: USERS_STEPS, minLine: null, notes: null, audit });
    if (entry.status !== "saved") throw new Error(entry.status);
    return { bookId: book.book.id, entry: entry.entry };
  }

  async function preview(bookId: string, action: "activate" | "apply_draft" | "deactivate", org = orgA) {
    const started = await admin.startImpactPreview({ orgId: org, userId: userA, bookId, productId: "P-USERS", action });
    if (started.status !== "started") throw new Error(started.status);
    await admin.runImpactPreview(org, started.previewId, reader);
    return (await admin.getPreview(org, started.previewId))!;
  }

  beforeAll(async () => {
    t = await createTestDatabase("revops_price_book_admin");
    appDb = await bindAppDb(t.url);
    admin = await import("./price-book-admin");
    orgA = await seedOrg(t.sql, { name: "Book A" });
    orgB = await seedOrg(t.sql, { name: "Book B" });
    userA = await seedUser(t.sql, orgA, { role: "admin" });
    userB = await seedUser(t.sql, orgB, { role: "admin" });
    await t.sql`INSERT INTO crm_objects (org_id, object_type, hubspot_id, properties) VALUES
      (${orgA}, 'deals', '501', '{"dealname":"Deal One","hs_is_closed":"false"}'::jsonb),
      (${orgA}, 'deals', '502', '{"dealname":"Closed","hs_is_closed":"true"}'::jsonb),
      (${orgA}, 'line_items', '101', '{"hs_product_id":"P-USERS"}'::jsonb),
      (${orgA}, 'line_items', '109', '{"hs_product_id":"P-USERS"}'::jsonb)`;
    await t.sql`INSERT INTO crm_associations (org_id, from_object_type, from_object_id, to_object_type, to_object_id) VALUES
      (${orgA}, 'deals', '501', 'line_items', '101'), (${orgA}, 'deals', '502', 'line_items', '109')`;
  }, 180_000);

  afterAll(async () => {
    await appDb?.client?.end?.({ timeout: 5 }).catch(() => {});
    await t?.drop();
  });

  beforeEach(async () => {
    events = [];
    await t.sql`UPDATE quoting_product_prices SET active = false`;
    await t.sql`DELETE FROM quoting_line_terms`;
    await t.sql`DELETE FROM quoting_pricing_runs`;
    await t.sql`DELETE FROM quoting_quote_builds`;
    for (const [org, user] of [[orgA, userA], [orgB, userB]] as const) expect((await setSwitch(org, user, true)).ok).toBe(true);
  });

  it("saves an entry inactive, bumps its version on re-save, and audits both writes", async () => {
    const { bookId, entry } = await bookAndEntry();
    expect(entry).toMatchObject({ active: false, version: 1 });
    const again = await admin.savePriceBookEntry({ orgId: orgA, userId: userA, bookId, productId: "P-USERS", productName: "Users", productSku: "USR", steps: USERS_STEPS, minLine: null, notes: null, audit });
    expect(again).toMatchObject({ status: "saved", draft: false, entry: { version: 2 } });
    expect(events.map((e) => e.action)).toEqual(["quoting.price_book.book_create", "quoting.price_book.create", "quoting.price_book.update"]);
  });

  it("refuses an invalid entry with the field named", async () => {
    const { bookId } = await bookAndEntry();
    const bad = await admin.savePriceBookEntry({ orgId: orgA, userId: userA, bookId, productId: "P-X", productName: "X", productSku: null, steps: [{ type: "perUnit", unitPrice: { AUD: 0.004 } }], minLine: null, notes: null, audit });
    expect(bad).toMatchObject({ status: "invalid", errors: [{ field: "steps[0].unitPrice.AUD" }] });
  });

  it("previews activation: the open deal's lines change, the closed deal is ignored, and the untermed Year 2 line blocks activation", async () => {
    const { bookId } = await bookAndEntry();
    const p = await preview(bookId, "activate");
    const result = p.result as import("./price-book-admin").ImpactResult;
    expect(p.status).toBe("DONE");
    expect(result.dealsWithProduct).toBe(1);
    // 60 users: 51,940 / 60 = 865.67 per user (HubSpot holds 899).
    expect(result.changes[0].lines.find((l) => l.lineItemId === "101")).toMatchObject({ hubspotPrice: 899, after: 865.67 });
    expect(result.termsNeeded.map((x) => x.lineItemId)).toEqual(["102"]);
    expect(await admin.applyPriceBookAction({ orgId: orgA, userId: userA, bookId, productId: "P-USERS", action: "activate", token: p.id, audit })).toEqual({ status: "terms_needed" });
  });

  it("marks a changed line HubSpot holds at 0 as free today and counts it; priced lines are not marked", async () => {
    const { bookId } = await bookAndEntry();
    const saved = { ...lines[101] };
    Object.assign(lines[101], { price: "0", amount: "0" });
    try {
      const result = (await preview(bookId, "activate")).result as import("./price-book-admin").ImpactResult;
      const changed = result.changes.flatMap((d) => d.lines);
      expect(changed.find((l) => l.lineItemId === "101")).toMatchObject({ hubspotPrice: 0, after: 865.67, fromZero: true });
      expect(changed.find((l) => l.lineItemId === "102")).toMatchObject({ fromZero: false });
      expect(result.freeTodayCount).toBe(1);
    } finally {
      Object.assign(lines[101], saved);
    }
  });

  it("does not count a line as free today when no line is at 0", async () => {
    const { bookId } = await bookAndEntry();
    const result = (await preview(bookId, "activate")).result as import("./price-book-admin").ImpactResult;
    expect(result.changes.flatMap((d) => d.lines).every((l) => l.fromZero === false)).toBe(true);
    expect(result.freeTodayCount).toBe(0);
  });

  it("a line at 0 is free today only when the next reprice would charge for it", () => {
    expect(admin.isFreeToday({ hubspotPrice: 0, after: 199 })).toBe(true);
    expect(admin.isFreeToday({ hubspotPrice: 0.004, after: 199 })).toBe(true);
    expect(admin.isFreeToday({ hubspotPrice: 0, after: 0 })).toBe(false);
    expect(admin.isFreeToday({ hubspotPrice: 10, after: 199 })).toBe(false);
  });

  it("lists every approved or pending quote on the affected deals", async () => {
    const { bookId } = await bookAndEntry();
    await t.sql`INSERT INTO quoting_quote_builds (org_id, build_key, deal_id, approval_state, title) VALUES (${orgA}, 'bk-1', '501', 'APPROVED', 'Main quote')`;
    const result = (await preview(bookId, "activate")).result as import("./price-book-admin").ImpactResult;
    expect(result.approvals).toMatchObject([{ dealId: "501", quoteName: "Main quote", state: "APPROVED" }]);
  });

  it("activates only with a valid token: wrong product, stale steps, expired and reused tokens are refused", async () => {
    const { bookId } = await bookAndEntry();
    expect(await admin.savePriceBookTerms({ orgId: orgA, userId: userA, terms: [{ lineItemId: "102", dealId: "501", upliftPercent: 3, yearIndex: 1 }], audit })).toEqual({ status: "saved", count: 1 });
    const p = await preview(bookId, "activate");
    const args = { orgId: orgA, userId: userA, bookId, productId: "P-USERS", action: "activate" as const, token: p.id, audit };
    expect(await admin.applyPriceBookAction({ ...args, productId: "P-OTHER" })).toEqual({ status: "bad_token" });
    expect(await admin.applyPriceBookAction({ ...args, action: "deactivate" })).toEqual({ status: "bad_token" });
    expect(await admin.applyPriceBookAction({ ...args, now: new Date(Date.now() + 11 * 60 * 1000) })).toEqual({ status: "expired" });
    expect(await admin.applyPriceBookAction({ ...args, orgId: orgB, userId: userB })).toEqual({ status: "bad_token" });
    const applied = await admin.applyPriceBookAction(args);
    expect(applied).toMatchObject({ status: "applied", entry: { active: true } });
    expect(await admin.applyPriceBookAction(args)).toEqual({ status: "used" });
    expect(events.map((e) => e.action)).toContain("quoting.price_book.activate");
  });

  it("refuses a token whose steps changed after the preview (stale)", async () => {
    const { bookId } = await bookAndEntry();
    expect(await admin.savePriceBookTerms({ orgId: orgA, userId: userA, terms: [{ lineItemId: "102", dealId: "501", upliftPercent: 3, yearIndex: 1 }], audit })).toEqual({ status: "saved", count: 1 });
    const p = await preview(bookId, "activate");
    await admin.savePriceBookEntry({ orgId: orgA, userId: userA, bookId, productId: "P-USERS", productName: "Users", productSku: "USR", steps: [{ type: "perUnit", unitPrice: { AUD: 900 } }], minLine: null, notes: null, audit });
    expect(await admin.applyPriceBookAction({ orgId: orgA, userId: userA, bookId, productId: "P-USERS", action: "activate", token: p.id, audit })).toEqual({ status: "stale" });
  });

  it("stores a change to an active entry as a draft, and applies it only through its own preview", async () => {
    const { bookId } = await bookAndEntry();
    await t.sql`UPDATE quoting_product_prices SET active = true WHERE book_id = ${bookId}`;
    const draft = await admin.savePriceBookEntry({ orgId: orgA, userId: userA, bookId, productId: "P-USERS", productName: "Users", productSku: "USR", steps: [{ type: "perUnit", unitPrice: { AUD: 900 } }], minLine: null, notes: null, audit });
    expect(draft).toMatchObject({ status: "saved", draft: true, entry: { active: true, steps: USERS_STEPS } });
    const p = await preview(bookId, "apply_draft");
    const applied = await admin.applyPriceBookAction({ orgId: orgA, userId: userA, bookId, productId: "P-USERS", action: "apply_draft", token: p.id, audit });
    expect(applied).toMatchObject({ status: "applied", entry: { steps: [{ type: "perUnit" }], draftSteps: null } });
  });

  it("deactivation records a baseline run mapping HubSpot's price back to the book list unit", async () => {
    const { bookId } = await bookAndEntry();
    await t.sql`UPDATE quoting_product_prices SET active = true WHERE book_id = ${bookId}`;
    const p = await preview(bookId, "deactivate");
    expect(await admin.applyPriceBookAction({ orgId: orgA, userId: userA, bookId, productId: "P-USERS", action: "deactivate", token: p.id, audit })).toMatchObject({ status: "applied", entry: { active: false } });
    const [run] = await t.sql<{ trigger: string; result_json: { lines: Array<{ lineItemId: string; listUnitPrice: number; computedUnitPrice: number }> } }[]>`
      SELECT trigger, result_json FROM quoting_pricing_runs WHERE org_id = ${orgA} AND deal_id = '501'`;
    expect(run.trigger).toBe("book_deactivate");
    expect(run.result_json.lines.find((l) => l.lineItemId === "101")).toMatchObject({ computedUnitPrice: 899, listUnitPrice: 865.67 });
  });

  it("refuses to flip the price book switch while an entry is active", async () => {
    const { bookId } = await bookAndEntry();
    await t.sql`UPDATE quoting_product_prices SET active = true WHERE book_id = ${bookId}`;
    const flipped = await setSwitch(orgA, userA, false);
    expect(flipped.ok).toBe(false);
    await t.sql`UPDATE quoting_product_prices SET active = false WHERE book_id = ${bookId}`;
    expect((await setSwitch(orgA, userA, false)).ok).toBe(true);
  });

  it("refuses a book condition change while the book has an active entry, and never shows another org's books", async () => {
    const { bookId } = await bookAndEntry();
    await t.sql`UPDATE quoting_product_prices SET active = true WHERE book_id = ${bookId}`;
    const changed = await admin.savePriceBook({ orgId: orgA, userId: userA, bookId, name: "Renamed", description: null, when: { op: "EQ", source: "deal", property: "dealtype", value: "x" }, priority: 100, audit });
    expect(changed).toEqual({ status: "has_active_entries" });
    expect((await admin.listPriceBook(orgB)).books.some((b) => b.id === bookId)).toBe(false);
    expect(await admin.startImpactPreview({ orgId: orgB, userId: userB, bookId, productId: "P-USERS", action: "deactivate" })).toEqual({ status: "not_found" });
  });
});
