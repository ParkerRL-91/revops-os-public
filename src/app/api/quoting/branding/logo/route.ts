import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { getBrandingBytes } from "@/lib/quoting/branding";
import { errorResponse } from "@/lib/quoting/route-support";

// GET /api/quoting/branding/logo : the caller's own org logo bytes for on-screen use. The PDF
// inlines the logo as a data URI instead. Callers cache-bust with ?v=<updatedAt>.

export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "viewer", "view quote branding");
  if (denied) return denied;
  try {
    const logo = await getBrandingBytes(ctx.orgId);
    if (!logo) return NextResponse.json({ error: "No logo configured" }, { status: 404 });
    return new NextResponse(new Uint8Array(logo.bytes), {
      status: 200,
      headers: {
        "Content-Type": logo.mimeType,
        "Cache-Control": "private, max-age=0, must-revalidate",
        ETag: `"${logo.updatedAt.getTime()}"`,
      },
    });
  } catch (err) {
    return errorResponse(err, "load the logo");
  }
}
