import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client, db } from "@/lib/db";
import { appConfig, organizations } from "@/lib/db/schema";
import { eq, sql } from "drizzle-orm";
import { decrypt, encrypt } from "@/lib/crypto";
import { HubSpotClient, HubSpotAuthError } from "@/lib/hubspot/client";

export interface SchemaProperty {
  name: string;
  label: string;
  type: "string" | "number" | "date" | "enumeration" | "boolean";
}

export interface CrmSchema {
  objectTypes: string[];
  properties: Record<string, SchemaProperty[]>;
}

/** Cache TTL for HubSpot schema in milliseconds (24 hours) */
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

/** Map a HubSpot property type string to our SchemaProperty type. */
function mapHubSpotType(hsType: string): SchemaProperty["type"] {
  switch (hsType) {
    case "number":
      return "number";
    case "date":
    case "datetime":
      return "date";
    case "enumeration":
      return "enumeration";
    case "bool":
      return "boolean";
    default:
      // string, phone_number, html, text, json, etc.
      return "string";
  }
}

/**
 * Auto-generate a human-readable label from a property name.
 * "hs_recurring_billing_period" → "Recurring Billing Period"
 */
function autoLabel(name: string): string {
  return name
    .replace(/^hs_/, "")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Infer a property type from its name (fallback when HubSpot API unavailable).
 */
function inferType(name: string): SchemaProperty["type"] {
  if (name.includes("date") || name.includes("_at")) return "date";
  if (
    name.includes("amount") ||
    name.includes("revenue") ||
    name.includes("price") ||
    name.includes("quantity") ||
    name.includes("days") ||
    name.includes("number")
  )
    return "number";
  if (name.includes("is_") || name.includes("has_")) return "boolean";
  if (
    name.includes("stage") ||
    name.includes("pipeline") ||
    name.includes("status") ||
    name.includes("owner") ||
    name.includes("currency") ||
    name.includes("source") ||
    name.includes("category") ||
    name.includes("priority")
  )
    return "enumeration";
  return "string";
}

/**
 * GET /api/schema
 *
 * Returns the full CRM schema for all object types.
 *
 * Priority:
 *   1. Recent cache in app_config (< 24 hours old)
 *   2. HubSpot Properties API — returns ALL 100+ properties per object
 *   3. DB JSONB key scan — returns only properties currently in crm_objects
 */
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  // 1. Check cache
  try {
    const cacheRow = await db.query.appConfig.findFirst({
      where: eq(appConfig.key, "crm_schema_cache"),
    });
    if (cacheRow?.value) {
      const cached = JSON.parse(cacheRow.value) as {
        schema: CrmSchema;
        cachedAt: number;
      };
      if (Date.now() - cached.cachedAt < CACHE_TTL_MS) {
        return NextResponse.json(cached.schema);
      }
    }
  } catch {
    // Cache miss — continue
  }

  const objectTypes = ["deals", "contacts", "companies", "tickets", "line_items"];

  // 2. Try HubSpot Properties API
  try {
    const [org] = await db.select().from(organizations).limit(1);
    if (org?.accessTokenEncrypted) {
      let accessToken: string;
      try {
        accessToken = decrypt(org.accessTokenEncrypted);
      } catch {
        throw new Error("Failed to decrypt access token");
      }

      // Probe token validity with a quick test call; refresh if expired
      let hsClient = new HubSpotClient(accessToken);
      try {
        await hsClient.getProperties("deals"); // fast probe
      } catch (probeErr) {
        if (probeErr instanceof HubSpotAuthError && org.refreshTokenEncrypted) {
          // Token expired — refresh before fetching all object types
          const refreshToken = decrypt(org.refreshTokenEncrypted);
          const newTokens = await HubSpotClient.refreshToken(refreshToken);
          hsClient = new HubSpotClient(newTokens.access_token);
          // Persist refreshed token
          await db
            .update(organizations)
            .set({ accessTokenEncrypted: encrypt(newTokens.access_token) })
            .where(eq(organizations.id, org.id));
        } else {
          throw probeErr; // non-auth error → fall through to DB scan
        }
      }

      const properties: Record<string, SchemaProperty[]> = {};

      for (const objectType of objectTypes) {
        try {
          const result = await hsClient.getProperties(objectType);
          properties[objectType] = result.results
            .filter(
              (p) =>
                !p.name.startsWith("hs_calculated_") &&
                p.fieldType !== "calculation_equation"
            )
            .map((p) => ({
              name: p.name,
              label: p.label || autoLabel(p.name),
              type: mapHubSpotType(p.type),
            }))
            .sort((a, b) => a.label.localeCompare(b.label));
        } catch {
          properties[objectType] = [];
        }
      }

      // Check if we got data (at least deals should have 50+ props)
      const dealCount = properties["deals"]?.length ?? 0;
      if (dealCount > 10) {
        const schema: CrmSchema = { objectTypes, properties };

        // Cache the result
        try {
          const cacheValue = JSON.stringify({ schema, cachedAt: Date.now() });
          await db
            .insert(appConfig)
            .values({ key: "crm_schema_cache", value: cacheValue, updatedAt: new Date() })
            .onConflictDoUpdate({
              target: appConfig.key,
              set: { value: cacheValue, updatedAt: sql`now()` },
            });
        } catch {
          // Cache write failure is non-fatal
        }

        return NextResponse.json(schema);
      }
    }
  } catch (err) {
    console.warn("Schema API: HubSpot Properties API failed, falling back to DB scan:", err instanceof Error ? err.message : err);
  }

  // 3. Fallback: scan DB JSONB keys
  try {
    const properties: Record<string, SchemaProperty[]> = {};

    for (const objectType of objectTypes) {
      const rows = await client.unsafe(
        `SELECT DISTINCT k AS key
         FROM crm_objects, jsonb_object_keys(properties) AS k
         WHERE org_id = $1 AND object_type = $2
         ORDER BY k`,
        [ctx.orgId, objectType]
      );

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      properties[objectType] = rows.map((row: any) => ({
        name: String(row.key),
        label: autoLabel(String(row.key)),
        type: inferType(String(row.key)),
      }));
    }

    const schema: CrmSchema = { objectTypes, properties };
    return NextResponse.json(schema);
  } catch (err) {
    console.error("Schema API error:", err);
    return NextResponse.json(
      { error: "Failed to load schema" },
      { status: 500 }
    );
  }
}
