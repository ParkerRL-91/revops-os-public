import { describe, expect, it, vi } from "vitest";
import { CatalogTooLargeError, listCatalog, priceProperty, readCatalog, toCatalogProduct, type ProductReader } from "./products";

const product = (id: string, props: Record<string, string | null>) => ({ id, properties: props });

function reader(overrides: Partial<ProductReader> = {}, definedProps = ["name", "price", "hs_price_aud", "hs_price_usd"]): ProductReader {
  return {
    getProperties: vi.fn(async () => ({ results: definedProps.map((name) => ({ name })) })),
    getObjects: vi.fn(async () => ({
      results: [
        product("2", { name: "Users", hs_sku: "USR", price: "90", hs_price_aud: "120", recurringbillingfrequency: "annually", hs_recurring_billing_period: "P12M" }),
        product("1", { name: "Platform Fee", hs_sku: "PLT", price: "40000", hs_price_aud: null }),
      ],
    })),
    batchReadObjects: vi.fn(async (_type: string, ids: string[]) =>
      ids.filter((id) => id !== "404").map((id) => product(id, { name: `P${id}`, price: "10", hs_price_aud: "13.456" }))
    ),
    ...overrides,
  };
}

describe("priceProperty", () => {
  it("uses hs_price_<currency> where the portal defines it", async () => {
    expect(await priceProperty(reader(), "AUD")).toBe("hs_price_aud");
  });

  it("falls back to price where the portal has no per-currency property", async () => {
    expect(await priceProperty(reader({}, ["name", "price"]), "AUD")).toBe("price");
  });

  it("refuses a malformed currency code before calling HubSpot", async () => {
    const r = reader();
    await expect(priceProperty(r, "aud;drop")).rejects.toThrow(/Invalid currency/);
    expect(r.getProperties).not.toHaveBeenCalled();
  });
});

describe("toCatalogProduct", () => {
  it("prices from the chosen property and never borrows another currency's price", () => {
    const p = toCatalogProduct(product("1", { name: "Platform Fee", price: "40000", hs_price_aud: "" }), "AUD", "hs_price_aud");
    expect(p.listPrice).toBeNull();
    expect(p.unavailableReason).toBe("This product has no price in AUD in HubSpot.");
  });

  it("rounds to cents and keeps the recurring billing facts", () => {
    const p = toCatalogProduct(
      product("2", { name: "Users", hs_sku: "USR", hs_price_aud: "120.005", recurringbillingfrequency: "annually", hs_recurring_billing_period: "P12M" }),
      "AUD",
      "hs_price_aud"
    );
    expect(p).toMatchObject({ listPrice: 120.01, sku: "USR", recurringBillingFrequency: "annually", billingPeriod: "P12M", unavailableReason: null });
  });
});

describe("listCatalog", () => {
  it("lists every product sorted by name with the deal-currency price", async () => {
    const r = reader();
    const list = await listCatalog(r, "AUD");
    expect(list.map((p) => [p.name, p.listPrice])).toEqual([
      ["Platform Fee", null],
      ["Users", 120],
    ]);
    expect(r.getObjects).toHaveBeenCalledWith("products", expect.objectContaining({ properties: expect.arrayContaining(["hs_price_aud", "price"]) }));
  });

  it("follows paging and refuses past 2,000 products instead of truncating", async () => {
    let page = 0;
    const r = reader({
      getObjects: vi.fn(async () => ({ results: [product(String(++page), { name: `P${page}`, price: "1" })], paging: { next: { after: String(page) } } })),
    });
    await expect(listCatalog(r, "USD")).rejects.toBeInstanceOf(CatalogTooLargeError);
    expect(r.getObjects).toHaveBeenCalledTimes(20);
  });

  it("propagates a HubSpot failure rather than returning an empty library", async () => {
    const r = reader({ getObjects: vi.fn(async () => { throw new Error("HubSpot 500"); }) });
    await expect(listCatalog(r, "AUD")).rejects.toThrow("HubSpot 500");
  });
});

describe("readCatalog", () => {
  it("reads the named products by id and leaves out the ones HubSpot no longer has", async () => {
    const r = reader();
    const map = await readCatalog(r, "AUD", ["7", "404", "7", ""]);
    expect(r.batchReadObjects).toHaveBeenCalledWith("products", ["7", "404"], expect.arrayContaining(["hs_price_aud"]));
    expect([...map.keys()]).toEqual(["7"]);
    expect(map.get("7")?.listPrice).toBe(13.46);
  });

  it("makes no HubSpot call when there is nothing to read", async () => {
    const r = reader();
    expect((await readCatalog(r, "AUD", [])).size).toBe(0);
    expect(r.getProperties).not.toHaveBeenCalled();
  });
});
