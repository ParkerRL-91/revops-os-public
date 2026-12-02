import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { logAuditEvent } from "@/lib/audit";
import { createTemplate, getTemplate, setDefaultTemplate, updateTemplate } from "@/lib/quoting/content";
import {
  changedTemplateFields,
  templateContentChanged,
  toTemplateDetail,
  validateTemplateInput,
  type ColumnConfig,
  type HeaderConfig,
  type StyleConfig,
} from "@/lib/quoting/templates";
import { sectionSets, updateTemplateMetadata } from "@/lib/quoting/template-admin";
import { errorResponse, isUuid, loadQuotingCaller, notFound, readJsonObject, validationFailed } from "@/lib/quoting/route-support";

// GET|PUT|POST|DELETE /api/quoting/templates/[id] : one template (admins). PUT bumps the version
// only when rendered content changes; POST ?action=duplicate|setDefault; DELETE deactivates and
// clears the default flag so the org never holds an inactive default.

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Ctx) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "manage quote templates");
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return notFound("Template");
  try {
    const row = await getTemplate(ctx.orgId, id);
    if (!row) return notFound("Template");
    return NextResponse.json(toTemplateDetail(row, (await sectionSets(ctx.orgId)).meta));
  } catch (err) {
    return errorResponse(err, "load the template");
  }
}

export async function PUT(request: Request, { params }: Ctx) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "manage quote templates");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  const { id } = await params;
  if (!isUuid(id)) return notFound("Template");
  const body = await readJsonObject(request);
  if (body instanceof NextResponse) return body;
  try {
    const existing = await getTemplate(ctx.orgId, id);
    if (!existing) return notFound("Template");
    const { known, active, meta } = await sectionSets(ctx.orgId);
    const result = validateTemplateInput(body, known, active);
    if (Object.keys(result.errors).length) return validationFailed(result.errors);
    const input = result.value!;
    const changed = changedTemplateFields(existing, input);
    const bumpVersion = templateContentChanged(existing, input);

    if (bumpVersion) await updateTemplate(ctx.orgId, id, input);
    else await updateTemplateMetadata(ctx.orgId, id, { name: input.name, description: input.description, active: input.active });
    if (!input.active && existing.isDefault) await updateTemplateMetadata(ctx.orgId, id, { isDefault: false });
    const updated = await getTemplate(ctx.orgId, id);
    if (!updated) return notFound("Template");

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: caller.userId,
      action: "quoting.template.update",
      entityType: "quoting_template",
      entityId: id,
      changes: { changedFields: { after: changed }, versionBumped: { after: bumpVersion } },
      request,
    });
    return NextResponse.json(toTemplateDetail(updated, meta));
  } catch (err) {
    return errorResponse(err, "update the template");
  }
}

export async function POST(request: Request, { params }: Ctx) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "manage quote templates");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  const { id } = await params;
  if (!isUuid(id)) return notFound("Template");
  const action = new URL(request.url).searchParams.get("action");
  try {
    const existing = await getTemplate(ctx.orgId, id);
    if (!existing) return notFound("Template");
    const { meta } = await sectionSets(ctx.orgId);

    if (action === "duplicate") {
      const copy = await createTemplate(ctx.orgId, {
        name: `${existing.name} (copy)`,
        description: existing.description,
        active: existing.active,
        columnConfig: existing.columnConfig as unknown as ColumnConfig,
        headerConfig: existing.headerConfig as unknown as HeaderConfig,
        styleConfig: (existing.styleConfig ?? null) as StyleConfig,
        sections: existing.sections,
      });
      await logAuditEvent({
        orgId: ctx.orgId,
        userId: caller.userId,
        action: "quoting.template.duplicate",
        entityType: "quoting_template",
        entityId: copy.id,
        changes: { sourceTemplateId: { after: id } },
        request,
      });
      return NextResponse.json(toTemplateDetail(copy, meta), { status: 201 });
    }

    if (action === "setDefault") {
      if (!existing.active) return NextResponse.json({ error: "An inactive template cannot be the default." }, { status: 400 });
      await setDefaultTemplate(ctx.orgId, id);
      await logAuditEvent({
        orgId: ctx.orgId,
        userId: caller.userId,
        action: "quoting.template.set_default",
        entityType: "quoting_template",
        entityId: id,
        changes: { isDefault: { before: existing.isDefault, after: true } },
        request,
      });
      return NextResponse.json(toTemplateDetail({ ...existing, isDefault: true }, meta));
    }

    return NextResponse.json({ error: "Unknown action. Use action=duplicate or action=setDefault." }, { status: 400 });
  } catch (err) {
    return errorResponse(err, "update the template");
  }
}

export async function DELETE(request: Request, { params }: Ctx) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "manage quote templates");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  const { id } = await params;
  if (!isUuid(id)) return notFound("Template");
  try {
    if (!(await updateTemplateMetadata(ctx.orgId, id, { active: false, isDefault: false }))) return notFound("Template");
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: caller.userId,
      action: "quoting.template.deactivate",
      entityType: "quoting_template",
      entityId: id,
      changes: { active: { after: false } },
      request,
    });
    return NextResponse.json({ id, active: false });
  } catch (err) {
    return errorResponse(err, "deactivate the template");
  }
}
