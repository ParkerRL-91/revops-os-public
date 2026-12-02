import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { logAuditEvent } from "@/lib/audit";
import { getSection, updateSection } from "@/lib/quoting/content";
import { changedFields, mandatoryBlockMessage, toSectionDetail, validateSectionInput } from "@/lib/quoting/sections";
import { errorResponse, isUuid, loadQuotingCaller, notFound, readJsonObject, validationFailed } from "@/lib/quoting/route-support";

// GET|PUT|DELETE /api/quoting/sections/[id] : one section (admins). DELETE deactivates; a section
// an active template marks mandatory cannot be deactivated by either route.

type Ctx = { params: Promise<{ id: string }> };

async function gate() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  return ctx;
}

export async function GET(_request: Request, { params }: Ctx) {
  const ctx = await gate();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "manage sections");
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return notFound("Section");
  try {
    const row = await getSection(ctx.orgId, id);
    return row ? NextResponse.json(toSectionDetail(row)) : notFound("Section");
  } catch (err) {
    return errorResponse(err, "load the section");
  }
}

export async function PUT(request: Request, { params }: Ctx) {
  const ctx = await gate();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "manage sections");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  const { id } = await params;
  if (!isUuid(id)) return notFound("Section");
  const body = await readJsonObject(request);
  if (body instanceof NextResponse) return body;
  try {
    const existing = await getSection(ctx.orgId, id);
    if (!existing) return notFound("Section");
    if (typeof body.sectionId === "string" && body.sectionId.trim() !== existing.sectionKey) {
      return validationFailed({ sectionId: ["Section id is immutable and cannot be changed after creation."] });
    }
    const result = validateSectionInput(body);
    if (Object.keys(result.errors).length) return validationFailed(result.errors);
    const input = result.value!;
    if (existing.active && input.active === false) {
      const blocked = await mandatoryBlockMessage(ctx.orgId, existing.sectionKey);
      if (blocked) return NextResponse.json({ error: blocked }, { status: 409 });
    }
    const row = await updateSection(ctx.orgId, id, input);
    if (!row) return notFound("Section");
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: caller.userId,
      action: "quoting.section.update",
      entityType: "quoting_section",
      entityId: id,
      changes: { changedFields: { after: changedFields(existing, input) } },
      request,
    });
    return NextResponse.json(toSectionDetail(row));
  } catch (err) {
    return errorResponse(err, "update the section");
  }
}

export async function DELETE(request: Request, { params }: Ctx) {
  const ctx = await gate();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "manage sections");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  const { id } = await params;
  if (!isUuid(id)) return notFound("Section");
  try {
    const existing = await getSection(ctx.orgId, id);
    if (!existing) return notFound("Section");
    const blocked = await mandatoryBlockMessage(ctx.orgId, existing.sectionKey);
    if (blocked) return NextResponse.json({ error: blocked }, { status: 409 });
    await updateSection(ctx.orgId, id, { active: false });
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: caller.userId,
      action: "quoting.section.deactivate",
      entityType: "quoting_section",
      entityId: id,
      changes: { sectionId: { before: existing.sectionKey } },
      request,
    });
    return NextResponse.json({ id, active: false });
  } catch (err) {
    return errorResponse(err, "deactivate the section");
  }
}
