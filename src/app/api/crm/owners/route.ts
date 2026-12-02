import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, client, schema } from "@/lib/db";
import { eq, sql } from "drizzle-orm";
import { decrypt } from "@/lib/crypto";
import { HubSpotClient } from "@/lib/hubspot/client";
import { ownersCacheKey } from "./owners-cache-key";

export { ownersCacheKey };

/**
 * GET /api/crm/owners
 *
 * Returns the HubSpot owner list (cached in app_config, keyed per-org via
 * ownersCacheKey). If cache is empty or stale (> 1 hour), re-fetches from
 * HubSpot and caches. Falls back to scanning crm_objects for owner names if
 * HubSpot API fails.
 */

const CACHE_MAX_AGE_MS = 60 * 60 * 1000; // 1 hour

export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const cacheKey = ownersCacheKey(ctx.orgId);

  try {
    // 1. Check cache (with staleness check)
    const row = await db.query.appConfig.findFirst({
      where: eq(schema.appConfig.key, cacheKey),
    });

    if (row?.value) {
      const parsed = JSON.parse(row.value);
      const age = row.updatedAt
        ? Date.now() - new Date(row.updatedAt).getTime()
        : Infinity;

      if (Array.isArray(parsed.owners) && parsed.owners.length > 0 && age < CACHE_MAX_AGE_MS) {
        return NextResponse.json({ owners: parsed.owners });
      }
    }

    // 2. Cache miss or stale — fetch live from HubSpot
    const [org] = await db
      .select()
      .from(schema.organizations)
      .where(eq(schema.organizations.id, ctx.orgId))
      .limit(1);
    if (!org?.accessTokenEncrypted) {
      // No HubSpot credentials — try DB fallback
      const fallbackOwners = await buildOwnersFromCrmObjects();
      if (fallbackOwners.length > 0) {
        return NextResponse.json({ owners: fallbackOwners });
      }
      return NextResponse.json({ owners: [] });
    }

    try {
      const accessToken = decrypt(org.accessTokenEncrypted);
      const hsClient = new HubSpotClient(accessToken);

      const response = await hsClient.getOwners();
      const owners = (response.results ?? []).map((o) => ({
        id: String(o.id),
        firstName: o.firstName ?? "",
        lastName: o.lastName ?? "",
        email: o.email ?? "",
      }));

      // Cache for next time
      if (owners.length > 0) {
        const value = JSON.stringify({ owners });
        await db
          .insert(schema.appConfig)
          .values({ key: cacheKey, value, updatedAt: new Date() })
          .onConflictDoUpdate({
            target: schema.appConfig.key,
            set: { value, updatedAt: sql`now()` },
          });
      }

      return NextResponse.json({ owners });
    } catch (hsError) {
      // HubSpot API failed — return stale cache if available
      if (row?.value) {
        const parsed = JSON.parse(row.value);
        if (Array.isArray(parsed.owners) && parsed.owners.length > 0) {
          return NextResponse.json({ owners: parsed.owners });
        }
      }

      // Last resort: build from crm_objects
      const fallbackOwners = await buildOwnersFromCrmObjects();
      if (fallbackOwners.length > 0) {
        return NextResponse.json({ owners: fallbackOwners });
      }

      throw hsError;
    }
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to fetch owners";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

/**
 * Build a minimal owner map from crm_objects data.
 * Scans contacts for unique hubspot_owner_id values and attempts to
 * extract first/last name from associated owner data stored in properties.
 * This is a fallback when HubSpot API is unreachable.
 */
async function buildOwnersFromCrmObjects(): Promise<
  Array<{ id: string; firstName: string; lastName: string; email: string }>
> {
  try {
    const result = await client.unsafe(
      `SELECT DISTINCT
        properties->>'hubspot_owner_id' as owner_id
      FROM crm_objects
      WHERE object_type IN ('deals', 'contacts')
        AND properties->>'hubspot_owner_id' IS NOT NULL
        AND properties->>'hubspot_owner_id' != ''
      LIMIT 100`
    );

    const ownerIds = [...new Set(
      result
        .map((r: Record<string, string>) => r.owner_id)
        .filter(Boolean)
    )];

    // We can't get names from crm_objects alone — just return IDs as placeholders.
    // The real fix is ensuring sync runs and populates the cache.
    return ownerIds.map((id) => ({
      id: String(id),
      firstName: "",
      lastName: "",
      email: "",
    }));
  } catch {
    return [];
  }
}
