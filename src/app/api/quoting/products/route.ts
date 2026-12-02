import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { logAuditEvent } from "@/lib/audit";
import { HubSpotApiError } from "@/lib/hubspot/client";
import { HubSpotReconnectRequiredError } from "@/lib/hubspot/quoting-scopes";
import { createCatalogProduct } from "@/lib/quoting/product-create";
import { CatalogTooLargeError, listCatalog } from "@/lib/quoting/products";
import { errorResponse, hubspotFor, loadQuotingCaller, readJsonObject } from "@/lib/quoting/route-support";

// GET /api/quoting/products?currency=USD : the HubSpot product library priced in the deal currency,
// for the builder's product picker. Read live, never cached.

export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "viewer", "use Quoting");
  if (denied) return denied;

  const currency = (new URL(request.url).searchParams.get("currency") ?? "").toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) {
    return NextResponse.json({ error: "currency must be a three-letter currency code." }, { status: 400 });
  }
  try {
    return NextResponse.json({ currency, products: await listCatalog(await hubspotFor(ctx.orgId), currency) });
  } catch (err) {
    if (err instanceof CatalogTooLargeError) return NextResponse.json({ error: err.message, code: "catalog_too_large" }, { status: 422 });
    return errorResponse(err, "load the product library");
  }
}

// POST /api/quoting/products { name, unitPrice, sku?, currency?, description?, billingFrequency?, termMonths? } :
// create a product in the HubSpot product library. Admin only, like every price book write.
// Answers 201 { product, priceProperty, skuChecked, synced }; 400 fieldErrors; 409 sku_taken or
// hubspot_reconnect_required (the e-commerce scope). The catalog is read live, so the product is
// listed at once; it is also stored in crm_objects as the sync engine would.
export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "create products");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;
  const body = await readJsonObject(request);
  if (body instanceof NextResponse) return body;

  try {
    const outcome = await createCatalogProduct({ orgId: ctx.orgId, client: await hubspotFor(ctx.orgId), body });
    if (outcome.status === "invalid") {
      return NextResponse.json({ error: "The product is not valid.", fieldErrors: outcome.fieldErrors }, { status: 400 });
    }
    if (outcome.status === "sku_taken") {
      return NextResponse.json(
        { error: `The SKU ${outcome.existing.sku} is already used by ${outcome.existing.name}. Use another SKU, or leave it empty.`, code: "sku_taken", existing: outcome.existing },
        { status: 409 }
      );
    }
    const { input, product } = outcome;
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: caller.userId,
      action: "quoting.product.create",
      entityType: "hubspot_product",
      entityId: product.id,
      changes: {
        name: { after: input.name },
        sku: { after: input.sku },
        unitPrice: { after: input.unitPrice },
        currency: { after: input.currency },
        priceProperty: { after: outcome.priceProperty },
        billingFrequency: { after: input.billingFrequency },
        termMonths: { after: input.termMonths },
      },
      request,
    });
    return NextResponse.json(
      { product, priceProperty: outcome.priceProperty, skuChecked: outcome.skuChecked, synced: outcome.synced },
      { status: 201 }
    );
  } catch (err) {
    if (err instanceof HubSpotReconnectRequiredError) {
      return NextResponse.json(
        {
          error: `HubSpot needs to be reconnected before products can be created here, to grant: ${err.missingScopes.length ? err.missingScopes.join(", ") : "e-commerce"}. Reconnect HubSpot in Settings, or add the product in HubSpot's product library.`,
          code: "hubspot_reconnect_required",
          reconnectRequired: true,
          missingScopes: err.missingScopes,
        },
        { status: 409 }
      );
    }
    if (err instanceof HubSpotApiError && err.status === 400) {
      console.error("[quoting] create the product HubSpot validation error", { status: err.status, body: err.body ?? err.message });
      return NextResponse.json(
        { error: "HubSpot did not accept the product. Check the currency and the billing frequency, then try again.", code: "hubspot_rejected" },
        { status: 422 }
      );
    }
    return errorResponse(err, "create the product");
  }
}
