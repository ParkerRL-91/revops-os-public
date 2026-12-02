import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db } from "@/lib/db";
import { crmObjects } from "@/lib/db/schema";
import { eq, and } from "drizzle-orm";

// GET /api/forecast/available-fields — introspect CRM objects to list available fields
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  try {
    const objectTypes = ["deals", "line_items", "companies"];
    const result: Record<string, string[]> = {};

    for (const objType of objectTypes) {
      // Sample up to 20 objects and extract all JSONB property keys
      const sampleRows = await db
        .select({ properties: crmObjects.properties })
        .from(crmObjects)
        .where(
          and(
            eq(crmObjects.orgId, ctx.orgId),
            eq(crmObjects.objectType, objType)
          )
        )
        .limit(20);

      const allKeys = new Set<string>();
      for (const row of sampleRows) {
        if (row.properties && typeof row.properties === "object") {
          for (const key of Object.keys(row.properties as Record<string, unknown>)) {
            allKeys.add(key);
          }
        }
      }

      result[objType] = Array.from(allKeys).sort();
    }

    return NextResponse.json({ fields: result });
  } catch (e) {
    console.error("Failed to fetch available fields:", e);
    return NextResponse.json({ error: "Failed to fetch available fields" }, { status: 500 });
  }
}
