import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { summarizeConfigUsage } from "@/lib/config/usage";

/**
 * GET /api/settings/config-usage
 *
 * Read-only config-usage telemetry: which registered orgConfig sections
 * this org has actually written to. Admin-only, no writes, no engine
 * behavior — purely informational, to guide which defaults the next
 * configurability task should focus on.
 */
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  if (ctx.role !== "admin") {
    return NextResponse.json({ error: "Admin access required" }, { status: 403 });
  }

  const org = await db.query.organizations.findFirst({
    where: eq(schema.organizations.id, ctx.orgId),
  });

  const summary = summarizeConfigUsage(org?.orgConfig as Record<string, unknown> | null | undefined);
  return NextResponse.json(summary);
}
