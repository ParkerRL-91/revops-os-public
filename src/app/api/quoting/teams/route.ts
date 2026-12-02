import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { logAuditEvent } from "@/lib/audit";
import { createTeam, listTeams, validateTeamInput } from "@/lib/quoting/teams";
import { errorResponse, loadQuotingCaller, readJsonObject, validationFailed } from "@/lib/quoting/route-support";

// GET|POST /api/quoting/teams : the teams behind the TEAMS access mode (admins).

export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "manage quoting teams");
  if (denied) return denied;
  try {
    return NextResponse.json({ teams: await listTeams(ctx.orgId) });
  } catch (err) {
    return errorResponse(err, "load the teams");
  }
}

export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "manage quoting teams");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  const body = await readJsonObject(request);
  if (body instanceof NextResponse) return body;
  try {
    const result = await validateTeamInput(ctx.orgId, body);
    if (Object.keys(result.errors).length) return validationFailed(result.errors);
    const input = result.value!;
    if ((await listTeams(ctx.orgId)).some((t) => t.name === input.name)) {
      return NextResponse.json({ error: "Validation failed", fieldErrors: { name: ["A team with this name already exists."] } }, { status: 409 });
    }
    const created = await createTeam(ctx.orgId, input);
    if (!created) return validationFailed({ memberIds: ["One or more selected users no longer exist."] });
    const { id } = created;
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: caller.userId,
      action: "quoting.team.create",
      entityType: "quoting_team",
      entityId: id,
      changes: { name: { after: input.name }, memberCount: { after: input.memberIds.length } },
      request,
    });
    const team = (await listTeams(ctx.orgId)).find((t) => t.id === id);
    return NextResponse.json({ team }, { status: 201 });
  } catch (err) {
    return errorResponse(err, "create the team");
  }
}
