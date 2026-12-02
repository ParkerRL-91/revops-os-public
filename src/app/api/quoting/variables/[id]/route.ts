import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { logAuditEvent } from "@/lib/audit";
import { deleteVariable, listVariables, updateVariable } from "@/lib/quoting/content";
import { toVariableSummary, validateVariableInput } from "@/lib/quoting/variables";
import { errorResponse, isUuid, loadQuotingCaller, notFound, readJsonObject, validationFailed } from "@/lib/quoting/route-support";

// PUT|DELETE /api/quoting/variables/[id] : the name is immutable because section bodies reference it.

type Ctx = { params: Promise<{ id: string }> };

async function findVariable(orgId: string, id: string) {
  return (await listVariables(orgId)).find((v) => v.id === id) ?? null;
}

export async function PUT(request: Request, { params }: Ctx) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "manage quote variables");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  const { id } = await params;
  if (!isUuid(id)) return notFound("Variable");
  const body = await readJsonObject(request);
  if (body instanceof NextResponse) return body;
  try {
    const existing = await findVariable(ctx.orgId, id);
    if (!existing) return notFound("Variable");
    if (typeof body.name === "string" && body.name.trim() !== existing.name) {
      return validationFailed({ name: ["Variable name is immutable and cannot be changed after creation."] });
    }
    const result = validateVariableInput(body, { validateNameField: false });
    if (Object.keys(result.errors).length) return validationFailed(result.errors);
    const { value, description, active } = result.value!;
    const row = await updateVariable(ctx.orgId, id, { value, description, active });
    if (!row) return notFound("Variable");
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: caller.userId,
      action: "quoting.variable.update",
      entityType: "quoting_variable",
      entityId: id,
      changes: { name: { before: existing.name }, active: { before: existing.active, after: active } },
      request,
    });
    return NextResponse.json(toVariableSummary(row));
  } catch (err) {
    return errorResponse(err, "update the variable");
  }
}

export async function DELETE(request: Request, { params }: Ctx) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "manage quote variables");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  const { id } = await params;
  if (!isUuid(id)) return notFound("Variable");
  try {
    const existing = await findVariable(ctx.orgId, id);
    if (!existing || !(await deleteVariable(ctx.orgId, id))) return notFound("Variable");
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: caller.userId,
      action: "quoting.variable.delete",
      entityType: "quoting_variable",
      entityId: id,
      changes: { name: { before: existing.name } },
      request,
    });
    return NextResponse.json({ id, deleted: true });
  } catch (err) {
    return errorResponse(err, "delete the variable");
  }
}
