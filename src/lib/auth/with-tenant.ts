import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { auth } from "./index";
import { authenticateApiKey } from "./api-key";
import { eq, sql, desc } from "drizzle-orm";
import { db } from "@/lib/db";
import { organizations, users } from "@/lib/db/schema";
import type { TenantContext } from "@/types";
import { env } from "@/lib/env";

function extractApiKey(authorization: string | null, apiKeyHeader: string | null): string | null {
  if (apiKeyHeader) return apiKeyHeader;
  if (authorization?.startsWith("Bearer ")) return authorization.slice("Bearer ".length).trim();
  return null;
}

export async function withTenant(): Promise<TenantContext | NextResponse> {
  const headerList = await headers();
  const key = extractApiKey(headerList.get("authorization"), headerList.get("x-api-key"));

  if (key) {
    const apiKeyAuth = await authenticateApiKey(key);
    if (!apiKeyAuth) {
      return NextResponse.json({ error: "Invalid or revoked API key" }, { status: 401 });
    }

    const [org] = await db
      .select()
      .from(organizations)
      .where(eq(organizations.id, apiKeyAuth.orgId))
      .limit(1);

    return {
      orgId: apiKeyAuth.orgId,
      userId: `api-key-${apiKeyAuth.keyId}`,
      hubId: org?.hubId ?? "",
      role: "viewer",
      ownerHubspotId: null,
    };
  }

  const session = await auth();

  if (session?.user && session.orgId) {
    // TODO: Set PostgreSQL RLS context for this request
    // await db.execute(sql`SET LOCAL app.current_org_id = ${session.orgId}`);

    return {
      orgId: session.orgId,
      userId: session.user.id!,
      hubId: session.hubId ?? "",
      role: session.role ?? "viewer",
      ownerHubspotId: null,
    };
  }

  // ── Dev-only fallback: use the actually-connected org, not just any org ──
  // This branch is unreachable in production because NODE_ENV === "production" is false.
  // Dev DBs commonly accumulate multiple orgs (a seeded placeholder plus whatever
  // real HubSpot portal was connected during testing). Picking "the first row" by
  // insertion order silently pins dev auth to stale seed data forever, hiding the
  // real synced dataset. Prefer the org with a currently-valid access token (i.e.
  // the one actually connected right now), then the most recently updated, and
  // only fall back to "any org" when nothing is currently connected.
  if (env.NODE_ENV !== "production") {
    const [org] = await db
      .select()
      .from(organizations)
      .orderBy(
        sql`(${organizations.tokenExpiresAt} > now()) DESC NULLS LAST`,
        desc(organizations.updatedAt)
      )
      .limit(1);
    if (org) {
      const [user] = await db
        .select()
        .from(users)
        .where(eq(users.orgId, org.id))
        .limit(1);

      return {
        orgId: org.id,
        userId: user?.id ?? "dev-user",
        hubId: org.hubId,
        role: (user?.role as TenantContext["role"]) ?? "admin",
        ownerHubspotId: user?.hubspotOwnerId ?? null,
      };
    }
  }

  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  return NextResponse.json(
    { error: "No organization connected" },
    { status: 403 }
  );
}
