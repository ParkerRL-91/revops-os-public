import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { assertPricingEnabled, getQuotingCapabilities } from "@/lib/quoting/capabilities";
import { listPriceBook } from "@/lib/quoting/price-book-admin";
import { errorResponse } from "@/lib/quoting/route-support";

// GET /api/quoting/price-book : every price book and entry of the org, with whether the price book
// switch is on.
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "viewer", "use Quoting");
  if (denied) return denied;
  try {
    await assertPricingEnabled(ctx.orgId);
    const [{ books, entries }, caps] = await Promise.all([listPriceBook(ctx.orgId), getQuotingCapabilities(ctx.orgId)]);
    return NextResponse.json({ priceBookEnabled: caps.priceBookEnabled, books, entries });
  } catch (err) {
    return errorResponse(err, "load the price book");
  }
}
