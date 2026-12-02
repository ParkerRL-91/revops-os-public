import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { createPricingRule, listPricingRules, toRuleSummary, validatePricingRuleInput } from "@/lib/quoting/pricing";
import { errorResponse, loadQuotingCaller, readJsonObject, validationFailed } from "@/lib/quoting/route-support";

// GET|POST /api/quoting/pricing/rules : pricing rule admin. Both return a typed 409
// (code pricing_disabled) while the pricing sub-capability is off.
// audit-exempt: createPricingRule records quoting.pricing_rule.create inside the lib call

export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "manage pricing rules");
  if (denied) return denied;

  try {
    return NextResponse.json({ rules: (await listPricingRules(ctx.orgId)).map(toRuleSummary) });
  } catch (err) {
    return errorResponse(err, "load the pricing rules");
  }
}

export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "manage pricing rules");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  const body = await readJsonObject(request);
  if (body instanceof NextResponse) return body;
  const result = validatePricingRuleInput(body);
  if (Object.keys(result.errors).length) return validationFailed(result.errors);
  try {
    return NextResponse.json(toRuleSummary(await createPricingRule({ orgId: ctx.orgId, userId: caller.userId, input: result.value! })), { status: 201 });
  } catch (err) {
    return errorResponse(err, "create the pricing rule");
  }
}
