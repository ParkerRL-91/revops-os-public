import { describe, expect, it, vi } from "vitest";
import {
  assembleDealContext,
  customLineItemProperties,
  fetchLiveDealContext,
  DEAL_PROPERTIES,
  LINE_ITEM_PROPERTIES,
  ruleReferencedProperties,
  type DealContextReader,
} from "./context";

function reader(overrides: Partial<DealContextReader> = {}): DealContextReader {
  return {
    getDeal: vi.fn(async () => ({
      properties: { dealname: "Acme", hubspot_owner_id: "hs-1", amount: null },
      associations: {
        companies: { results: [{ id: "c1" }, { id: "c2" }] },
        "line items": { results: [{ id: "li1" }, { id: "li1" }] },
        contacts: { results: [{ id: "p1" }] },
      },
    })),
    getCompany: vi.fn(async () => ({ properties: { name: "Acme Inc", country: null } })),
    batchReadLineItems: vi.fn(async () => [
      {
        id: "li1",
        properties: { hs_sku: "SKU", name: "Seat", hs_product_id: "9", amount: "100", quantity: "2", price: "50", recurringbillingfrequency: "annually", custom_x: "x" },
      },
    ]),
    ...overrides,
  };
}

describe("fetchLiveDealContext", () => {
  it("reads the deal, its first company and its line items through the injected reader", async () => {
    const r = reader();
    const ctx = await fetchLiveDealContext(r, "d1", ["custom_x"]);
    expect(r.getDeal).toHaveBeenCalledWith("d1", DEAL_PROPERTIES, ["companies", "line_items", "contacts"]);
    expect(r.getCompany).toHaveBeenCalledWith("c1", ["name", "country"]);
    expect(r.batchReadLineItems).toHaveBeenCalledWith(["li1"], expect.arrayContaining(["hs_sku", "custom_x"]));
    expect(ctx.deal).toEqual({ dealname: "Acme", hubspot_owner_id: "hs-1" });
    expect(ctx.company).toEqual({ name: "Acme Inc" });
    expect(ctx.contactIds).toEqual(["p1"]);
    expect(ctx.lineItems).toEqual([
      { id: "li1", sku: "SKU", name: "Seat", productId: "9", amount: 100, quantity: 2, price: 50, recurringBillingPeriod: "annually", termMonths: 12, startDate: null, termYear: null, props: { custom_x: "x" } },
    ]);
  });

  it("skips the company read when the deal has no company", async () => {
    const r = reader({ getDeal: vi.fn(async () => ({ properties: { dealname: "X" }, associations: {} })) });
    const ctx = await fetchLiveDealContext(r, "d2");
    expect(r.getCompany).not.toHaveBeenCalled();
    expect(ctx.company).toEqual({});
  });

  it("propagates reader errors instead of returning an empty context", async () => {
    const r = reader({ getDeal: vi.fn(async () => { throw new Error("HubSpot 500"); }) });
    await expect(fetchLiveDealContext(r, "d3")).rejects.toThrow("HubSpot 500");
  });
});

describe("assembleDealContext (synced crm_objects rows)", () => {
  it("maps synced rows into the same shape as the live context", () => {
    const ctx = assembleDealContext({
      deal: { dealname: "Acme", amount: null },
      company: null,
      lineItems: [{ id: "li1", properties: { name: "Seat", quantity: "3", amount: "30", price: "10" } }],
      contactIds: ["p1"],
    });
    expect(ctx.deal).toEqual({ dealname: "Acme" });
    expect(ctx.company).toEqual({});
    expect(ctx.lineItems[0]).toMatchObject({ id: "li1", sku: "", name: "Seat", quantity: 3, amount: 30, price: 10, recurringBillingPeriod: null });
  });
});

describe("assembleDealContext line item order", () => {
  const li = (id: string, name: string, start?: string) => ({
    id,
    properties: { name, price: "1", quantity: "1", ...(start ? { hs_recurring_billing_start_date: start } : {}) },
  });

  it("orders line items by billing start date, keeping HubSpot's order within a date", () => {
    const ctx = assembleDealContext({
      deal: {},
      company: null,
      contactIds: [],
      lineItems: [
        li("a", "Platform Fee – Year 2", "2036-01-01"),
        li("b", "Users – Year 3", "2037-01-01"),
        li("c", "Users – Year 1", "2035-01-01"),
        li("d", "Platform Fee – Year 1", "2035-01-01"),
        li("e", "Setup (no start date)"),
      ],
    });
    expect(ctx.lineItems.map((l) => l.id)).toEqual(["c", "d", "a", "b", "e"]);
    expect(ctx.rawLineItems.map((p) => p.name)).toEqual(ctx.lineItems.map((l) => l.name));
  });
});

describe("customLineItemProperties", () => {
  it("collects prop: columns that are not already fetched", () => {
    expect(customLineItemProperties({ columns: [{ key: "prop:custom_x" }, { key: "prop:hs_sku" }, { key: "name" }, { key: 4 }] })).toEqual(["custom_x"]);
    expect(customLineItemProperties(null)).toEqual([]);
  });
});

describe("rule-referenced properties", () => {
  const leaf = (property: string, source?: string) => ({ op: "EQ", ...(source ? { source } : {}), property, value: "x" });

  it("collects deal and company properties from section rules and pricing-rule conditions, beyond the loaded lists", () => {
    const section = { schemaVersion: 1, rule: { op: "ALL", children: [leaf("region_tier"), { op: "NOT", child: leaf("industry", "company") }] } };
    const bare = { op: "ANY", children: [leaf("dealname"), leaf("hs_object_id"), leaf("region_tier", "deal"), leaf("email", "contact")] };
    const pricing = { schemaVersion: 1, when: leaf("billing_zone"), appliesTo: { skuPrefix: "Seat-" }, action: { type: "discount", percent: 10 } };
    expect(ruleReferencedProperties([section, bare, pricing, null, { schemaVersion: 1, when: null }])).toEqual({
      deal: ["billing_zone", "region_tier"],
      company: ["industry"],
    });
  });

  it("never requests a name HubSpot cannot hold, which would corrupt the comma-joined property list", () => {
    expect(ruleReferencedProperties([leaf("a,b"), leaf("ok_name"), leaf("x y"), { op: "EQ", property: 5 }])).toEqual({ deal: ["ok_name"], company: [] });
  });

  it("refuses, naming the properties, when the rules read more than one HubSpot read can carry", () => {
    const many = Array.from({ length: 400 }, (_, i) => leaf(`custom_property_number_${i}`));
    expect(() => ruleReferencedProperties(many)).toThrow(/more deal properties than one HubSpot read can carry/);
  });

  it("requests the extra deal and company properties alongside the loaded ones", async () => {
    const r = reader({
      getDeal: vi.fn(async () => ({ properties: { dealname: "Acme", region_tier: "gold" }, associations: { companies: { results: [{ id: "c1" }] } } })),
      getCompany: vi.fn(async () => ({ properties: { name: "Acme Inc", industry: "Health" } })),
    });
    const ctx = await fetchLiveDealContext(r, "d1", [], { deal: ["region_tier"], company: ["industry"] });
    expect(r.getDeal).toHaveBeenCalledWith("d1", [...DEAL_PROPERTIES, "region_tier"], ["companies", "line_items", "contacts"]);
    expect(r.getCompany).toHaveBeenCalledWith("c1", ["name", "country", "industry"]);
    expect(ctx.deal.region_tier).toBe("gold");
    expect(ctx.company.industry).toBe("Health");
  });
});

describe("assembleDealContext term fields", () => {
  const line = (id: string, props: Record<string, string | null>) => ({ id, properties: { quantity: "1", price: "100", amount: "100", ...props } });

  it("reads the term from hs_recurring_billing_period, then hs_term_in_months; one-time lines have none", () => {
    const ctx = assembleDealContext({
      deal: {},
      company: null,
      contactIds: [],
      lineItems: [
        line("a", { name: "A", recurringbillingfrequency: "annually", hs_recurring_billing_period: "P36M", hs_recurring_billing_start_date: "2027-04-01" }),
        line("b", { name: "B", recurringbillingfrequency: "monthly", hs_term_in_months: "24" }),
        line("c", { name: "C", recurringbillingfrequency: null, hs_recurring_billing_period: "P36M" }),
      ],
    });
    expect(ctx.lineItems.map((li) => [li.id, li.termMonths, li.startDate, li.termYear])).toEqual([
      ["a", 36, "2027-04-01", null],
      ["b", 24, null, null],
      ["c", null, null, null],
    ]);
    expect(LINE_ITEM_PROPERTIES).toEqual(expect.arrayContaining(["hs_recurring_billing_period", "hs_term_in_months", "hs_recurring_billing_start_date"]));
  });

  it("groups year lines into 12-month years even when HubSpot holds the copied P36M on each", () => {
    const year = (id: string, k: number, start: string) =>
      line(id, { name: `Platform – Year ${k}`, hs_product_id: "7", recurringbillingfrequency: "annually", hs_recurring_billing_period: "P36M", hs_recurring_billing_start_date: start });
    const ctx = assembleDealContext({ deal: {}, company: null, contactIds: [], lineItems: [year("y2", 2, "2028-04-01"), year("y1", 1, "2027-04-01")] });
    expect(ctx.lineItems.map((li) => [li.id, li.termMonths, li.termYear])).toEqual([
      ["y1", 12, { index: 0, count: 2 }],
      ["y2", 12, { index: 1, count: 2 }],
    ]);
  });
});
