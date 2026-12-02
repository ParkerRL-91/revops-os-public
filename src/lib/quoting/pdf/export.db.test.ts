// @vitest-environment node
/**
 * PDF export. The gate and live deal context come first, the renderer failing never
 * reports success, attach retries then returns a typed error with the PDF kept, versions
 * supersede each other, and every read and write is scoped to the org.
 *
 * Opt-in:
 *   TEST_DATABASE_URL=... npx vitest run src/lib/quoting/pdf/export.db.test.ts
 */
import { createHash } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";
import { HubSpotApiError } from "@/lib/hubspot/client";
import { defaultColumnConfig, defaultHeaderConfig } from "../templates";

type Exporter = typeof import("./export");
type Renderer = typeof import("./renderer");

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const noSleep = async () => {};

function makeHubspot() {
  return {
    getDeal: vi.fn(async () => ({
      properties: { dealname: "Acme renewal", deal_currency_code: "USD", hubspot_owner_id: "hs1" },
      associations: { companies: { results: [{ id: "c1" }] }, line_items: { results: [{ id: "li1" }] } },
    })),
    getCompany: vi.fn(async () => ({ properties: { name: "Acme Co" } })),
    batchReadLineItems: vi.fn(async () => [
      { id: "li1", properties: { name: "Seat license", quantity: "2", amount: "200", price: "100", recurringbillingfrequency: "annually" } },
    ]),
    uploadFile: vi.fn<(bytes: Buffer, name: string, folder: string) => Promise<{ id: string; url: string }>>(async () => ({ id: "file-1", url: "https://files.example/file-1" })),
    createDealNote: vi.fn<(deal: string, body: string, ids?: string[]) => Promise<{ id: string }>>(async () => ({ id: "note-1" })),
  };
}

const content = (over: Record<string, unknown> = {}) => ({
  title: "Acme renewal quote",
  validUntil: "2026-12-31",
  quoteDate: "2026-11-08",
  contentHash: HASH_A,
  approvalRequired: false,
  columnConfig: defaultColumnConfig(),
  headerConfig: defaultHeaderConfig(),
  sections: [{ name: "Payment terms", html: "<p>Net 30 days</p>" }],
  ...over,
});

describe.skipIf(!hasTestDb)("Quoting PDF export", () => {
  let t: TestDatabase;
  let exporter: Exporter;
  let rendererMod: Renderer;
  let orgA: string;
  let orgB: string;
  let userA: string;
  let userB: string;
  let quoteA: string;
  let quoteB: string;
  let seq = 0;

  async function seedBuild(orgId: string, userId: string, quoteId: string, opts: { approvalState?: string; approvedHash?: string | null } = {}) {
    const [row] = await t.sql<{ id: string }[]>`
      INSERT INTO quoting_quote_builds (org_id, build_key, deal_id, quote_id, status, approval_state, approved_content_hash, created_by_user_id)
      VALUES (${orgId}, ${`bk-${++seq}`}, 'deal-1', ${quoteId}, 'PENDING', ${opts.approvalState ?? "DRAFT"}, ${opts.approvedHash ?? null}, ${userId})
      RETURNING id`;
    return row.id;
  }

  async function seedQuote(orgId: string, userId: string, dealId = "deal-1") {
    const [row] = await t.sql<{ id: string }[]>`
      INSERT INTO quoting_quotes (org_id, deal_id, created_by_user_id, name) VALUES (${orgId}, ${dealId}, ${userId}, 'Quote') RETURNING id`;
    return row.id;
  }

  const run = (over: { orgId?: string; userId?: string; quoteId?: string; buildId: string; content?: ReturnType<typeof content> }, deps: Parameters<Exporter["exportQuote"]>[1]) =>
    exporter.exportQuote(
      { orgId: over.orgId ?? orgA, userId: over.userId ?? userA, quoteId: over.quoteId ?? quoteA, buildId: over.buildId, content: over.content ?? content() },
      deps
    );

  beforeAll(async () => {
    t = await createTestDatabase("revops_quoting_pdf");
    await bindAppDb(t.url);
    exporter = await import("./export");
    rendererMod = await import("./renderer");
    orgA = await seedOrg(t.sql);
    orgB = await seedOrg(t.sql);
    userA = await seedUser(t.sql, orgA);
    userB = await seedUser(t.sql, orgB);
  }, 60_000);

  beforeEach(async () => {
    await t.sql`DELETE FROM quoting_export_versions`;
    await t.sql`DELETE FROM quoting_pdf_documents`;
    await t.sql`DELETE FROM quoting_quote_builds`;
    await t.sql`DELETE FROM quoting_quotes`;
    quoteA = await seedQuote(orgA, userA);
    quoteB = await seedQuote(orgB, userB);
  });

  afterAll(async () => {
    const { client } = await import("@/lib/db");
    await client.end({ timeout: 5 });
    await t?.drop();
  });

  it("re-fetches live deal context, renders the live data, stores the bytes and attaches to the deal", async () => {
    const hubspot = makeHubspot();
    const renderer = new rendererMod.FakePdfRenderer();
    const buildId = await seedBuild(orgA, userA, quoteA);

    const result = await run({ buildId }, { hubspot, renderer, sleep: noSleep });

    expect(result).toMatchObject({ ok: true, pdfReady: true, attached: true, version: 1 });
    expect(hubspot.getDeal).toHaveBeenCalledTimes(1);
    expect(renderer.calls).toHaveLength(1);
    expect(renderer.calls[0].html).toContain("Acme Co");
    expect(renderer.calls[0].html).toContain("Seat license");
    expect(renderer.calls[0].html).toContain("Net 30 days");
    expect(renderer.calls[0].options).toMatchObject({ footerVersion: 1, footerTitle: "Acme renewal quote" });

    const [pdf] = await t.sql`SELECT * FROM quoting_pdf_documents WHERE org_id = ${orgA}`;
    expect(pdf.version).toBe(1);
    expect(pdf.sha256).toBe(createHash("sha256").update(pdf.bytes).digest("hex"));
    expect(pdf.size_bytes).toBe(pdf.bytes.length);
    expect(pdf.retain_until).toBeTruthy();

    expect(hubspot.uploadFile).toHaveBeenCalledTimes(1);
    expect(hubspot.uploadFile.mock.calls[0][1]).toBe("acme-renewal-quote-v1.pdf");
    expect(hubspot.createDealNote).toHaveBeenCalledWith("deal-1", expect.any(String), ["file-1"]);

    const [version] = await t.sql`SELECT * FROM quoting_export_versions WHERE org_id = ${orgA}`;
    expect(version).toMatchObject({ version: 1, hubspot_file_id: "file-1", pdf_id: pdf.id, deal_id: "deal-1" });
    const [build] = await t.sql`SELECT * FROM quoting_quote_builds WHERE id = ${buildId}`;
    expect(build).toMatchObject({ status: "CREATED", approval_state: "EXPORTED", exported_content_hash: HASH_A, hubspot_file_id: "file-1", attach_error: null });
  });

  it("a renderer failure never reports success and leaves no PDF, no version and no HubSpot write", async () => {
    const hubspot = makeHubspot();
    const renderer = new rendererMod.FakePdfRenderer({ fail: new rendererMod.PdfRenderError("render_failed", "Target closed") });
    const buildId = await seedBuild(orgA, userA, quoteA);

    const result = await run({ buildId }, { hubspot, renderer, sleep: noSleep });

    expect(result).toMatchObject({ ok: false, reason: "render_failed" });
    expect(hubspot.uploadFile).not.toHaveBeenCalled();
    expect(hubspot.createDealNote).not.toHaveBeenCalled();
    expect(await t.sql`SELECT 1 FROM quoting_pdf_documents`).toHaveLength(0);
    expect(await t.sql`SELECT 1 FROM quoting_export_versions`).toHaveLength(0);
    const [build] = await t.sql`SELECT status, approval_state FROM quoting_quote_builds WHERE id = ${buildId}`;
    expect(build.status).toBe("FAILED");
    expect(build.approval_state).not.toBe("EXPORTED");
  });

  it("a renderer that returns non-PDF bytes is a failure, not a success", async () => {
    const renderer = new rendererMod.FakePdfRenderer({ output: Buffer.from("<html>error page</html>") });
    const buildId = await seedBuild(orgA, userA, quoteA);
    const result = await run({ buildId }, { hubspot: makeHubspot(), renderer, sleep: noSleep });
    expect(result).toMatchObject({ ok: false, reason: "render_failed" });
    expect(await t.sql`SELECT 1 FROM quoting_pdf_documents`).toHaveLength(0);
  });

  it("blocks export until approved (assertExportAllowed) before any context fetch or render", async () => {
    const hubspot = makeHubspot();
    const renderer = new rendererMod.FakePdfRenderer();
    const buildId = await seedBuild(orgA, userA, quoteA);
    const result = await run({ buildId, content: content({ approvalRequired: true }) }, { hubspot, renderer, sleep: noSleep });
    expect(result).toMatchObject({ ok: false, reason: "approval_required" });
    expect(hubspot.getDeal).not.toHaveBeenCalled();
    expect(renderer.calls).toHaveLength(0);
  });

  it("blocks export when the content changed after approval", async () => {
    const buildId = await seedBuild(orgA, userA, quoteA, { approvalState: "APPROVED", approvedHash: HASH_B });
    const result = await run({ buildId, content: content({ approvalRequired: true }) }, { hubspot: makeHubspot(), renderer: new rendererMod.FakePdfRenderer(), sleep: noSleep });
    expect(result).toMatchObject({ ok: false, reason: "content_changed_after_approval" });
  });

  describe("a gate rejection leaves the build untouched", () => {
    const snapshot = async (buildId: string) =>
      (await t.sql`SELECT status, approval_state, attach_error, updated_at FROM quoting_quote_builds WHERE id = ${buildId}`)[0];

    const cases: Array<[string, { approvalState?: string; approvedHash?: string | null }, string]> = [
      ["approval_pending", { approvalState: "PENDING_APPROVAL" }, "approval_pending"],
      ["approval_required", { approvalState: "DRAFT" }, "approval_required"],
      ["approval_rejected", { approvalState: "REJECTED" }, "approval_rejected"],
      ["content_changed_after_approval", { approvalState: "APPROVED", approvedHash: HASH_B }, "content_changed_after_approval"],
    ];

    for (const [name, seed, reason] of cases) {
      it(`${name}: no status change, no attach error, no version row`, async () => {
        const buildId = await seedBuild(orgA, userA, quoteA, seed);
        const before = await snapshot(buildId);
        const result = await run({ buildId, content: content({ approvalRequired: true }) }, { hubspot: makeHubspot(), renderer: new rendererMod.FakePdfRenderer(), sleep: noSleep });
        expect(result).toMatchObject({ ok: false, reason });
        expect(await snapshot(buildId)).toEqual(before);
        expect(await t.sql`SELECT 1 FROM quoting_export_versions`).toHaveLength(0);
      });
    }
  });

  it("exports an approved quote whose content hash matches", async () => {
    const buildId = await seedBuild(orgA, userA, quoteA, { approvalState: "APPROVED", approvedHash: HASH_A });
    const result = await run({ buildId, content: content({ approvalRequired: true }) }, { hubspot: makeHubspot(), renderer: new rendererMod.FakePdfRenderer(), sleep: noSleep });
    expect(result).toMatchObject({ ok: true, attached: true });
  });

  it("never renders from stale data when the live deal read fails", async () => {
    const hubspot = makeHubspot();
    hubspot.getDeal.mockRejectedValue(new HubSpotApiError("HubSpot API error 500", 500));
    const renderer = new rendererMod.FakePdfRenderer();
    const buildId = await seedBuild(orgA, userA, quoteA);
    const result = await run({ buildId }, { hubspot, renderer, sleep: noSleep });
    expect(result).toMatchObject({ ok: false, reason: "deal_context_unavailable" });
    expect(renderer.calls).toHaveLength(0);
    const [build] = await t.sql`SELECT status FROM quoting_quote_builds WHERE id = ${buildId}`;
    expect(build.status).toBe("FAILED");
  });

  it("retries the attach, then reports a typed error while keeping the PDF; retryAttach finishes it without re-rendering", async () => {
    const hubspot = makeHubspot();
    hubspot.uploadFile.mockRejectedValue(new HubSpotApiError("HubSpot API error 503", 503));
    const renderer = new rendererMod.FakePdfRenderer();
    const buildId = await seedBuild(orgA, userA, quoteA);

    const result = await run({ buildId }, { hubspot, renderer, sleep: noSleep });

    expect(result).toMatchObject({ ok: true, pdfReady: true, attached: false, attachError: { code: "attach_failed", attempts: 3 } });
    expect(hubspot.uploadFile).toHaveBeenCalledTimes(3);
    expect(await t.sql`SELECT 1 FROM quoting_pdf_documents WHERE bytes IS NOT NULL`).toHaveLength(1);
    const [failed] = await t.sql`SELECT attach_error, hubspot_file_id FROM quoting_quote_builds WHERE id = ${buildId}`;
    expect(failed.attach_error).toContain("HubSpot could not attach the PDF");
    expect(failed.hubspot_file_id).toBeNull();

    const healthy = makeHubspot();
    const retried = await exporter.retryAttach({ orgId: orgA, buildId }, { hubspot: healthy, sleep: noSleep });
    expect(retried).toMatchObject({ ok: true, attached: true });
    expect(renderer.calls).toHaveLength(1);
    expect(healthy.uploadFile).toHaveBeenCalledTimes(1);
    expect(healthy.getDeal).not.toHaveBeenCalled();
    const [done] = await t.sql`SELECT attach_error, hubspot_file_id FROM quoting_quote_builds WHERE id = ${buildId}`;
    expect(done).toMatchObject({ attach_error: null, hubspot_file_id: "file-1" });
    expect(await t.sql`SELECT 1 FROM quoting_export_versions WHERE org_id = ${orgA}`).toHaveLength(1);
  });

  it("keeps the uploaded file when only the note step fails, so retry does not upload a second copy", async () => {
    const hubspot = makeHubspot();
    hubspot.createDealNote.mockRejectedValue(new HubSpotApiError("HubSpot API error 500", 500));
    const buildId = await seedBuild(orgA, userA, quoteA);
    const result = await run({ buildId }, { hubspot, renderer: new rendererMod.FakePdfRenderer(), sleep: noSleep });
    expect(result).toMatchObject({ ok: true, attached: false });
    expect(hubspot.uploadFile).toHaveBeenCalledTimes(1);
    const [row] = await t.sql`SELECT hubspot_file_id FROM quoting_quote_builds WHERE id = ${buildId}`;
    expect(row.hubspot_file_id).toBe("file-1");

    const healthy = makeHubspot();
    const retried = await exporter.retryAttach({ orgId: orgA, buildId }, { hubspot: healthy, sleep: noSleep });
    expect(retried).toMatchObject({ ok: true, attached: true });
    expect(healthy.uploadFile).not.toHaveBeenCalled();
    expect(healthy.createDealNote).toHaveBeenCalledWith("deal-1", expect.any(String), ["file-1"]);
  });

  it("exporting the same build and content twice renders once", async () => {
    const hubspot = makeHubspot();
    const renderer = new rendererMod.FakePdfRenderer();
    const buildId = await seedBuild(orgA, userA, quoteA);
    const first = await run({ buildId }, { hubspot, renderer, sleep: noSleep });
    const second = await run({ buildId }, { hubspot, renderer, sleep: noSleep });
    expect(second).toMatchObject({ ok: true, attached: true, version: first.ok ? first.version : -1 });
    expect(renderer.calls).toHaveLength(1);
    expect(await t.sql`SELECT 1 FROM quoting_export_versions`).toHaveLength(1);
  });

  it("prices the PDF with a rule on a deal property outside the loaded list", async () => {
    const orgC = await seedOrg(t.sql);
    const userC = await seedUser(t.sql, orgC);
    const { writeValidatedConfigSection } = await import("@/lib/config/write-section");
    const modules = { enabled: { revops: true, gtm: false, quoting: true }, quotingPricing: true };
    const ctx = { orgId: orgC, userId: userC, hubId: "hub", role: "admin" as const, ownerHubspotId: null };
    expect((await writeValidatedConfigSection({ ctx, key: "modules", partial: modules })).ok).toBe(true);
    const pricing = await import("../pricing");
    await pricing.createPricingRule({
      orgId: orgC,
      userId: userC,
      input: {
        name: "Gold 10% off",
        description: null,
        active: true,
        priority: 10,
        ruleJson: { schemaVersion: 1, when: { op: "EQ", source: "deal", property: "region_tier", value: "gold" }, appliesTo: { skuPrefix: "Seat-" }, action: { type: "discount", percent: 10 } },
      },
    });
    const live: Record<string, string> = { dealname: "Acme renewal", deal_currency_code: "USD", hubspot_owner_id: "hs1", region_tier: "gold" };
    const hubspot = {
      ...makeHubspot(),
      getDeal: vi.fn(async (_id: string, properties: string[]) => ({
        properties: Object.fromEntries(properties.filter((name) => name in live).map((name) => [name, live[name]])),
        associations: { companies: { results: [{ id: "c1" }] }, line_items: { results: [{ id: "li1" }] } },
      })),
      batchReadLineItems: vi.fn(async () => [
        { id: "li1", properties: { hs_sku: "Seat-Std-50", name: "Seat license", quantity: "1", amount: "1000", price: "1000" } },
      ]),
    };
    const renderer = new rendererMod.FakePdfRenderer();
    const quoteC = await seedQuote(orgC, userC);
    const buildId = await seedBuild(orgC, userC, quoteC);

    const result = await run({ orgId: orgC, userId: userC, quoteId: quoteC, buildId }, { hubspot, renderer, sleep: noSleep });

    expect(result).toMatchObject({ ok: true, pdfReady: true });
    expect(hubspot.getDeal.mock.calls[0][1]).toContain("region_tier");
    expect(renderer.calls[0].html).toContain("900.00");
    expect(renderer.calls[0].html).not.toContain("1,000.00");
  });

  describe("keeps HubSpot error text out of results and persisted rows", () => {
    const SENTINEL = "SENTINEL_BODY_xyz";
    const raw = (status: number) => new HubSpotApiError(`HubSpot API error ${status}: {"message":"${SENTINEL}"}`, status, `{"message":"${SENTINEL}"}`);
    const quiet = () => vi.spyOn(console, "error").mockImplementation(() => {});

    async function buildRow(buildId: string) {
      const [row] = await t.sql`SELECT status, attach_error FROM quoting_quote_builds WHERE id = ${buildId}`;
      return row;
    }

    it("a failed deal read answers and persists fixed text", async () => {
      quiet();
      const hubspot = makeHubspot();
      hubspot.getDeal.mockRejectedValue(raw(400));
      const buildId = await seedBuild(orgA, userA, quoteA);
      const result = await run({ buildId }, { hubspot, renderer: new rendererMod.FakePdfRenderer(), sleep: noSleep });
      expect(result).toMatchObject({ ok: false, reason: "deal_context_unavailable" });
      expect(JSON.stringify(result)).not.toContain(SENTINEL);
      expect(result.ok ? "" : result.message).toContain("The deal could not be read from HubSpot");
      const row = await buildRow(buildId);
      expect(row.status).toBe("FAILED");
      expect(row.attach_error ?? "").not.toContain(SENTINEL);
    });

    it("a failed deal read on missing scopes answers the reconnect message", async () => {
      quiet();
      const body = JSON.stringify({ category: "MISSING_SCOPES", message: SENTINEL, errors: [{ context: { requiredGranularScopes: ["crm.objects.deals.read"] } }] });
      const hubspot = makeHubspot();
      hubspot.getDeal.mockRejectedValue(new HubSpotApiError(`HubSpot API error 403: ${body}`, 403, body));
      const buildId = await seedBuild(orgA, userA, quoteA);
      const result = await run({ buildId }, { hubspot, renderer: new rendererMod.FakePdfRenderer(), sleep: noSleep });
      expect(JSON.stringify(result)).not.toContain(SENTINEL);
      expect(result.ok ? "" : result.message).toContain("HubSpot needs to be reconnected to grant: crm.objects.deals.read");
    });

    it("a failed render answers and persists fixed text", async () => {
      quiet();
      const buildId = await seedBuild(orgA, userA, quoteA);
      const renderer = new rendererMod.FakePdfRenderer({ fail: new Error(SENTINEL) });
      const result = await run({ buildId }, { hubspot: makeHubspot(), renderer, sleep: noSleep });
      expect(result).toMatchObject({ ok: false, reason: "render_failed" });
      expect(JSON.stringify(result)).not.toContain(SENTINEL);
      expect((await buildRow(buildId)).attach_error ?? "").not.toContain(SENTINEL);
    });

    it("a failed attach answers and persists fixed text, and so does retryAttach", async () => {
      quiet();
      const hubspot = makeHubspot();
      hubspot.uploadFile.mockRejectedValue(raw(400));
      const buildId = await seedBuild(orgA, userA, quoteA);
      const result = await run({ buildId }, { hubspot, renderer: new rendererMod.FakePdfRenderer(), sleep: noSleep });
      expect(result).toMatchObject({ ok: true, attached: false, attachError: { code: "attach_failed" } });
      expect(JSON.stringify(result)).not.toContain(SENTINEL);
      expect(result.ok && result.attachError?.message).toContain("HubSpot could not attach the PDF");
      expect((await buildRow(buildId)).attach_error).toContain("HubSpot could not attach the PDF");

      const again = makeHubspot();
      again.uploadFile.mockRejectedValue(raw(404));
      const retried = await exporter.retryAttach({ orgId: orgA, buildId }, { hubspot: again, sleep: noSleep });
      expect(retried).toMatchObject({ ok: true, attached: false });
      expect(JSON.stringify(retried)).not.toContain(SENTINEL);
      const row = await buildRow(buildId);
      expect(row.attach_error).toContain("was not found in HubSpot");
      expect(row.attach_error).not.toContain(SENTINEL);
    });
  });

  describe("concurrent exports of one build", () => {
    function holdUntil(n: number) {
      let arrived = 0;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      return async () => {
        if (++arrived >= n) release();
        await gate;
      };
    }

    it("two simultaneous exports past the idempotency check yield one version row and one HubSpot note", async () => {
      const hubspot = makeHubspot();
      const liveDeal = hubspot.getDeal.getMockImplementation()!;
      const bothInFlight = holdUntil(2);
      hubspot.getDeal.mockImplementation(async () => {
        await bothInFlight();
        return liveDeal();
      });
      const renderer = new rendererMod.FakePdfRenderer();
      const buildId = await seedBuild(orgA, userA, quoteA);

      const results = await Promise.all([
        run({ buildId }, { hubspot, renderer, sleep: noSleep }),
        run({ buildId }, { hubspot, renderer, sleep: noSleep }),
      ]);

      expect(await t.sql`SELECT 1 FROM quoting_export_versions`).toHaveLength(1);
      expect(hubspot.createDealNote).toHaveBeenCalledTimes(1);
      expect(hubspot.uploadFile).toHaveBeenCalledTimes(1);
      expect(renderer.calls).toHaveLength(1);
      const [version] = await t.sql<{ id: string }[]>`SELECT id FROM quoting_export_versions`;
      const winners = results.filter((r) => r.ok);
      const losers = results.filter((r) => !r.ok);
      expect(winners.every((r) => r.ok && r.versionId === version.id)).toBe(true);
      for (const r of losers) expect(r).toMatchObject({ ok: false, reason: "export_in_progress" });
      expect(winners.length).toBeGreaterThanOrEqual(1);
    });

    it("an export waits for the deal lock before it claims a version", async () => {
      const buildId = await seedBuild(orgA, userA, quoteA);
      let settled = false;
      let pending: Promise<unknown> | undefined;
      await t.sql.begin(async (txn) => {
        const tx = txn as unknown as typeof t.sql;
        await tx`SELECT pg_advisory_xact_lock(hashtext(${`quoting:${orgA}:deal-1`}))`;
        pending = run({ buildId }, { hubspot: makeHubspot(), renderer: new rendererMod.FakePdfRenderer(), sleep: noSleep }).finally(() => {
          settled = true;
        });
        await new Promise((r) => setTimeout(r, 400));
        expect(settled).toBe(false);
        expect(await tx`SELECT 1 FROM quoting_export_versions`).toHaveLength(0);
      });
      expect(await pending).toMatchObject({ ok: true });
    });

    it("an export already in flight for the build is a conflict: no render, no new version, build left untouched", async () => {
      const buildId = await seedBuild(orgA, userA, quoteA);
      await t.sql`
        INSERT INTO quoting_export_versions (org_id, deal_id, quote_id, lineage_key, version, build_id, exported_by_user_id)
        VALUES (${orgA}, 'deal-1', ${quoteA}, ${quoteA}, 1, ${buildId}, ${userA})`;
      const [before] = await t.sql`SELECT status, attach_error FROM quoting_quote_builds WHERE id = ${buildId}`;
      const hubspot = makeHubspot();
      const renderer = new rendererMod.FakePdfRenderer();

      const result = await run({ buildId }, { hubspot, renderer, sleep: noSleep });

      expect(result).toMatchObject({ ok: false, reason: "export_in_progress" });
      expect(renderer.calls).toHaveLength(0);
      expect(hubspot.createDealNote).not.toHaveBeenCalled();
      expect(await t.sql`SELECT 1 FROM quoting_export_versions`).toHaveLength(1);
      const [after] = await t.sql`SELECT status, attach_error FROM quoting_quote_builds WHERE id = ${buildId}`;
      expect(after).toEqual(before);
    });

    it("a version abandoned by a crashed export longer ago than the stuck threshold does not block a new export", async () => {
      const buildId = await seedBuild(orgA, userA, quoteA);
      await t.sql`
        INSERT INTO quoting_export_versions (org_id, deal_id, quote_id, lineage_key, version, build_id, exported_by_user_id, created_at)
        VALUES (${orgA}, 'deal-1', ${quoteA}, ${quoteA}, 1, ${buildId}, ${userA}, now() - interval '20 minutes')`;

      const result = await run({ buildId }, { hubspot: makeHubspot(), renderer: new rendererMod.FakePdfRenderer(), sleep: noSleep });

      expect(result).toMatchObject({ ok: true, attached: true, version: 2 });
    });

    it("the in-flight check is org-scoped: another org's version rows never block this org", async () => {
      const buildA = await seedBuild(orgA, userA, quoteA);
      await t.sql`
        INSERT INTO quoting_export_versions (org_id, deal_id, quote_id, lineage_key, version, build_id, exported_by_user_id)
        VALUES (${orgB}, 'deal-1', ${quoteB}, ${quoteB}, 1, ${buildA}, ${userB})`;
      const result = await run({ buildId: buildA }, { hubspot: makeHubspot(), renderer: new rendererMod.FakePdfRenderer(), sleep: noSleep });
      expect(result).toMatchObject({ ok: true, version: 1 });
    });
  });

  it("refuses to re-export an exported build whose content has changed", async () => {
    const buildId = await seedBuild(orgA, userA, quoteA);
    const deps = { hubspot: makeHubspot(), renderer: new rendererMod.FakePdfRenderer(), sleep: noSleep };
    await run({ buildId }, deps);
    const result = await run({ buildId, content: content({ contentHash: HASH_B }) }, deps);
    expect(result).toMatchObject({ ok: false, reason: "export_superseded" });
  });

  it("numbers versions per quote and marks the earlier one superseded", async () => {
    const deps = { hubspot: makeHubspot(), renderer: new rendererMod.FakePdfRenderer(), sleep: noSleep };
    const b1 = await seedBuild(orgA, userA, quoteA);
    const b2 = await seedBuild(orgA, userA, quoteA);
    await run({ buildId: b1 }, deps);
    const second = await run({ buildId: b2, content: content({ contentHash: HASH_B }) }, deps);
    expect(second).toMatchObject({ ok: true, version: 2 });

    const versions = await exporter.listExportVersions(orgA, { quoteId: quoteA });
    expect(versions.map((v) => [v.version, v.current, v.superseded, v.pdfAvailable])).toEqual([
      [2, true, false, true],
      [1, false, true, true],
    ]);
    expect(versions[0].exportedByUserId).toBe(userA);
    expect(versions[0].hubspotFileUrl).toBe("https://files.example/file-1");
  });

  it("keeps the previous attached version current when the new version's attach fails, and retryAttach finishes the supersede", async () => {
    const b1 = await seedBuild(orgA, userA, quoteA);
    const b2 = await seedBuild(orgA, userA, quoteA);
    await run({ buildId: b1 }, { hubspot: makeHubspot(), renderer: new rendererMod.FakePdfRenderer(), sleep: noSleep });

    const failing = makeHubspot();
    failing.uploadFile.mockRejectedValue(new HubSpotApiError("HubSpot API error 503", 503));
    const second = await run({ buildId: b2, content: content({ contentHash: HASH_B }) }, { hubspot: failing, renderer: new rendererMod.FakePdfRenderer(), sleep: noSleep });
    expect(second).toMatchObject({ ok: true, version: 2, attached: false });

    const [v1] = await t.sql`SELECT superseded_by_id FROM quoting_export_versions WHERE org_id = ${orgA} AND version = 1`;
    expect(v1.superseded_by_id).toBeNull();

    const healthy = makeHubspot();
    expect(await exporter.retryAttach({ orgId: orgA, buildId: b2 }, { hubspot: healthy, sleep: noSleep })).toMatchObject({ ok: true, attached: true });
    expect(await exporter.retryAttach({ orgId: orgA, buildId: b2 }, { hubspot: healthy, sleep: noSleep })).toMatchObject({ ok: true, attached: true });
    const rows = await t.sql`SELECT version, superseded_by_id, id FROM quoting_export_versions WHERE org_id = ${orgA} ORDER BY version`;
    expect(rows[0].superseded_by_id).toBe(rows[1].id);
    expect(rows[1].superseded_by_id).toBeNull();
  });

  it("is org-scoped: another org cannot export, retry, list or download this org's documents", async () => {
    const deps = { hubspot: makeHubspot(), renderer: new rendererMod.FakePdfRenderer(), sleep: noSleep };
    const buildId = await seedBuild(orgA, userA, quoteA);
    const exported = await run({ buildId }, deps);
    expect(exported.ok).toBe(true);
    const [version] = await t.sql<{ id: string }[]>`SELECT id FROM quoting_export_versions WHERE org_id = ${orgA}`;

    expect(await run({ orgId: orgB, userId: userB, quoteId: quoteB, buildId }, deps)).toMatchObject({ ok: false, reason: "not_found" });
    expect(await run({ orgId: orgB, userId: userB, quoteId: quoteA, buildId }, deps)).toMatchObject({ ok: false, reason: "not_found" });
    expect(await exporter.retryAttach({ orgId: orgB, buildId }, deps)).toMatchObject({ ok: false, reason: "not_found" });
    expect(await exporter.listExportVersions(orgB, { quoteId: quoteA })).toEqual([]);
    expect(await exporter.getExportPdf(orgB, version.id)).toBeNull();

    const own = await exporter.getExportPdf(orgA, version.id);
    expect(own && "bytes" in own ? own.bytes.subarray(0, 5).toString() : null).toBe("%PDF-");
    expect(own && "fileName" in own ? own.fileName : null).toBe("acme-renewal-quote-v1.pdf");
  });

  it("reports a purged PDF as unavailable instead of empty bytes", async () => {
    const deps = { hubspot: makeHubspot(), renderer: new rendererMod.FakePdfRenderer(), sleep: noSleep };
    await run({ buildId: await seedBuild(orgA, userA, quoteA) }, deps);
    await t.sql`UPDATE quoting_pdf_documents SET bytes = NULL, purged_at = now()`;
    const [version] = await t.sql<{ id: string }[]>`SELECT id FROM quoting_export_versions`;
    expect(await exporter.getExportPdf(orgA, version.id)).toEqual({ purged: true });
    expect((await exporter.listExportVersions(orgA, { quoteId: quoteA }))[0].pdfAvailable).toBe(false);
  });
});
