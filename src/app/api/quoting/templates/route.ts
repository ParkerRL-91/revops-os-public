import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { hasRole } from "@/lib/auth/roles";
import { logAuditEvent } from "@/lib/audit";
import { createTemplate, listTemplates, setDefaultTemplate } from "@/lib/quoting/content";
import { toTemplateDetail, toTemplateSummary, validateTemplateInput } from "@/lib/quoting/templates";
import { sectionSets } from "@/lib/quoting/template-admin";
import { errorResponse, loadQuotingCaller, readJsonObject, validationFailed } from "@/lib/quoting/route-support";

// GET|POST /api/quoting/templates : every signed-in user may list the active templates (the
// builder's picker); admins see inactive ones too and are the only ones who may create.

export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "viewer", "view quote templates");
  if (denied) return denied;
  try {
    const rows = await listTemplates(ctx.orgId, { activeOnly: !hasRole(ctx.role, "admin") });
    return NextResponse.json({ templates: rows.map(toTemplateSummary) });
  } catch (err) {
    return errorResponse(err, "load the templates");
  }
}

export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "manage quote templates");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  const body = await readJsonObject(request);
  if (body instanceof NextResponse) return body;
  try {
    const { known, active, meta } = await sectionSets(ctx.orgId);
    const result = validateTemplateInput(body, known, active);
    if (Object.keys(result.errors).length) return validationFailed(result.errors);
    const input = result.value!;
    let created = await createTemplate(ctx.orgId, input);
    if (input.active && body.isDefault === true) {
      await setDefaultTemplate(ctx.orgId, created.id);
      created = { ...created, isDefault: true };
    }
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: caller.userId,
      action: "quoting.template.create",
      entityType: "quoting_template",
      entityId: created.id,
      changes: { name: { after: input.name }, sectionCount: { after: input.sections.length } },
      request,
    });
    return NextResponse.json(toTemplateDetail(created, meta), { status: 201 });
  } catch (err) {
    return errorResponse(err, "create the template");
  }
}
