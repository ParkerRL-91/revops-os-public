/// <reference types="vite/client" />
/**
 * Route-level harness for the deep Postgres suites: a fake HubSpot whose deals and line items
 * a test sets in `world`, and `call()` to invoke an /api/quoting route handler directly. The test
 * file mocks @/lib/auth/with-tenant and @/lib/hubspot/batch-update (vi.mock is hoisted per file)
 * and points getHubSpotClient at `fakeHubspot()`. Writes are recorded in `world.writes`; nothing
 * reaches HubSpot.
 */
import { vi } from "vitest";
import { HubSpotApiError } from "@/lib/hubspot/client";
import { hubspotAmountOf, hubspotTermFiguresOf, type FakeDeal } from "./support";

export { dealRule, lines, type FakeDeal, type FakeLine } from "./support";

type RouteMod = Record<string, (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>>;
const loaders = import.meta.glob<RouteMod>("../../../app/api/quoting/**/route.ts");

export const world: {
  deals: Record<string, FakeDeal>;
  writes: unknown[];
  /** the product library by HubSpot product id, read by the staged pricing and the push. */
  products: Record<string, Record<string, string>>;
  /** Lines the push created, in order; each is also added to its fake deal. */
  creates: Array<{ dealId: string; id: string; properties: Record<string, string> }>;
  /** Archive batches; archived lines leave their fake deal. */
  archives: string[][];
  /** When true, a recorded line update also changes the fake line, as HubSpot would. Off by default. */
  applyWrites: boolean;
  /** HubSpot accepts an update but keeps the old quantity (a push read-back then disagrees). */
  ignoreQuantityUpdates: boolean;
  /** Every create answers with an error, as a HubSpot 500 would. */
  failCreates: boolean;
  nextLineId: number;
} = { deals: {}, writes: [], products: {}, creates: [], archives: [], applyWrites: false, ignoreQuantityUpdates: false, failCreates: false, nextLineId: 90001 };

const lineById = (id: string) =>
  Object.values(world.deals)
    .flatMap((d) => d.lines)
    .find((l) => l.id === id);

export function fakeHubspot() {
  const fake = {
    getObject: vi.fn(async (type: string, id: string) => {
      if (type === "deals") {
        const d = world.deals[id];
        if (!d) throw new HubSpotApiError("not found", 404);
        // A deal that derives its totals answers HubSpot's sums of the line figures.
        const sum = (f: "hs_tcv" | "hs_acv") => String(Math.round(d.lines.reduce((s, l) => s + hubspotTermFiguresOf(l)[f] * 100, 0)) / 100);
        const totals = d.deriveTotals ? { amount: sum("hs_tcv"), hs_tcv: sum("hs_tcv"), hs_acv: sum("hs_acv") } : {};
        return { id, properties: { hs_object_id: id, dealname: d.name, hubspot_owner_id: d.owner, deal_currency_code: d.currency, ...totals, ...(d.props ?? {}) } };
      }
      return { id, properties: { name: "Acme Co", country: "Germany" } };
    }),
    getAssociations: vi.fn(async (_from: string, id: string, to: string) => ({
      results: to === "companies" ? [{ toObjectId: "c1" }] : to === "line_items" ? (world.deals[id]?.lines ?? []).map((l) => ({ toObjectId: l.id })) : [],
    })),
    getObjects: vi.fn(async (_type: string, req: { filterGroups: Array<{ filters: Array<{ values: string[] }> }> }) => ({
      results: req.filterGroups[0].filters[0].values.flatMap((id) => {
        const l = lineById(id);
        if (!l) return [];
        return [
          {
            id,
            properties: {
              name: l.name ?? l.sku,
              hs_sku: l.sku,
              hs_product_id: l.productId ?? `p-${l.sku}`,
              quantity: String(l.quantity),
              price: String(l.price),
              amount: String(hubspotAmountOf(l)),
              ...(l.discountPercent ? { hs_discount_percentage: String(l.discountPercent) } : {}),
              ...(l.discountPerUnit ? { discount: String(l.discountPerUnit) } : {}),
              recurringbillingfrequency: l.period ?? null,
              ...(l.startDate ? { hs_recurring_billing_start_date: l.startDate } : {}),
              ...(l.currency ? { hs_line_item_currency_code: l.currency } : {}),
              ...(l.billingPeriod ? { hs_recurring_billing_period: l.billingPeriod } : {}),
              ...Object.fromEntries(Object.entries(hubspotTermFiguresOf(l)).map(([k, v]) => [k, String(v)])),
            },
          },
        ];
      }),
    })),
    uploadFile: vi.fn(async () => ({ id: "file-1", url: "https://files.example/file-1" })),
    createDealNote: vi.fn(async () => ({ id: "note-1" })),
    batchUpdateLineItems: vi.fn(async (inputs: unknown) => {
      world.writes.push(inputs);
      if (world.applyWrites) {
        for (const { id, properties: p } of inputs as Array<{ id: string; properties: Record<string, string> }>) {
          const l = lineById(id);
          if (!l) continue;
          if (p.price !== undefined) l.price = Number(p.price);
          if (p.quantity !== undefined && !world.ignoreQuantityUpdates) l.quantity = Number(p.quantity);
          if (p.hs_recurring_billing_start_date !== undefined) l.startDate = p.hs_recurring_billing_start_date || null;
          if (p.hs_recurring_billing_period !== undefined) l.billingPeriod = p.hs_recurring_billing_period || null;
          if (p.name !== undefined) l.name = p.name;
          if (p.hs_discount_percentage !== undefined) l.discountPercent = Number(p.hs_discount_percentage) || undefined;
          if (p.discount !== undefined) l.discountPerUnit = Number(p.discount) || undefined;
        }
      }
      return {};
    }),
    // the push's product reads, creates and archives.
    getProperties: vi.fn(async () => ({ results: [{ name: "price" }] })),
    createLineItemOnDeal: vi.fn(async (dealId: string, properties: Record<string, string>) => {
      if (world.failCreates) throw new Error("HubSpot 500");
      const id = String(world.nextLineId++);
      world.creates.push({ dealId, id, properties: { ...properties } });
      world.deals[dealId].lines.push({
        id,
        sku: properties.hs_sku ?? "",
        name: properties.name,
        productId: properties.hs_product_id,
        price: Number(properties.price),
        quantity: Number(properties.quantity),
        period: properties.recurringbillingfrequency ?? null,
        startDate: properties.hs_recurring_billing_start_date ?? null,
        currency: properties.hs_line_item_currency_code,
        billingPeriod: properties.hs_recurring_billing_period ?? null,
        ...(properties.hs_discount_percentage ? { discountPercent: Number(properties.hs_discount_percentage) } : {}),
        ...(properties.discount ? { discountPerUnit: Number(properties.discount) } : {}),
      });
      return { id, properties };
    }),
    batchArchiveLineItems: vi.fn(async (ids: string[]) => {
      world.archives.push([...ids]);
      for (const deal of Object.values(world.deals)) deal.lines = deal.lines.filter((l) => !ids.includes(l.id));
    }),
  };
  // deal line items are read through batch/read; it answers from the same fake data.
  const readLines = fake.getObjects as unknown as (type: string, req: unknown) => Promise<{ results: unknown[] }>;
  return {
    ...fake,
    batchReadObjects: vi.fn(async (type: string, ids: string[]) =>
      type === "products"
        ? ids.filter((id) => world.products[id]).map((id) => ({ id, properties: { ...world.products[id] } }))
        : (await readLines(type, { filterGroups: [{ filters: [{ values: ids }] }] })).results
    ),
  };
}

export async function call(
  rel: string,
  method: string,
  opts: { query?: string; body?: unknown; params?: Record<string, string> } = {}
): Promise<Response> {
  const loader = loaders[`../../../app/api/quoting/${rel}/route.ts`];
  if (!loader) throw new Error(`no route at ${rel}`);
  const mod = await loader();
  return mod[method](
    new Request(`http://localhost/api/quoting/${rel}${opts.query ?? ""}`, {
      method,
      headers: { "content-type": "application/json" },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    }),
    { params: Promise.resolve(opts.params ?? {}) }
  );
}

// Response bodies differ per route; tests read fields loosely.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = Record<string, any>;

export async function body(res: Response, status?: number): Promise<Json> {
  const parsed = (await res.json()) as Json;
  if (status !== undefined && res.status !== status) {
    throw new Error(`expected HTTP ${status}, got ${res.status}: ${JSON.stringify(parsed)}`);
  }
  return parsed;
}
