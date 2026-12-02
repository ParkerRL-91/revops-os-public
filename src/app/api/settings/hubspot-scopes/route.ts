import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { organizations } from "@/lib/db/schema";
import { withTenant } from "@/lib/auth/with-tenant";
import { requireRole } from "@/lib/auth/permissions";
import { missingQuotingScopes } from "@/lib/hubspot/quoting-scopes";

export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const denied = requireRole(ctx, "manager", "view HubSpot permissions");
  if (denied) return denied;

  const [org] = await db
    .select({ granted: organizations.hubspotGrantedScopes })
    .from(organizations)
    .where(eq(organizations.id, ctx.orgId))
    .limit(1);
  if (!org) return NextResponse.json({ error: "Organization not found" }, { status: 404 });

  const missing = missingQuotingScopes(org.granted);
  return NextResponse.json({
    granted: org.granted ?? [],
    recorded: org.granted !== null,
    missing,
    reconnectRequired: missing.length > 0,
  });
}
