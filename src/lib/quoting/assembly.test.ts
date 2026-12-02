// @vitest-environment node
/**
 * prepareQuoteContent against the seeded content library, with the database reads mocked. Pins
 * what the server builds from a saved quote payload: the sections, the approval trigger reasons
 * and the content hash.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import seedSections from "./defaults/seed-sections.json";
import { DEFAULT_TEMPLATE } from "./seed";
import type { ApprovalConfig } from "./approval-shared";
import type { DealContextReader } from "./context";

vi.mock("./content", () => ({
  listSections: vi.fn(),
  loadAdminVariables: vi.fn(async () => ({})),
  getDefaultTemplate: vi.fn(),
  getTemplate: vi.fn(),
  listTemplates: vi.fn(async () => []),
}));
vi.mock("./approvals", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./approvals")>()),
  loadApprovalConfig: vi.fn(),
}));
vi.mock("./pricing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./pricing")>()),
  pricedDealContext: vi.fn(async (_org: string, _deal: string, ctx: unknown) => ctx),
  loadRuleReferencedProperties: vi.fn(async () => ({ deal: [], company: [] })),
}));

import { getDefaultTemplate, getTemplate, listSections } from "./content";
import { loadApprovalConfig } from "./approvals";
import { draftWarnings, prepareQuoteContent } from "./assembly";
import { pricedDealContext } from "./pricing";
import type { DealContext } from "./context";

const OVERRIDE_REASON = "the quote has edited or custom content";

const SECTION_ROWS = seedSections.sections.map((s) => ({
  sectionKey: s.section_id,
  name: s.name,
  body: s.body,
  ruleJson: s.rule_json ?? null,
  sortOrder: s.sort_order,
  defaultOn: s.default_on,
  active: s.active,
}));

const TEMPLATE = {
  id: "tpl-1",
  name: DEFAULT_TEMPLATE.name,
  version: 1,
  active: true,
  isDefault: true,
  columnConfig: DEFAULT_TEMPLATE.columnConfig,
  headerConfig: DEFAULT_TEMPLATE.headerConfig,
  styleConfig: DEFAULT_TEMPLATE.styleConfig,
  sections: DEFAULT_TEMPLATE.sections.map((s, i) => ({
    sectionId: s.sectionKey,
    sortOrder: i,
    mandatory: s.mandatory ?? false,
    defaultOn: s.defaultOn ?? null,
  })),
};

const CONFIG: ApprovalConfig = {
  configured: true,
  requireApprovalAlways: false,
  requireApprovalOnOverride: true,
  thresholdAmount: null,
  maxDiscountPercent: null,
  chain: [],
  hasApprovers: true,
};

function reader(lineItems: Array<{ sku: string; price: number; quantity: number }> = [{ sku: "SEAT-1", price: 100, quantity: 2 }]): DealContextReader {
  return {
    getDeal: vi.fn(async () => ({
      properties: { dealname: "Acme renewal", hubspot_owner_id: "hs-1", deal_currency_code: "USD" },
      associations: { line_items: { results: lineItems.map((_, i) => ({ id: `li${i + 1}` })) } },
    })),
    getCompany: vi.fn(async () => ({ properties: { name: "Acme Co" } })),
    batchReadLineItems: vi.fn(async () =>
      lineItems.map((li, i) => ({
        id: `li${i + 1}`,
        properties: { hs_sku: li.sku, name: li.sku, quantity: String(li.quantity), price: String(li.price), amount: String(li.price * li.quantity) },
      }))
    ),
  };
}

const ACCESS = { mode: "OPEN" as const, userId: "u1", role: "admin" as const, hubspotOwnerId: null, visibleOwnerIds: null };

async function prepare(payload: unknown, dealReader: DealContextReader = reader()) {
  const result = await prepareQuoteContent({
    orgId: "org-1",
    reader: dealReader,
    quote: { dealId: "d1", payload, ownerName: "Pat Rep" },
    access: ACCESS as never,
    lockStyle: false,
    now: new Date("2026-11-08T12:00:00Z"),
  });
  if (!result.ok) throw new Error(`prepare failed: ${result.error.error}`);
  return result.value;
}

/** The builder's saved payload for a quote the rep opened and left untouched. */
const builderPayload = (extra: Record<string, unknown> = {}) => ({
  templateId: null,
  overrides: {},
  edits: {},
  customSections: {},
  order: TEMPLATE.sections.map((s) => s.sectionId),
  ...extra,
});

beforeEach(() => {
  vi.mocked(listSections).mockResolvedValue(SECTION_ROWS as never);
  vi.mocked(getDefaultTemplate).mockResolvedValue(TEMPLATE as never);
  vi.mocked(loadApprovalConfig).mockResolvedValue(CONFIG);
  vi.mocked(pricedDealContext).mockImplementation(async (_org, _deal, ctx) => ctx);
});

describe("section resolution matches the builder", () => {
  it("an untouched quote created through the API (no order) has no override reason", async () => {
    const prepared = await prepare({});
    expect(prepared.assembled.overrides.toggles).toEqual({});
    expect(prepared.assembled.hasOverride).toBe(false);
    expect(prepared.triggerReasons).not.toContain(OVERRIDE_REASON);
  });

  it("an untouched quote saved by the builder (full template order) has no override reason", async () => {
    const prepared = await prepare(builderPayload());
    expect(prepared.assembled.overrides.toggles).toEqual({});
    expect(prepared.triggerReasons).not.toContain(OVERRIDE_REASON);
  });

  it("both untouched payloads resolve to the sections the builder shows, in template order", async () => {
    const fromEmpty = await prepare({});
    const fromBuilder = await prepare(builderPayload());
    const ids = fromBuilder.assembled.resolved.map((s) => s.sectionId);
    expect(fromEmpty.assembled.resolved.map((s) => s.sectionId)).toEqual(ids);
    expect(ids).toContain("seller-contact");
    expect(ids).not.toContain("termination");
    expect(ids.at(-1)).toBe("seller-contact");
    expect(fromEmpty.content.contentHash).toBe(fromBuilder.content.contentHash);
  });

  it("leaves out a section the rep switched off and records it as a toggle", async () => {
    const prepared = await prepare(builderPayload({ overrides: { taxes: false } }));
    expect(prepared.assembled.resolved.map((s) => s.sectionId)).not.toContain("taxes");
    expect(prepared.assembled.overrides.toggles).toEqual({ taxes: false });
    expect(prepared.triggerReasons).toContain(OVERRIDE_REASON);
  });

  it("includes a section the rep switched on and records it as a toggle", async () => {
    const prepared = await prepare(builderPayload({ overrides: { termination: true } }));
    expect(prepared.assembled.resolved.map((s) => s.sectionId)).toContain("termination");
    expect(prepared.assembled.overrides.toggles).toEqual({ termination: true });
  });

  it("does not count a rule-matched section the template leaves out as an override", async () => {
    const prepared = await prepare(builderPayload(), reader([{ sku: "SRV-ONBOARD", price: 5000, quantity: 1 }]));
    expect(prepared.assembled.sections.find((s) => s.sectionId === "services-delivery")?.matched).toBe(true);
    expect(prepared.assembled.resolved.map((s) => s.sectionId)).not.toContain("services-delivery");
    expect(prepared.assembled.hasOverride).toBe(false);
  });

  it("keeps edits and custom sections as overrides", async () => {
    const prepared = await prepare(
      builderPayload({
        edits: { taxes: "<p>Edited taxes</p>" },
        customSections: { "custom-1": { id: "custom-1", name: "Extra", html: "<p>One-off</p>" } },
        order: [...TEMPLATE.sections.map((s) => s.sectionId), "custom-1"],
      })
    );
    expect(prepared.assembled.overrides.edited).toEqual(["taxes"]);
    expect(prepared.assembled.overrides.custom).toEqual([{ name: "Extra" }]);
    expect(prepared.assembled.resolved.find((s) => s.sectionId === "taxes")?.html).toBe("<p>Edited taxes</p>");
    expect(prepared.assembled.resolved.at(-1)).toMatchObject({ custom: true, name: "Extra" });
  });

  it("skips a template section that is no longer in the active library, as the builder does", async () => {
    vi.mocked(listSections).mockResolvedValue(SECTION_ROWS.filter((s) => s.sectionKey !== "taxes") as never);
    const prepared = await prepare(builderPayload());
    expect(prepared.assembled.resolved.map((s) => s.sectionId)).not.toContain("taxes");
  });
});

describe("priced line items reach the rendered quote", () => {
  const repriceTo = (price: number) =>
    vi.mocked(pricedDealContext).mockImplementation(async (_org, _deal, ctx: DealContext) => ({
      ...ctx,
      lineItems: ctx.lineItems.map((li) => ({ ...li, price, amount: price * li.quantity })),
    }));

  it("renders, totals and hashes the priced line items", async () => {
    const raw = await prepare(builderPayload());
    expect(raw.lineItemTotal).toBe(200);
    repriceTo(30);
    const priced = await prepare(builderPayload());
    expect(pricedDealContext).toHaveBeenCalledWith("org-1", "d1", expect.objectContaining({ lineItems: expect.any(Array) }));
    expect(priced.assembled.dealContext.lineItems[0]).toMatchObject({ price: 30, amount: 60 });
    expect(priced.lineItemTotal).toBe(60);
    expect(priced.content.contentHash).not.toBe(raw.content.contentHash);
  });

  it("evaluates section variables against the priced lines", async () => {
    const totalRow = { sectionKey: "total", name: "Total", body: "<p>{{total_amount_formatted}}</p>", ruleJson: null, sortOrder: 99, defaultOn: true, active: true };
    vi.mocked(listSections).mockResolvedValue([...SECTION_ROWS, totalRow] as never);
    repriceTo(30);
    const priced = await prepare(builderPayload({ order: [...TEMPLATE.sections.map((s) => s.sectionId), "total"] }));
    expect(priced.assembled.resolved.find((s) => s.sectionId === "total")?.html).toBe("<p>$60.00</p>");
  });
});

describe("section trace states the default it applied", () => {
  it("restates the evaluator's no-rule trace with the value applied", async () => {
    const prepared = await prepare(builderPayload());
    const trace = (id: string) => prepared.assembled.sections.find((s) => s.sectionId === id)?.trace;
    expect(trace("termination")).toEqual(["no rule => section default (off)"]);
    expect(trace("budgetary-disclaimer")).toEqual(["no rule => section default (off)"]);
    expect(trace("quote-validity")).toEqual(["no rule => section default (on)"]);
    for (const section of prepared.assembled.sections) expect(section.trace).not.toContain("no rule => default_on");
  });
});

describe("draft warnings on save", () => {
  const NOW = new Date("2026-11-08T12:00:00Z");
  const withoutAcceptance = TEMPLATE.sections.map((s) => s.sectionId).filter((id) => id !== "acceptance-signature");

  it("names a missing mandatory section, as preview would refuse it", async () => {
    const payload = builderPayload({ order: withoutAcceptance });
    const warnings = await draftWarnings("org-1", payload, NOW);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("Acceptance");
    await expect(prepareQuoteContent({ orgId: "org-1", reader: reader(), quote: { dealId: "d1", payload, ownerName: null }, access: ACCESS as never, lockStyle: false, now: NOW })).resolves.toMatchObject({ ok: false, error: { status: 422 } });
  });

  it("reports invalid details and a template that moved to a new version", async () => {
    vi.mocked(getTemplate).mockResolvedValue({ ...TEMPLATE, version: 3 } as never);
    const warnings = await draftWarnings(
      "org-1",
      builderPayload({ templateId: "tpl-1", templateVersion: 1, details: { validUntil: "2020-01-01" }, order: ["gone"], edits: { gone: "<p>x</p>" } }),
      NOW
    );
    expect(warnings.join(" ")).toMatch(/valid-until date must be today or later/);
    expect(warnings.join(" ")).toMatch(/changed since you started this quote/);
  });

  it("reports an edited section that left the library", async () => {
    const warnings = await draftWarnings("org-1", builderPayload({ order: [...TEMPLATE.sections.map((s) => s.sectionId), "gone"], edits: { gone: "<p>x</p>" } }), NOW);
    expect(warnings).toEqual([expect.stringContaining('Section "gone" is not in the section library')]);
  });

  it("warns that an edited section switched off is left out, as the builder leaves it out", async () => {
    const order = [...TEMPLATE.sections.map((s) => s.sectionId), "budgetary-disclaimer"];
    const edits = { "budgetary-disclaimer": "<p>Edited disclaimer</p>" };
    const off = builderPayload({ order, edits });
    expect(await draftWarnings("org-1", off, NOW)).toEqual([expect.stringContaining('"Budgetary quote — not an executable offer" has an edit but is switched off')]);
    expect((await prepare(off)).assembled.resolved.map((s) => s.sectionId)).not.toContain("budgetary-disclaimer");

    const on = builderPayload({ order, edits, overrides: { "budgetary-disclaimer": true } });
    expect(await draftWarnings("org-1", on, NOW)).toEqual([]);
    expect((await prepare(on)).assembled.resolved.find((s) => s.sectionId === "budgetary-disclaimer")?.html).toBe("<p>Edited disclaimer</p>");
  });

  it("has nothing to say about a clean builder payload or an API quote with no order", async () => {
    expect(await draftWarnings("org-1", builderPayload(), NOW)).toEqual([]);
    expect(await draftWarnings("org-1", {}, NOW)).toEqual([]);
  });
});

