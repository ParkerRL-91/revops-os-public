import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { organizations } from "@/lib/db/schema";
import type { SchemaSnapshot } from "@/types";

/** The org's current HubSpot schema snapshot, or null when none was discovered. */
export async function loadOrgSchemaSnapshot(orgId: string): Promise<SchemaSnapshot | null> {
  const [org] = await db
    .select({ schemaSnapshot: organizations.schemaSnapshot })
    .from(organizations)
    .where(eq(organizations.id, orgId));
  return (org?.schemaSnapshot as SchemaSnapshot | null | undefined) ?? null;
}
