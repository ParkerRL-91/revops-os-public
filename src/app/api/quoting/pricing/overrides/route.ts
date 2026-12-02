import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { canViewDeal, DEAL_ACCESS_ERROR } from "@/lib/quoting/access";
import { invalidDealId, isValidDealId } from "@/lib/quoting/deal-id";
import { assertPricingEnabled } from "@/lib/quoting/capabilities";
import { hubspotExportClient } from "@/lib/quoting/pdf/export";
import { createPriceOverride, validateOverrideInput } from "@/lib/quoting/overrides";
import { loadAccessContext } from "@/lib/quoting/service";
import { errorResponse, hubspotFor, loadQuotingCaller, readJsonObject, resolveDealOwner, validationFailed } from "@/lib/quoting/route-support";

// POST /api/quoting/pricing/overrides : pin a line item at a rep-chosen price, with a reason.
// audit-exempt: createPriceOverride records quoting.price_override.create inside the lib call

export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "viewer", "use Quoting");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  const body = await readJsonObject(request);
  if (body instanceof NextResponse) return body;
  const result = validateOverrideInput(body);
  if (result.value && !isValidDealId(result.value.dealId)) return invalidDealId();
  try {
    // The pricing capability is checked first so a disabled org gets the typed response, not a validation error.
    await assertPricingEnabled(ctx.orgId);
    if (Object.keys(result.errors).length) return validationFailed(result.errors);
    const input = result.value!;
    const access = await loadAccessContext(ctx.orgId, caller);
    if (!canViewDeal(access, await resolveDealOwner(ctx.orgId, input.dealId))) return NextResponse.json({ error: DEAL_ACCESS_ERROR }, { status: 403 });
    const created = await createPriceOverride({
      orgId: ctx.orgId,
      userId: caller.userId,
      reader: hubspotExportClient(await hubspotFor(ctx.orgId)),
      input,
    });
    if ("error" in created) return NextResponse.json({ error: "That line item is not on this deal." }, { status: 404 });
    return NextResponse.json(
      {
        override: created.override,
        approval: created.approval,
        enginePrice: created.enginePrice,
        overrideDelta: created.overrideDelta,
        currencyMismatch: created.currencyMismatch,
      },
      { status: 201 }
    );
  } catch (err) {
    return errorResponse(err, "create the price override");
  }
}
