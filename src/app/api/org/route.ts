import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db } from "@/lib/db";
import { organizations } from "@/lib/db/schema";
import { eq } from "drizzle-orm";

// GET /api/org — get organization identity fields
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  // Named columns, not select(): the encrypted HubSpot tokens and their
  // expiry must never be loaded into a browser-facing response.
  // The JSONB config columns are excluded too, because orgConfig carries
  // slackWebhookUrl and this route has no role gate; every caller reads hubId.
  const [org] = await db
    .select({
      id: organizations.id,
      name: organizations.name,
      hubId: organizations.hubId,
      plan: organizations.plan,
      onboardingCompleted: organizations.onboardingCompleted,
      createdAt: organizations.createdAt,
      updatedAt: organizations.updatedAt,
    })
    .from(organizations)
    .where(eq(organizations.id, ctx.orgId))
    .limit(1);

  if (!org) {
    return NextResponse.json({ error: "Organization not found" }, { status: 404 });
  }

  return NextResponse.json({
    id: org.id,
    name: org.name,
    hubId: org.hubId,
    plan: org.plan,
    onboardingCompleted: org.onboardingCompleted,
    createdAt: org.createdAt,
    updatedAt: org.updatedAt,
    orgId: ctx.orgId,
    role: ctx.role,
  });
}

// PATCH /api/org — update organization settings
// audit-exempt: PATCH is a stub (TODO) — admin-gated but mutates nothing yet; add logAuditEvent when the org update is implemented
export async function PATCH() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  if (ctx.role !== "admin") {
    return NextResponse.json({ error: "Only admins can update org settings" }, { status: 403 });
  }

  // TODO: Update org in database
  // const body = await request.json();
  // await db.update(schema.organizations).set({ orgConfig: body, updatedAt: new Date() }).where(eq(schema.organizations.id, ctx.orgId));

  return NextResponse.json({ updated: true });
}
