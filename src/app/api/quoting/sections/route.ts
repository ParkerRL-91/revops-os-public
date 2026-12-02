import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { logAuditEvent } from "@/lib/audit";
import { createSection, listSections } from "@/lib/quoting/content";
import { toSectionDetail, toSectionSummary, validateSectionId, validateSectionInput } from "@/lib/quoting/sections";
import { errorResponse, loadQuotingCaller, readJsonObject, validationFailed } from "@/lib/quoting/route-support";

// GET|POST /api/quoting/sections : the section library (admins).

export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "manage sections");
  if (denied) return denied;
  try {
    return NextResponse.json({ sections: (await listSections(ctx.orgId)).map(toSectionSummary) });
  } catch (err) {
    return errorResponse(err, "load the sections");
  }
}

export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "manage sections");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  const body = await readJsonObject(request);
  if (body instanceof NextResponse) return body;
  const idResult = validateSectionId(body.sectionId);
  const inputResult = validateSectionInput(body);
  const fieldErrors = { ...idResult.errors, ...inputResult.errors };
  if (Object.keys(fieldErrors).length) return validationFailed(fieldErrors);

  try {
    const sectionKey = idResult.value!;
    if ((await listSections(ctx.orgId)).some((s) => s.sectionKey === sectionKey)) {
      return validationFailed({ sectionId: ["A section with this id already exists."] });
    }
    const row = await createSection(ctx.orgId, { sectionKey, ...inputResult.value! });
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: caller.userId,
      action: "quoting.section.create",
      entityType: "quoting_section",
      entityId: row.id,
      changes: { sectionId: { after: sectionKey }, hasRule: { after: inputResult.value!.ruleJson !== null } },
      request,
    });
    return NextResponse.json(toSectionDetail(row), { status: 201 });
  } catch (err) {
    return errorResponse(err, "create the section");
  }
}
