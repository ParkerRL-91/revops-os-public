import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { logAuditEvent } from "@/lib/audit";
import { deleteTeam, listTeams, updateTeam, validateTeamInput } from "@/lib/quoting/teams";
import { errorResponse, isUuid, loadQuotingCaller, notFound, readJsonObject, validationFailed } from "@/lib/quoting/route-support";

// PUT|DELETE /api/quoting/teams/[id] : rename a team and replace its members, or delete it (admins).

type Ctx = { params: Promise<{ id: string }> };

export async function PUT(request: Request, { params }: Ctx) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "manage quoting teams");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  const { id } = await params;
  if (!isUuid(id)) return notFound("Team");
  const body = await readJsonObject(request);
  if (body instanceof NextResponse) return body;
  try {
    const result = await validateTeamInput(ctx.orgId, body);
    if (Object.keys(result.errors).length) return validationFailed(result.errors);
    const input = result.value!;
    const teams = await listTeams(ctx.orgId);
    if (!teams.some((t) => t.id === id)) return notFound("Team");
    if (teams.some((t) => t.id !== id && t.name === input.name)) {
      return NextResponse.json({ error: "Validation failed", fieldErrors: { name: ["A team with this name already exists."] } }, { status: 409 });
    }
    const updated = await updateTeam(ctx.orgId, id, input);
    if (updated === "not_found") return notFound("Team");
    if (updated === "invalid_members") return validationFailed({ memberIds: ["One or more selected users no longer exist."] });
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: caller.userId,
      action: "quoting.team.update",
      entityType: "quoting_team",
      entityId: id,
      changes: { name: { after: input.name }, memberCount: { after: input.memberIds.length } },
      request,
    });
    const team = (await listTeams(ctx.orgId)).find((t) => t.id === id);
    return NextResponse.json({ team });
  } catch (err) {
    return errorResponse(err, "update the team");
  }
}

export async function DELETE(request: Request, { params }: Ctx) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "manage quoting teams");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  const { id } = await params;
  if (!isUuid(id)) return notFound("Team");
  try {
    if (!(await deleteTeam(ctx.orgId, id))) return notFound("Team");
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: caller.userId,
      action: "quoting.team.delete",
      entityType: "quoting_team",
      entityId: id,
      changes: { deleted: { after: true } },
      request,
    });
    return NextResponse.json({ id, deleted: true });
  } catch (err) {
    return errorResponse(err, "delete the team");
  }
}
