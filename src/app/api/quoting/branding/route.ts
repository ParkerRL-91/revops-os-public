import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { logAuditEvent } from "@/lib/audit";
import { clearLogo, getBrandingMeta, setLogo, validateLogoInput } from "@/lib/quoting/branding";
import { errorResponse, loadQuotingCaller, readJsonObject, validationFailed } from "@/lib/quoting/route-support";

// GET|POST|DELETE /api/quoting/branding : the org's quote letterhead logo. Anyone may read the
// metadata (it is quote chrome); only admins upload as JSON { dataBase64, mimeType } or clear it.

export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "viewer", "view quote branding");
  if (denied) return denied;
  try {
    return NextResponse.json(await getBrandingMeta(ctx.orgId));
  } catch (err) {
    return errorResponse(err, "load the branding");
  }
}

export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "manage quote branding");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  const body = await readJsonObject(request);
  if (body instanceof NextResponse) return body;
  const result = validateLogoInput(body);
  if (Object.keys(result.errors).length) return validationFailed(result.errors);
  const { bytes, mimeType } = result.value!;
  try {
    await setLogo(ctx.orgId, { bytes, mimeType });
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: caller.userId,
      action: "quoting.branding.update",
      entityType: "quoting_branding",
      entityId: ctx.orgId,
      changes: { mimeType: { after: mimeType }, bytes: { after: bytes.length } },
      request,
    });
    return NextResponse.json(await getBrandingMeta(ctx.orgId));
  } catch (err) {
    return errorResponse(err, "save the logo");
  }
}

export async function DELETE(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "manage quote branding");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;
  try {
    const before = await getBrandingMeta(ctx.orgId);
    if (before.hasLogo) {
      await clearLogo(ctx.orgId);
      await logAuditEvent({
        orgId: ctx.orgId,
        userId: caller.userId,
        action: "quoting.branding.clear",
        entityType: "quoting_branding",
        entityId: ctx.orgId,
        changes: { mimeType: { before: before.mimeType, after: null } },
        request,
      });
    }
    return NextResponse.json({ hasLogo: false, mimeType: null, updatedAt: null });
  } catch (err) {
    return errorResponse(err, "remove the logo");
  }
}
