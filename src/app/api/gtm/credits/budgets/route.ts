import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { AUDIT_ACTIONS, logAuditEvent } from "@/lib/audit";
import { CreditPolicyError, setScopeBudget } from "@/lib/gtm/credit-controls";
import { withModule } from "@/lib/modules/guards";

const SCOPE_TYPES = new Set(["monitor", "reveal", "run"]);

// PUT /api/gtm/credits/budgets — create or change one spender's monthly budget.
// Admin only and audited. A budget of 0 stops that spender's paid actions.
export async function PUT(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  if (ctx.role !== "admin") {
    return NextResponse.json({ error: "Only an admin can change a credit budget" }, { status: 403 });
  }
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Expected a JSON body" }, { status: 400 });
  }
  const { scopeType, scopeId, name } = body;
  const monthlyBudget = Number(body.monthlyBudget);
  if (typeof scopeType !== "string" || !SCOPE_TYPES.has(scopeType) || typeof scopeId !== "string" || !scopeId) {
    return NextResponse.json({ error: "Expected scopeType (monitor, reveal or run) and scopeId" }, { status: 400 });
  }
  try {
    const { id } = await setScopeBudget({
      orgId: ctx.orgId,
      provider: "apollo",
      scopeType: scopeType as "monitor" | "reveal" | "run",
      scopeId,
      name: typeof name === "string" && name.trim() ? name.trim() : scopeType,
      monthlyBudget,
    });
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.GTM_CREDIT_BUDGET_UPDATE,
      entityType: "gtm_credit_budget",
      entityId: id,
      changes: { budget: { before: null, after: { scopeType, scopeId, monthlyBudget } } },
      request,
    });
    return NextResponse.json({ id });
  } catch (e) {
    if (e instanceof CreditPolicyError) return NextResponse.json({ error: e.message }, { status: 400 });
    console.error(`[gtm] Failed to set a credit budget for org=${ctx.orgId}:`, e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Failed to save the budget" }, { status: 500 });
  }
}
