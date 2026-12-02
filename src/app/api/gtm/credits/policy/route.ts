import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { AUDIT_ACTIONS, logAuditEvent } from "@/lib/audit";
import { CreditPolicyError, getCreditPolicy, setCreditPolicy } from "@/lib/gtm/credit-controls";
import { withModule } from "@/lib/modules/guards";

function optionalNumber(v: unknown): number | null | undefined {
  if (v === null) return null;
  if (v === undefined || v === "") return undefined;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : NaN;
}

// PUT /api/gtm/credits/policy — set the monthly cap (and optional price per credit).
// Admin only and audited, because the cap is what stands between a schedule and the bill.
export async function PUT(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  if (ctx.role !== "admin") {
    return NextResponse.json({ error: "Only an admin can change the credit cap" }, { status: 403 });
  }
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Expected a JSON body" }, { status: 400 });
  }
  const monthlyCap = optionalNumber(body.monthlyCap);
  const creditPrice = optionalNumber(body.creditPrice);
  if (monthlyCap === undefined || Number.isNaN(monthlyCap) || Number.isNaN(creditPrice)) {
    return NextResponse.json({ error: "Enter the monthly cap as a number of credits (or clear it to block all paid actions)" }, { status: 400 });
  }
  try {
    const before = await getCreditPolicy(ctx.orgId, "apollo");
    const after = await setCreditPolicy({
      orgId: ctx.orgId,
      provider: "apollo",
      userId: ctx.userId,
      monthlyCap,
      creditPrice: creditPrice ?? null,
      priceCurrency: typeof body.priceCurrency === "string" ? body.priceCurrency : null,
    });
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.GTM_CREDIT_POLICY_UPDATE,
      entityType: "gtm_credit_policy",
      entityId: "apollo",
      changes: { policy: { before, after } },
      request,
    });
    return NextResponse.json({ policy: after });
  } catch (e) {
    if (e instanceof CreditPolicyError) return NextResponse.json({ error: e.message }, { status: 400 });
    console.error(`[gtm] Failed to set credit policy for org=${ctx.orgId}:`, e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Failed to save the credit cap" }, { status: 500 });
  }
}
