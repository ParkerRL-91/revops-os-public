/**
 * Config Revision History
 *
 * Append-only history of every write to an org's config sections, recorded
 * inside the generic settings PUT (src/app/api/settings/section/[key]/route.ts)
 * alongside `logAuditEvent`. The audit log remains the compliance record
 * (who changed what, when); `org_config_revisions` is the recovery
 * mechanism — a revert reads a prior revision's stored config and replays
 * it through the same validated PUT path, which itself writes a NEW
 * revision. Nothing here ever updates or deletes an existing revision row.
 */

import { db, schema } from "@/lib/db";
import { and, desc, eq } from "drizzle-orm";
import type { ConfigSectionKey } from "./registry";

export interface ConfigRevisionSummary {
  id: string;
  version: number;
  actorUserId: string | null;
  createdAt: Date;
}

export interface ConfigRevisionDetail extends ConfigRevisionSummary {
  config: unknown;
}

/**
 * Next version number for a section: one greater than the highest version
 * recorded so far, or 1 if this is the section's first-ever revision.
 */
export async function getNextRevisionVersion(orgId: string, key: ConfigSectionKey): Promise<number> {
  const [latest] = await db
    .select({ version: schema.orgConfigRevisions.version })
    .from(schema.orgConfigRevisions)
    .where(and(eq(schema.orgConfigRevisions.orgId, orgId), eq(schema.orgConfigRevisions.sectionKey, key)))
    .orderBy(desc(schema.orgConfigRevisions.version))
    .limit(1);

  return (latest?.version ?? 0) + 1;
}

/** Append an immutable revision row. Never updates or deletes existing rows. */
export async function writeConfigRevision(params: {
  orgId: string;
  key: ConfigSectionKey;
  config: unknown;
  version: number;
  actorUserId: string | null;
}): Promise<void> {
  await db.insert(schema.orgConfigRevisions).values({
    orgId: params.orgId,
    sectionKey: params.key,
    config: params.config,
    version: params.version,
    actorUserId: params.actorUserId,
  });
}

/** List a section's revision history, most recent first. */
export async function listConfigRevisions(
  orgId: string,
  key: ConfigSectionKey,
  limit = 50
): Promise<ConfigRevisionSummary[]> {
  const rows = await db
    .select({
      id: schema.orgConfigRevisions.id,
      version: schema.orgConfigRevisions.version,
      actorUserId: schema.orgConfigRevisions.actorUserId,
      createdAt: schema.orgConfigRevisions.createdAt,
    })
    .from(schema.orgConfigRevisions)
    .where(and(eq(schema.orgConfigRevisions.orgId, orgId), eq(schema.orgConfigRevisions.sectionKey, key)))
    .orderBy(desc(schema.orgConfigRevisions.version))
    .limit(limit);

  return rows;
}

/** Fetch one specific revision's full stored config, scoped to org + section. */
export async function getConfigRevision(
  orgId: string,
  key: ConfigSectionKey,
  version: number
): Promise<ConfigRevisionDetail | undefined> {
  const [row] = await db
    .select({
      id: schema.orgConfigRevisions.id,
      version: schema.orgConfigRevisions.version,
      actorUserId: schema.orgConfigRevisions.actorUserId,
      createdAt: schema.orgConfigRevisions.createdAt,
      config: schema.orgConfigRevisions.config,
    })
    .from(schema.orgConfigRevisions)
    .where(
      and(
        eq(schema.orgConfigRevisions.orgId, orgId),
        eq(schema.orgConfigRevisions.sectionKey, key),
        eq(schema.orgConfigRevisions.version, version)
      )
    )
    .limit(1);

  return row;
}
