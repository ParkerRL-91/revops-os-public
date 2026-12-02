import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { logAuditEvent } from "@/lib/audit";
import { createVariable, listVariables } from "@/lib/quoting/content";
import { toVariableSummary, validateVariableInput } from "@/lib/quoting/variables";
import { errorResponse, loadQuotingCaller, readJsonObject, validationFailed } from "@/lib/quoting/route-support";

// GET|POST /api/quoting/variables : admin-defined {{variables}} that section bodies interpolate.

export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "manage quote variables");
  if (denied) return denied;
  try {
    return NextResponse.json({ variables: (await listVariables(ctx.orgId)).map(toVariableSummary) });
  } catch (err) {
    return errorResponse(err, "load the variables");
  }
}

export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "manage quote variables");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  const body = await readJsonObject(request);
  if (body instanceof NextResponse) return body;
  const result = validateVariableInput(body, { validateNameField: true });
  if (Object.keys(result.errors).length) return validationFailed(result.errors);
  const input = result.value!;
  try {
    if ((await listVariables(ctx.orgId)).some((v) => v.name === input.name)) {
      return validationFailed({ name: ["A variable with this name already exists."] });
    }
    const row = await createVariable(ctx.orgId, input);
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: caller.userId,
      action: "quoting.variable.create",
      entityType: "quoting_variable",
      entityId: row.id,
      changes: { name: { after: input.name } },
      request,
    });
    return NextResponse.json(toVariableSummary(row), { status: 201 });
  } catch (err) {
    return errorResponse(err, "create the variable");
  }
}
