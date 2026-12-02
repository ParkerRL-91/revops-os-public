/**
 * Shared validated-write path for a config section
 *
 * Both the generic settings PUT (src/app/api/settings/section/[key]/route.ts)
 * and the revert route (.../revert/[version]/route.ts) go through this one
 * function: validate → persist → stamp schemaVersion → write an immutable
 * revision → logAuditEvent. A revert is not a special code path — it is a
 * normal validated write whose `partial` happens to be a prior revision's
 * full config, so it produces a new revision and a new audit row exactly
 * like any other settings change.
 */

import { db, schema } from "@/lib/db";
import { and, eq } from "drizzle-orm";
import { quotingProductPrices } from "@/lib/db/quoting-schema";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import {
  CONFIG_REGISTRY,
  resolveConfigSection,
  mergeConfigSectionIntoOrgConfig,
  stampSchemaVersion,
  type AnyConfigSectionDef,
  type ConfigSectionKey,
} from "./registry";
import { getNextRevisionVersion, writeConfigRevision } from "./revisions";
import { seedQuotingForOrg } from "@/lib/quoting/seed";
import type { TenantContext } from "@/types";

export type WriteConfigSectionResult<T> =
  | { ok: true; merged: T }
  | { ok: false; fieldErrors: Record<string, string[] | undefined> };

/**
 * Validate `partial` merged over the section's current stored value, then
 * persist + stamp + record a revision + audit log. Caller is responsible
 * for the admin gate (adminOnly is per-section and both callers already
 * check it before body parsing).
 */
export async function writeValidatedConfigSection<K extends ConfigSectionKey>(params: {
  ctx: TenantContext;
  key: K;
  partial: Record<string, unknown>;
  request?: Request;
}): Promise<WriteConfigSectionResult<unknown>> {
  const { ctx, key, partial, request } = params;
  const def: AnyConfigSectionDef = CONFIG_REGISTRY[key];

  const org = await db.query.organizations.findFirst({
    where: eq(schema.organizations.id, ctx.orgId),
  });

  const orgConfig = (org?.orgConfig as Record<string, unknown>) ?? {};
  const currentRaw = def.sectionStorage === "flat" ? orgConfig : orgConfig[key];
  const current = resolveConfigSection(def, currentRaw);

  const candidate = { ...current, ...partial };
  const parsed = def.schema.safeParse(candidate);
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors };
  }

  const merged = parsed.data;
  // The price book switch changes only while no entry is active, so every price change goes through
  // an entry's impact preview.
  if (key === "modules" && priceBookSwitchFlipped(current, merged) && (await hasActivePriceBookEntry(ctx.orgId))) {
    return {
      ok: false,
      fieldErrors: {
        quotingPriceBook: ["Deactivate every price book entry before turning the price book switch on or off, so each price change is previewed first."],
      },
    };
  }
  // Seed before persisting so a failed seed throws with Quoting still off, rather than
  // leaving it on with no content and no further false->true transition to retry on. The seed
  // commits in its own transaction, so a config write that fails afterwards leaves seeded rows
  // with Quoting off; the seed is idempotent, so the retry adds none (seed-before-config-write.db.test.ts).
  if (key === "modules" && quotingTurnedOn(current, merged)) {
    await seedQuotingForOrg(ctx.orgId);
  }

  const nextOrgConfig = stampSchemaVersion(mergeConfigSectionIntoOrgConfig(orgConfig, key, merged));

  await db
    .update(schema.organizations)
    .set({ orgConfig: nextOrgConfig, updatedAt: new Date() })
    .where(eq(schema.organizations.id, ctx.orgId));

  const version = await getNextRevisionVersion(ctx.orgId, key);
  await writeConfigRevision({
    orgId: ctx.orgId,
    key,
    config: merged,
    version,
    actorUserId: ctx.userId,
  });

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS.SETTINGS_UPDATE,
    entityType: def.auditEntityType ?? key,
    entityId: ctx.orgId,
    changes: {
      [key]: { before: current, after: merged },
    },
    request,
  });

  return { ok: true, merged };
}

function quotingTurnedOn(before: unknown, after: unknown): boolean {
  const on = (v: unknown) => (v as { enabled?: { quoting?: boolean } } | null)?.enabled?.quoting === true;
  return !on(before) && on(after);
}

function priceBookSwitchFlipped(current: unknown, next: unknown): boolean {
  const before = Boolean((current as { quotingPriceBook?: boolean } | null)?.quotingPriceBook);
  const after = Boolean((next as { quotingPriceBook?: boolean } | null)?.quotingPriceBook);
  return before !== after;
}

async function hasActivePriceBookEntry(orgId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: quotingProductPrices.id })
    .from(quotingProductPrices)
    .where(and(eq(quotingProductPrices.orgId, orgId), eq(quotingProductPrices.active, true)))
    .limit(1);
  return Boolean(row);
}
