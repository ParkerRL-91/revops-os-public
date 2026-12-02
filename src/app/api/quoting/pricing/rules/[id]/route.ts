import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { deletePricingRule, toRuleSummary, updatePricingRule, validatePricingRuleInput } from "@/lib/quoting/pricing";
import { errorResponse, isUuid, loadQuotingCaller, notFound, readJsonObject, validationFailed } from "@/lib/quoting/route-support";

// PUT|DELETE /api/quoting/pricing/rules/[id]
// audit-exempt: updatePricingRule and deletePricingRule record quoting.pricing_rule.* inside the lib call

type Ctx = { params: Promise<{ id: string }> };

export async function PUT(request: Request, { params }: Ctx) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "manage pricing rules");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  const { id } = await params;
  if (!isUuid(id)) return notFound("Pricing rule");
  const body = await readJsonObject(request);
  if (body instanceof NextResponse) return body;
  const result = validatePricingRuleInput(body);
  if (Object.keys(result.errors).length) return validationFailed(result.errors);
  try {
    const row = await updatePricingRule({ orgId: ctx.orgId, userId: caller.userId, id, input: result.value! });
    return row ? NextResponse.json(toRuleSummary(row)) : notFound("Pricing rule");
  } catch (err) {
    return errorResponse(err, "update the pricing rule");
  }
}

export async function DELETE(_request: Request, { params }: Ctx) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "manage pricing rules");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  const { id } = await params;
  if (!isUuid(id)) return notFound("Pricing rule");
  try {
    const result = await deletePricingRule({ orgId: ctx.orgId, userId: caller.userId, id });
    if (result === "not_found") return notFound("Pricing rule");
    if (result === "builtin") return NextResponse.json({ error: "A built-in pricing rule cannot be deleted. Deactivate it instead." }, { status: 409 });
    return NextResponse.json({ id, deleted: true });
  } catch (err) {
    return errorResponse(err, "delete the pricing rule");
  }
}
