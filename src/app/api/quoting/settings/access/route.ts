import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { logAuditEvent } from "@/lib/audit";
import { getSettings, updateSettings } from "@/lib/quoting/content";
import { isAccessMode } from "@/lib/quoting/access";
import { errorResponse, loadQuotingCaller, readJsonObject, validationFailed } from "@/lib/quoting/route-support";

// GET|PUT /api/quoting/settings/access : the deal and quote access mode alone, kept apart from the
// approval settings so the access page can never clobber the approval chain.

export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "manage the quoting access mode");
  if (denied) return denied;
  try {
    return NextResponse.json({ accessMode: (await getSettings(ctx.orgId)).accessMode });
  } catch (err) {
    return errorResponse(err, "load the access mode");
  }
}

export async function PUT(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "manage the quoting access mode");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  const body = await readJsonObject(request);
  if (body instanceof NextResponse) return body;
  if (!isAccessMode(body.accessMode)) return validationFailed({ accessMode: ["Choose a valid access mode."] });
  const accessMode = body.accessMode;
  try {
    const before = (await getSettings(ctx.orgId)).accessMode;
    const saved = await updateSettings(ctx.orgId, { accessMode });
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: caller.userId,
      action: "quoting.access_mode.update",
      entityType: "quoting_settings",
      entityId: ctx.orgId,
      changes: { accessMode: { before, after: accessMode } },
      request,
    });
    return NextResponse.json({ accessMode: saved.accessMode });
  } catch (err) {
    return errorResponse(err, "save the access mode");
  }
}
