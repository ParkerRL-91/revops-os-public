/**
 * Creates a product in the HubSpot product library from Quoting settings. The product is
 * HubSpot's: there is no local product table. After the write the product is upserted into
 * `crm_objects` the way the sync engine stores it, so reports that read synced products see it
 * before the next sync; the quoting catalog itself is read live (`listCatalog`) and lists it at once.
 */
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { HubSpotObject } from "@/lib/hubspot/client";
import { HubSpotReconnectRequiredError, mapHubSpotError, missingProductWriteScopes } from "@/lib/hubspot/quoting-scopes";
import { findSkuConflict, productCreateProperties, validateNewProduct, type NewProduct, type NewProductResult } from "./product-form";
import { CatalogTooLargeError, listCatalog, priceProperty, toCatalogProduct, type CatalogProduct, type ProductReader } from "./products";

export interface ProductWriter extends ProductReader {
  createObject(objectType: string, properties: Record<string, string>): Promise<HubSpotObject>;
}

export type CreateProductOutcome =
  | { status: "invalid"; fieldErrors: Extract<NewProductResult, { ok: false }>["fieldErrors"] }
  | { status: "sku_taken"; existing: { id: string; name: string; sku: string } }
  | {
      status: "created";
      product: CatalogProduct;
      input: NewProduct;
      priceProperty: string;
      /** False when the library was too large to list, so the SKU was not checked for duplicates. */
      skuChecked: boolean;
      /** False when the crm_objects upsert failed; the product exists in HubSpot either way. */
      synced: boolean;
    };

/** HubSpot errors become the reconnect error where HubSpot names a missing scope. */
async function mapped<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw mapHubSpotError(err);
  }
}

/** Upserts the created product into crm_objects (object type `products`), as the sync engine stores it. */
export async function recordSyncedProduct(orgId: string, product: HubSpotObject): Promise<void> {
  const lastModifiedAt = product.updatedAt ? new Date(product.updatedAt) : new Date();
  await db
    .insert(schema.crmObjects)
    .values({ orgId, objectType: "products", hubspotId: product.id, properties: product.properties, lastModifiedAt })
    .onConflictDoUpdate({
      target: [schema.crmObjects.orgId, schema.crmObjects.objectType, schema.crmObjects.hubspotId],
      set: { properties: product.properties, lastModifiedAt },
    });
}

async function grantedScopes(orgId: string): Promise<string[] | null> {
  const [org] = await db
    .select({ granted: schema.organizations.hubspotGrantedScopes })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, orgId))
    .limit(1);
  return org?.granted ?? null;
}

/**
 * Validates `body`, checks the product write scope and the SKU, then creates the product. Throws
 * HubSpotReconnectRequiredError when the scope is missing (recorded, or as HubSpot's 403), and
 * other HubSpot errors as they are.
 */
export async function createCatalogProduct(args: { orgId: string; client: ProductWriter; body: unknown }): Promise<CreateProductOutcome> {
  const checked = validateNewProduct(args.body);
  if (!checked.ok) return { status: "invalid", fieldErrors: checked.fieldErrors };
  const input = checked.product;

  const missing = missingProductWriteScopes(await grantedScopes(args.orgId));
  if (missing.length > 0) throw new HubSpotReconnectRequiredError(missing);

  const priceProp = input.currency ? await mapped(() => priceProperty(args.client, input.currency as string)) : "price";

  let skuChecked = true;
  if (input.sku) {
    try {
      // The list endpoint, not search, so a product created moments ago is already listed.
      const catalog = await mapped(() => listCatalog(args.client, input.currency ?? "USD"));
      const clash = findSkuConflict(input.sku, catalog);
      if (clash) return { status: "sku_taken", existing: { id: clash.id, name: clash.name, sku: clash.sku } };
    } catch (err) {
      if (!(err instanceof CatalogTooLargeError)) throw err;
      skuChecked = false;
    }
  }

  const properties = productCreateProperties(input, priceProp);
  const created = await mapped(() => args.client.createObject("products", properties));
  const stored: HubSpotObject = { ...created, properties: { ...properties, ...(created.properties ?? {}) } };

  let synced = true;
  try {
    await recordSyncedProduct(args.orgId, stored);
  } catch (err) {
    // The product exists in HubSpot; failing the request now would invite a duplicate on retry.
    console.error("[quoting] the created product could not be stored in crm_objects", err);
    synced = false;
  }

  return {
    status: "created",
    product: toCatalogProduct(stored, input.currency ?? "the portal currency", priceProp),
    input,
    priceProperty: priceProp,
    skuChecked,
    synced,
  };
}
