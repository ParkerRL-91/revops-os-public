import { HubSpotClient, HubSpotApiError } from "@/lib/hubspot/client";
import type { HubSpotObject } from "@/lib/hubspot/client";
import { db, client, schema } from "@/lib/db";
import { appConfig } from "@/lib/db/schema";
import { eq, and, sql } from "drizzle-orm";
import { decrypt, encrypt } from "@/lib/crypto";
import { capturePipelineSnapshot } from "./snapshot-job";
import { loadSyncedProperties, needsFullRefetch, saveSyncedProperties } from "./property-set";

const SYNC_OBJECT_TYPES = [
  "deals",
  "contacts",
  "companies",
  "tickets",
  "line_items",
  "products",
  "quotes",
  "notes",
  "calls",
  "meetings",
  "tasks",
  "feedback_submissions",
] as const;
export type SyncObjectType = (typeof SYNC_OBJECT_TYPES)[number];

export { SYNC_OBJECT_TYPES };

/** Default properties to fetch per HubSpot object type. */
const DEFAULT_OBJECT_PROPERTIES: Record<SyncObjectType, string[]> = {
  deals: [
    "dealname",
    "amount",
    "dealstage",
    "pipeline",
    "closedate",
    "createdate",
    "hubspot_owner_id",
    "hs_forecast_category",
    "hs_deal_stage_probability",
    "days_to_close",
    "deal_currency_code",
    "amount_in_home_currency",
    "hs_exchange_rate",
    "hs_closed_amount_in_home_currency",
    "hs_arr",
    "hs_mrr",
    "hs_recurring_billing_start_date",
    "hs_is_closed_won",
    "hs_is_closed",
    "hs_deal_type",
    "hs_next_step",
    "description",
    "hs_object_id",
    // Campaign attribution
    "hs_analytics_source",
    "hs_analytics_source_data_1",
    "hs_analytics_source_data_2",
    "hs_campaign",
    "num_associated_contacts",
  ],
  contacts: [
    "firstname",
    "lastname",
    "email",
    "jobtitle",
    "lifecyclestage",
    "hs_lead_status",
    "createdate",
    "hubspot_owner_id",
    "company",
    "phone",
    "hs_object_id",
    // Original source attribution
    "hs_analytics_source",
    "hs_analytics_source_data_1",
    "hs_analytics_source_data_2",
    "hs_analytics_first_url",
    "hs_analytics_last_url",
    "hs_analytics_num_page_views",
    "hs_analytics_num_visits",
    // Latest source (most recent touch)
    "hs_latest_source",
    "hs_latest_source_data_1",
    "hs_latest_source_data_2",
    // Email engagement
    "hs_email_last_open_date",
    "hs_email_last_click_date",
    // Conversion
    "first_conversion_event_name",
    "first_conversion_date",
    // Converting campaigns (first/last touch)
    "hs_analytics_first_touch_converting_campaign",
    "hs_analytics_last_touch_converting_campaign",
    // Last meeting booked attribution
    "engagements_last_meeting_booked_campaign",
    "engagements_last_meeting_booked_medium",
    "engagements_last_meeting_booked_source",
  ],
  companies: [
    "name",
    "domain",
    "industry",
    "annualrevenue",
    "numberofemployees",
    "hubspot_owner_id",
    "createdate",
    "hs_object_id",
  ],
  tickets: [
    "subject",
    "content",
    "hs_pipeline",
    "hs_pipeline_stage",
    "hs_ticket_priority",
    "createdate",
    "hubspot_owner_id",
    "hs_object_id",
  ],
  line_items: [
    "name",
    "quantity",
    "price",
    "amount",
    "hs_product_id",
    "hs_recurring_billing_period",
    "hs_recurring_billing_start_date",
    "hs_term_in_months",
    "discount",
    "hs_discount_percentage",
    "hs_sku",
    "description",
    "createdate",
    "hs_object_id",
  ],
  products: [
    "name",
    "price",
    "hs_sku",
    "description",
    "hs_recurring_billing_period",
    "createdate",
    "hs_cost_of_goods_sold",
    "hs_object_id",
  ],
  quotes: [
    "hs_title",
    "hs_status",
    "hs_expiration_date",
    "hs_quote_amount",
    "hs_quote_link",
    "hs_public_url_key",
    "hubspot_owner_id",
    "createdate",
    "hs_object_id",
  ],
  notes: [
    "hs_note_body",
    "hs_timestamp",
    "hubspot_owner_id",
    "hs_object_id",
  ],
  calls: [
    "hs_call_title",
    "hs_call_body",
    "hs_call_direction",
    "hs_call_disposition",
    "hs_call_duration",
    "hs_call_from_number",
    "hs_call_to_number",
    "hs_call_status",
    "hs_timestamp",
    "hubspot_owner_id",
    "hs_object_id",
  ],
  meetings: [
    "hs_meeting_title",
    "hs_meeting_body",
    "hs_meeting_start_time",
    "hs_meeting_end_time",
    "hs_meeting_outcome",
    "hs_timestamp",
    "hubspot_owner_id",
    "hs_object_id",
  ],
  tasks: [
    "hs_task_subject",
    "hs_task_body",
    "hs_task_priority",
    "hs_task_status",
    "hs_task_type",
    "hs_timestamp",
    "hubspot_owner_id",
    "hs_object_id",
  ],
  feedback_submissions: [
    "hs_survey_name",
    "hs_submission_name",
    "hs_response",
    "hs_submission_timestamp",
    "hs_object_id",
  ],
};

/** Size of upsert batches sent to the database. */
const DB_BATCH_SIZE = 100;

// ---------------------------------------------------------------------------
// Org-level sync lock
// ---------------------------------------------------------------------------

/**
 * Postgres advisory lock keyed by org ID, used to serialize `syncAll` runs
 * for the same org. Cron and manually-triggered syncs both call `syncAll`,
 * so without this lock two concurrent runs race on the same `sync_cursors`
 * and `crm_objects` rows and can roll `lastModifiedCursor` backward.
 *
 * `pg_try_advisory_lock` is session-scoped, but `postgres-js` checks out a
 * connection per query by default, so we must hold the SAME connection for
 * both the lock and unlock call — hence the `client.reserve()` session below.
 */
async function acquireSyncLock(
  orgId: string,
): Promise<{ acquired: boolean; release: () => Promise<void> }> {
  const reserved = await client.reserve();
  const [row] = await reserved.unsafe(
    `SELECT pg_try_advisory_lock(hashtext($1)) AS locked`,
    [orgId],
  );
  const acquired = Boolean(row?.locked);

  if (!acquired) {
    reserved.release();
    return { acquired: false, release: async () => {} };
  }

  return {
    acquired: true,
    release: async () => {
      try {
        await reserved.unsafe(`SELECT pg_advisory_unlock(hashtext($1))`, [orgId]);
      } finally {
        reserved.release();
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Cursor helpers
// ---------------------------------------------------------------------------

/**
 * Detect a HubSpot 403 caused by a missing OAuth scope (e.g. the connected
 * app doesn't have the tickets/campaigns scope), as opposed to a revoked or
 * expired token. HubSpotApiError carries the real status code, but not a
 * parsed `category` — the category still lives in the raw response body
 * text embedded in `message`, so we match on that rather than inventing a
 * new error shape. Mirrors the check `syncCampaigns` already uses for
 * Marketing Hub scope gaps.
 */
function isMissingScopeError(err: unknown): boolean {
  if (err instanceof HubSpotApiError) {
    return err.status === 403 && err.message.includes("MISSING_SCOPES");
  }
  return err instanceof Error && err.message.includes("MISSING_SCOPES");
}

/**
 * Get or create a sync_cursors row for the given org + object type.
 */
async function getOrCreateCursor(orgId: string, objectType: string) {
  const existing = await db.query.syncCursors.findFirst({
    where: and(
      eq(schema.syncCursors.orgId, orgId),
      eq(schema.syncCursors.objectType, objectType),
    ),
  });

  if (existing) return existing;

  const [created] = await db
    .insert(schema.syncCursors)
    .values({
      orgId,
      objectType,
      status: "idle",
      recordCount: 0,
    })
    .returning();

  return created;
}

/** Mark cursor as "syncing" and record the sync start time. */
async function markSyncing(cursorId: string) {
  await db
    .update(schema.syncCursors)
    .set({
      status: "syncing",
      lastSyncStarted: new Date(),
      errorMessage: null,
    })
    .where(eq(schema.syncCursors.id, cursorId));
}

/** Mark cursor as completed with record count and timestamps. */
async function markCompleted(
  cursorId: string,
  recordCount: number,
  latestModified: Date | null,
) {
  await db
    .update(schema.syncCursors)
    .set({
      status: "idle",
      lastSyncCompleted: new Date(),
      recordCount,
      ...(latestModified ? { lastModifiedCursor: latestModified } : {}),
    })
    .where(eq(schema.syncCursors.id, cursorId));
}

/** Mark cursor as errored. */
async function markError(cursorId: string, message: string) {
  await db
    .update(schema.syncCursors)
    .set({
      status: "error",
      errorMessage: message.slice(0, 2000),
    })
    .where(eq(schema.syncCursors.id, cursorId));
}

// ---------------------------------------------------------------------------
// Database upsert
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Change detection helpers
// ---------------------------------------------------------------------------

/**
 * Detect property changes between old and new records and insert history rows.
 *
 * Takes a db handle (a transaction or the top-level `db`) so history writes
 * participate in the same transaction as the upsert that triggered them.
 */
async function detectChanges(
  dbHandle: Pick<typeof db, "insert">,
  orgId: string,
  objectType: string,
  hubspotId: string,
  oldProps: Record<string, unknown>,
  newProps: Record<string, unknown>,
) {
  const now = new Date();

  // Deal stage change tracking
  if (objectType === "deals") {
    const oldStage = oldProps.dealstage as string | undefined;
    const newStage = newProps.dealstage as string | undefined;

    if (newStage && oldStage !== newStage) {
      await dbHandle.insert(schema.dealStageHistory).values({
        orgId,
        dealHubspotId: hubspotId,
        pipelineId: (newProps.pipeline as string) || "default",
        fromStageId: oldStage ?? null,
        fromStageLabel: oldStage ?? null,
        toStageId: newStage,
        toStageLabel: newStage,
        daysInPreviousStage: null,
        changedAt: now,
      });
    }

    // Track amount and closedate changes in propertyChangeLog
    for (const propName of ["amount", "closedate"] as const) {
      const oldVal = oldProps[propName] as string | undefined;
      const newVal = newProps[propName] as string | undefined;
      if (oldVal !== newVal) {
        await dbHandle.insert(schema.propertyChangeLog).values({
          orgId,
          objectType,
          hubspotId,
          propertyName: propName,
          oldValue: oldVal ?? null,
          newValue: newVal ?? null,
          changedAt: now,
        });
      }
    }
  }

  // Contact lifecycle stage change tracking
  if (objectType === "contacts") {
    const oldStage = oldProps.lifecyclestage as string | undefined;
    const newStage = newProps.lifecyclestage as string | undefined;

    if (newStage && oldStage !== newStage) {
      await dbHandle.insert(schema.lifecycleHistory).values({
        orgId,
        contactHubspotId: hubspotId,
        fromStage: oldStage ?? null,
        toStage: newStage,
        changedAt: now,
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Database upsert
// ---------------------------------------------------------------------------

/**
 * Upsert a batch of HubSpot objects into the crm_objects table.
 *
 * Uses individual check-then-insert/update to avoid issues with composite
 * unique index targeting in drizzle's onConflictDoUpdate.
 *
 * When updating existing records, runs change detection to populate history
 * tables (deal_stage_history, lifecycle_history, property_change_log).
 *
 * Each DB_BATCH_SIZE chunk runs inside its own transaction so a mid-chunk
 * failure rolls back that chunk's writes instead of leaving a mix of
 * updated and un-updated records. If a chunk fails, the error carries the
 * count of records successfully committed in prior chunks so the cursor's
 * error status reflects real progress instead of going silent.
 */
async function upsertBatch(
  orgId: string,
  objectType: string,
  objects: HubSpotObject[],
) {
  if (objects.length === 0) return;

  let committedCount = 0;

  for (let i = 0; i < objects.length; i += DB_BATCH_SIZE) {
    const chunk = objects.slice(i, i + DB_BATCH_SIZE);

    try {
      await db.transaction(async (tx) => {
        for (const obj of chunk) {
          const existing = await tx.query.crmObjects.findFirst({
            where: and(
              eq(schema.crmObjects.orgId, orgId),
              eq(schema.crmObjects.objectType, objectType),
              eq(schema.crmObjects.hubspotId, obj.id),
            ),
          });

          if (existing) {
            // Run change detection before overwriting properties
            const oldProps = (existing.properties ?? {}) as Record<string, unknown>;
            const newProps = (obj.properties ?? {}) as Record<string, unknown>;

            await detectChanges(tx, orgId, objectType, obj.id, oldProps, newProps);

            await tx
              .update(schema.crmObjects)
              .set({
                properties: obj.properties,
                lastModifiedAt: new Date(obj.updatedAt),
              })
              .where(eq(schema.crmObjects.id, existing.id));
          } else {
            await tx.insert(schema.crmObjects).values({
              orgId,
              objectType,
              hubspotId: obj.id,
              properties: obj.properties,
              lastModifiedAt: new Date(obj.updatedAt),
            });
          }
        }
      });

      committedCount += chunk.length;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown upsert error";
      throw new Error(
        `${message} (${committedCount} of ${objects.length} records committed before this batch failed)`,
      );
    }
  }
}

// ---------------------------------------------------------------------------
// HubSpot fetching
// ---------------------------------------------------------------------------

/**
 * Fetch all pages of a given object type from HubSpot.
 *
 * When `sinceDate` is provided, uses the HubSpot search API with a
 * `hs_lastmodifieddate` filter so only recently-changed records are returned
 * (incremental sync).  Otherwise fetches everything (full sync).
 */
/**
 * Get the sync properties for an object type, checking for org-level overrides.
 */
export function getSyncProperties(
  objectType: SyncObjectType,
  syncConfig?: Record<string, unknown> | null,
): string[] {
  const overrides = (syncConfig?.propertyOverrides ?? {}) as Record<string, string[]>;
  return overrides[objectType] ?? DEFAULT_OBJECT_PROPERTIES[objectType];
}

/**
 * The property HubSpot updates on every change. Contacts are the exception: they carry
 * `lastmodifieddate` and no `hs_lastmodifieddate`, and a search filtered on a property an object
 * lacks returns nothing without an error. That silently stopped every incremental contact sync
 * (538 new contacts and every contact change from July to November 2026 were missed).
 */
export function lastModifiedProperty(objectType: SyncObjectType): string {
  return objectType === "contacts" ? "lastmodifieddate" : "hs_lastmodifieddate";
}

async function fetchAllObjects(
  client: HubSpotClient,
  objectType: SyncObjectType,
  sinceDate?: Date | null,
  syncConfig?: Record<string, unknown> | null,
): Promise<HubSpotObject[]> {
  const properties = getSyncProperties(objectType, syncConfig);
  const allObjects: HubSpotObject[] = [];
  let after: string | undefined;
  const rateLimiter = new RateLimiter();

  const filterGroups = sinceDate
    ? [
        {
          filters: [
            {
              propertyName: lastModifiedProperty(objectType),
              operator: "GTE",
              value: sinceDate.getTime().toString(),
            },
          ],
        },
      ]
    : undefined;

  do {
    await rateLimiter.acquire();

    const response = await client.getObjects(objectType, {
      limit: 100,
      after,
      properties,
      filterGroups,
    });

    allObjects.push(...response.results);
    after = response.paging?.next?.after;
  } while (after);

  return allObjects;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Sync a single HubSpot object type for an organization.
 *
 * 1. Creates / retrieves the sync cursor
 * 2. Marks cursor as "syncing"
 * 3. Fetches objects from HubSpot (incremental when a previous cursor exists)
 * 4. Upserts them into crm_objects
 * 5. Updates the cursor with completion status and record count
 */
export async function syncObjectType(
  orgId: string,
  objectType: SyncObjectType,
  accessToken: string,
  syncConfig?: Record<string, unknown> | null,
): Promise<{ recordCount: number; error?: string; reason?: string }> {
  const cursor = await getOrCreateCursor(orgId, objectType);
  await markSyncing(cursor.id);

  try {
    const client = new HubSpotClient(accessToken);

    // Incremental: only fetch records modified after the last successful cursor — unless the
    // requested properties gained one since the last sync, which unchanged records would never get.
    const properties = getSyncProperties(objectType, syncConfig);
    const refetchAll = needsFullRefetch(await loadSyncedProperties(orgId, objectType), properties);
    const sinceDate = refetchAll ? null : cursor.lastModifiedCursor ?? null;

    const objects = await fetchAllObjects(client, objectType, sinceDate, syncConfig);

    // Upsert into the database
    await upsertBatch(orgId, objectType, objects);

    // Determine the latest updatedAt across all fetched objects for the next cursor
    let latestModified: Date | null = null;
    for (const obj of objects) {
      const d = new Date(obj.updatedAt);
      if (!latestModified || d > latestModified) {
        latestModified = d;
      }
    }

    // Count total records for this org + objectType in the DB
    const countResult = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(schema.crmObjects)
      .where(
        and(
          eq(schema.crmObjects.orgId, orgId),
          eq(schema.crmObjects.objectType, objectType),
        ),
      );

    const totalCount = countResult[0]?.count ?? objects.length;

    await markCompleted(cursor.id, totalCount, latestModified);
    await saveSyncedProperties(orgId, objectType, properties);

    return { recordCount: totalCount };
  } catch (err) {
    // A missing OAuth scope (e.g. the connected app lacks the tickets scope)
    // isn't a sync failure — it's an environment fact the org can't fix by
    // retrying. Record it on the cursor with a clear, non-alarming message
    // and skip the object type instead of failing the whole run, mirroring
    // how syncCampaigns treats a missing Marketing Hub scope.
    if (isMissingScopeError(err)) {
      const message = `Skipped — your HubSpot app is missing the required scope for ${objectType}.`;
      await markError(cursor.id, message);
      return { recordCount: 0, reason: "insufficient_scope" };
    }
    const message =
      err instanceof Error ? err.message : "Unknown sync error";
    await markError(cursor.id, message);
    return { recordCount: 0, error: message };
  }
}

/**
 * Sync pipeline metadata from HubSpot into the appConfig table.
 * Falls back to the properties API if the pipelines endpoint requires scopes we don't have.
 */
export async function syncPipelineMetadata(
  accessToken: string,
  _orgId: string,
): Promise<void> {
  const hsClient = new HubSpotClient(accessToken);

  try {
    const [dealPipelines, ticketPipelines] = await Promise.all([
      hsClient.getPipelines("deals"),
      hsClient.getPipelines("tickets"),
    ]);
    const allPipelines = [...dealPipelines.results, ...ticketPipelines.results];
    const value = JSON.stringify({
      pipelines: allPipelines.map((p) => ({
        id: p.id,
        label: p.label,
        stages: p.stages.map((s) => ({ id: s.id, label: s.label })),
      })),
    });
    await db
      .insert(appConfig)
      .values({ key: "hubspot_pipelines", value, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: appConfig.key,
        set: { value, updatedAt: new Date() },
      });
  } catch {
    // Fallback: get pipeline/stage labels from the deal properties schema
    try {
      const propsResult = await hsClient.getProperties("deals");
      const props = propsResult.results ?? propsResult;
      const pipelineProp = (props as { name: string; options?: { value: string; label: string }[] }[]).find((p) => p.name === "pipeline");
      const stageProp = (props as { name: string; options?: { value: string; label: string }[] }[]).find((p) => p.name === "dealstage");
      const pipelines = (pipelineProp?.options ?? []).map(
        (o: { value: string; label: string }) => ({
          id: o.value,
          label: o.label,
          stages: [] as { id: string; label: string }[],
        })
      );
      const stages = (stageProp?.options ?? []).map(
        (o: { value: string; label: string }) => ({ id: o.value, label: o.label })
      );
      if (pipelines.length > 0) {
        pipelines[0].stages = stages;
      } else if (stages.length > 0) {
        pipelines.push({ id: "default", label: "Sales Pipeline", stages });
      }
      const value = JSON.stringify({ pipelines });
      await db
        .insert(appConfig)
        .values({ key: "hubspot_pipelines", value, updatedAt: new Date() })
        .onConflictDoUpdate({
          target: appConfig.key,
          set: { value, updatedAt: new Date() },
        });
    } catch {
      // Silently fail — pipeline labels won't be available but IDs still work
    }
  }
}

/**
 * Sync HubSpot owner data into the appConfig table.
 * Owners are stored as JSON under key "hubspot_owners" for fast lookups.
 */
export async function syncOwners(accessToken: string): Promise<void> {
  const hsClient = new HubSpotClient(accessToken);

  try {
    const response = await hsClient.getOwners();
    const owners = response.results.map((o) => ({
      id: o.id,
      email: o.email,
      firstName: o.firstName,
      lastName: o.lastName,
    }));

    const value = JSON.stringify({ owners });
    await db
      .insert(appConfig)
      .values({ key: "hubspot_owners", value, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: appConfig.key,
        set: { value, updatedAt: new Date() },
      });
  } catch {
    // Non-fatal — owner labels won't be available but IDs still work
  }
}

/**
 * Association pairs to sync from HubSpot.
 * Each pair requires the "from" object's IDs to be in the local DB first.
 */
const ASSOCIATION_PAIRS: { from: string; to: string }[] = [
  { from: "deals", to: "line_items" },  // rev-rec: line items have no native deal ID property
  { from: "deals", to: "contacts" },    // multi-touch attribution
  { from: "deals", to: "companies" },   // deal enrichment with company data
  { from: "companies", to: "contacts" }, // company contact lists
  // Activity associations — top deals/accounts by activity count
  { from: "deals", to: "calls" },
  { from: "deals", to: "meetings" },
  { from: "deals", to: "notes" },
  { from: "deals", to: "tasks" },
  { from: "companies", to: "calls" },
  { from: "companies", to: "meetings" },
  { from: "companies", to: "notes" },
  { from: "companies", to: "tasks" },
];

/**
 * Sync all HubSpot object associations into crm_associations table,
 * then populate crm_objects.associations JSONB so the recipe engine
 * can JOIN across object types.
 *
 * Covers 12 pairs: deals→line_items/contacts/companies/calls/meetings/notes/tasks,
 * companies→contacts/calls/meetings/notes/tasks. Populates associations JSONB
 * for both FROM and TO objects so joins work in either direction.
 *
 * Association changes don't trigger webhooks or update timestamps,
 * so we do a full re-sync of all associations each time.
 *
 * Stale-delete is scoped per from/to type pair so one pair's associations
 * are not deleted when processing another pair.
 */
export async function syncAssociations(
  orgId: string,
  accessToken: string,
): Promise<{ synced: number; error?: string }> {
  const hsClient = new HubSpotClient(accessToken);
  const ASSOC_BATCH = 100;

  try {
    let totalSynced = 0;

    /**
     * Fetch IDs for a given object type already in our local DB.
     */
    async function getLocalIds(objectType: string): Promise<string[]> {
      const rows = await db
        .select({ hubspotId: schema.crmObjects.hubspotId })
        .from(schema.crmObjects)
        .where(
          and(
            eq(schema.crmObjects.orgId, orgId),
            eq(schema.crmObjects.objectType, objectType),
          ),
        );
      return rows.map((r) => r.hubspotId);
    }

    /**
     * Fetch and upsert all associations for one from/to pair,
     * then remove stale rows for that exact pair only.
     */
    async function syncPair(fromType: string, toType: string, fromIds: string[]): Promise<number> {
      if (fromIds.length === 0) return 0;

      const fetched: { fromId: string; toId: string; typeId: number | null }[] = [];

      for (let i = 0; i < fromIds.length; i += ASSOC_BATCH) {
        const chunk = fromIds.slice(i, i + ASSOC_BATCH);
        try {
          const result = await hsClient.batchGetAssociations(fromType, toType, chunk);
          for (const r of result.results) {
            const fromId = r.from.id;
            for (const to of r.to) {
              fetched.push({
                fromId,
                toId: to.toObjectId,
                typeId: to.associationTypes?.[0]?.typeId ?? null,
              });
            }
          }
        } catch {
          // If a batch fails, continue with the rest
        }
      }

      // Upsert into crm_associations
      const now = new Date();
      for (let i = 0; i < fetched.length; i += DB_BATCH_SIZE) {
        const chunk = fetched.slice(i, i + DB_BATCH_SIZE);
        for (const assoc of chunk) {
          await db
            .insert(schema.crmAssociations)
            .values({
              orgId,
              fromObjectType: fromType,
              fromObjectId: assoc.fromId,
              toObjectType: toType,
              toObjectId: assoc.toId,
              associationTypeId: assoc.typeId,
              syncedAt: now,
            })
            .onConflictDoUpdate({
              target: [
                schema.crmAssociations.orgId,
                schema.crmAssociations.fromObjectType,
                schema.crmAssociations.fromObjectId,
                schema.crmAssociations.toObjectType,
                schema.crmAssociations.toObjectId,
              ],
              set: { syncedAt: now, associationTypeId: assoc.typeId },
            });
        }
      }

      // Remove stale rows for THIS pair only
      const freshPairs = new Set(fetched.map((a) => `${a.fromId}::${a.toId}`));
      const existing = await db
        .select({
          id: schema.crmAssociations.id,
          fromObjectId: schema.crmAssociations.fromObjectId,
          toObjectId: schema.crmAssociations.toObjectId,
        })
        .from(schema.crmAssociations)
        .where(
          and(
            eq(schema.crmAssociations.orgId, orgId),
            eq(schema.crmAssociations.fromObjectType, fromType),
            eq(schema.crmAssociations.toObjectType, toType),
          ),
        );
      for (const row of existing) {
        if (!freshPairs.has(`${row.fromObjectId}::${row.toObjectId}`)) {
          await db
            .delete(schema.crmAssociations)
            .where(eq(schema.crmAssociations.id, row.id));
        }
      }

      return fetched.length;
    }

    // Sync all configured pairs
    for (const pair of ASSOCIATION_PAIRS) {
      const fromIds = await getLocalIds(pair.from);
      const count = await syncPair(pair.from, pair.to, fromIds);
      totalSynced += count;
    }

    // ---------------------------------------------------------------------------
    // Populate crm_objects.associations JSONB from crm_associations
    //
    // The recipe engine JOINs via: base.associations->'type' ? hubspot_id
    // We populate BOTH directions (from and to) so joins work regardless of
    // which object is the recipe base. E.g. base=contacts can JOIN to deals.
    // ---------------------------------------------------------------------------

    const objectTypesToUpdate = ["deals", "contacts", "companies", "line_items", "calls", "meetings", "notes", "tasks"];

    for (const objectType of objectTypesToUpdate) {
      // Outgoing associations: this object is the FROM side
      await client.unsafe(
        `UPDATE crm_objects AS obj
         SET associations = agg.assocs
         FROM (
           SELECT sub.from_object_id AS hubspot_id,
                  jsonb_object_agg(sub.to_object_type, sub.ids) AS assocs
           FROM (
             SELECT from_object_id,
                    to_object_type,
                    jsonb_agg(to_object_id ORDER BY to_object_id) AS ids
             FROM crm_associations
             WHERE org_id = $1 AND from_object_type = $2
             GROUP BY from_object_id, to_object_type
           ) sub
           GROUP BY sub.from_object_id
         ) agg
         WHERE obj.org_id = $1
           AND obj.object_type = $2
           AND obj.hubspot_id = agg.hubspot_id`,
        [orgId, objectType],
      );

      // Incoming associations: this object is the TO side — merge into existing JSONB
      await client.unsafe(
        `UPDATE crm_objects AS obj
         SET associations = COALESCE(obj.associations, '{}') || agg.assocs
         FROM (
           SELECT sub.to_object_id AS hubspot_id,
                  jsonb_object_agg(sub.from_object_type, sub.ids) AS assocs
           FROM (
             SELECT to_object_id,
                    from_object_type,
                    jsonb_agg(from_object_id ORDER BY from_object_id) AS ids
             FROM crm_associations
             WHERE org_id = $1 AND to_object_type = $2
             GROUP BY to_object_id, from_object_type
           ) sub
           GROUP BY sub.to_object_id
         ) agg
         WHERE obj.org_id = $1
           AND obj.object_type = $2
           AND obj.hubspot_id = agg.hubspot_id`,
        [orgId, objectType],
      );
    }

    // ---------------------------------------------------------------------------
    // Write sync cursor so Settings page can show last-sync timestamp + count
    // ---------------------------------------------------------------------------
    const now = new Date();
    await db
      .insert(schema.syncCursors)
      .values({
        orgId,
        objectType: "associations",
        status: "idle",
        recordCount: totalSynced,
        lastSyncCompleted: now,
      })
      .onConflictDoUpdate({
        target: [schema.syncCursors.orgId, schema.syncCursors.objectType],
        set: {
          recordCount: totalSynced,
          status: "idle",
          lastSyncCompleted: now,
          errorMessage: null,
        },
      });

    return { synced: totalSynced };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Association sync failed";
    return { synced: 0, error: message };
  }
}

/**
 * Sync HubSpot marketing campaigns from /marketing/v3/campaigns.
 *
 * Requires scope: marketing.campaigns.read (Marketing Hub Professional+).
 * Gracefully returns { synced: 0, reason: 'insufficient_scope' } if the org
 * doesn't have the required HubSpot tier — never throws.
 *
 * Campaigns are stored in crm_objects with object_type = 'campaigns'.
 * Metrics (sessions, influenced contacts) are fetched for campaigns and stored
 * under a '_metrics' key in the properties JSONB.
 */
export async function syncCampaigns(
  orgId: string,
  accessToken: string,
): Promise<{ synced: number; error?: string; reason?: string }> {
  const hsClient = new HubSpotClient(accessToken);

  try {
    // Fetch all campaigns with pagination
    const allCampaigns: {
      id: string;
      properties: Record<string, string | null | undefined>;
      updatedAt: string;
    }[] = [];

    let after: string | undefined;
    do {
      const response = await hsClient.getCampaigns({ limit: 100, after });
      allCampaigns.push(...response.results);
      after = response.paging?.next?.after;
    } while (after);

    if (allCampaigns.length === 0) {
      return { synced: 0 };
    }

    // Fetch metrics for each campaign (past 90 days)
    const today = new Date();
    const ninetyDaysAgo = new Date(today);
    ninetyDaysAgo.setDate(ninetyDaysAgo.getDate() - 90);
    const startDate = ninetyDaysAgo.toISOString().split("T")[0];
    const endDate = today.toISOString().split("T")[0];

    const METRICS_BATCH = 10; // avoid rate limiting
    for (let i = 0; i < allCampaigns.length; i += METRICS_BATCH) {
      const chunk = allCampaigns.slice(i, i + METRICS_BATCH);
      await Promise.all(
        chunk.map(async (campaign) => {
          try {
            const metrics = await hsClient.getCampaignMetrics(
              campaign.id,
              startDate,
              endDate
            );
            // Merge metrics into properties for unified storage
            campaign.properties._metrics = JSON.stringify(metrics);
          } catch {
            // Metrics may not be available for all campaigns — not fatal
          }
        })
      );
    }

    // Upsert campaigns into crm_objects
    const DB_BATCH = 100;
    let synced = 0;
    for (let i = 0; i < allCampaigns.length; i += DB_BATCH) {
      const chunk = allCampaigns.slice(i, i + DB_BATCH);
      for (const campaign of chunk) {
        const props: Record<string, string | null | undefined> = {
          ...campaign.properties,
        };
        await db
          .insert(schema.crmObjects)
          .values({
            orgId,
            objectType: "campaigns",
            hubspotId: campaign.id,
            properties: props as Record<string, unknown>,
            lastModifiedAt: new Date(campaign.updatedAt),
          })
          .onConflictDoUpdate({
            target: [
              schema.crmObjects.orgId,
              schema.crmObjects.objectType,
              schema.crmObjects.hubspotId,
            ],
            set: {
              properties: props as Record<string, unknown>,
              lastModifiedAt: new Date(campaign.updatedAt),
            },
          });
        synced++;
      }
    }

    // Write sync cursor so the settings page shows last-synced timestamp and record count
    const now = new Date();
    await db
      .insert(schema.syncCursors)
      .values({
        orgId,
        objectType: "campaigns",
        status: "idle",
        recordCount: synced,
        lastSyncCompleted: now,
      })
      .onConflictDoUpdate({
        target: [schema.syncCursors.orgId, schema.syncCursors.objectType],
        set: {
          recordCount: synced,
          status: "idle",
          lastSyncCompleted: now,
          errorMessage: null,
        },
      });

    return { synced };
  } catch (err) {
    // 403 = insufficient scope (org doesn't have Marketing Hub Professional+)
    if (err instanceof Error && err.message.includes("403")) {
      return { synced: 0, reason: "insufficient_scope" };
    }
    const message = err instanceof Error ? err.message : "Campaign sync failed";
    return { synced: 0, error: message };
  }
}

/**
 * Re-check token expiry and refresh if needed. Called between object-type
 * iterations in `syncAll` (not just once pre-flight in the API route) so a
 * short-lived token that expires partway through a long sequential run
 * (12 object types, plus associations/campaigns) doesn't cause every
 * remaining step to fail with an auth error.
 *
 * Returns the (possibly refreshed) access token to use for the next step.
 * If the token isn't expired, or there's no refresh token / refresh fails,
 * the original token is returned unchanged and the failure surfaces
 * naturally as an auth error on the next HubSpot call.
 */
async function refreshTokenIfExpired(
  orgId: string,
  accessToken: string,
  org: { refreshTokenEncrypted: string | null; tokenExpiresAt: Date | null } | undefined,
): Promise<string> {
  if (!org?.tokenExpiresAt || new Date(org.tokenExpiresAt) > new Date()) {
    return accessToken;
  }
  if (!org.refreshTokenEncrypted) {
    return accessToken;
  }

  try {
    const refreshToken = decrypt(org.refreshTokenEncrypted);
    const newTokens = await HubSpotClient.refreshToken(refreshToken);

    await db
      .update(schema.organizations)
      .set({
        accessTokenEncrypted: encrypt(newTokens.access_token),
        refreshTokenEncrypted: encrypt(newTokens.refresh_token),
        tokenExpiresAt: new Date(Date.now() + newTokens.expires_in * 1000),
        updatedAt: new Date(),
      })
      .where(eq(schema.organizations.id, orgId));

    // Keep `org` in sync so later iterations re-check against the new expiry
    // instead of refreshing again on every subsequent object type.
    org.tokenExpiresAt = new Date(Date.now() + newTokens.expires_in * 1000);
    org.refreshTokenEncrypted = encrypt(newTokens.refresh_token);

    return newTokens.access_token;
  } catch {
    // Refresh failed — fall through with the stale token; the next
    // HubSpot call will fail with its own auth error for that object type.
    return accessToken;
  }
}

/**
 * Sync all supported object types for an organization, sequentially.
 *
 * Guarded by an org-scoped Postgres advisory lock so that a cron-triggered
 * run and a manually-triggered run (or two overlapping cron invocations)
 * for the same org cannot execute concurrently. If the lock is already
 * held, returns immediately with a `skipped` entry instead of racing.
 */
export async function syncAll(
  orgId: string,
  accessToken: string,
): Promise<Record<string, { recordCount: number; error?: string; reason?: string }>> {
  const lock = await acquireSyncLock(orgId);
  if (!lock.acquired) {
    return {
      skipped: {
        recordCount: 0,
        error: `Sync already in progress for org ${orgId}`,
      },
    };
  }

  try {
    // Sync metadata (pipelines + owners) before syncing objects
    await Promise.all([
      syncPipelineMetadata(accessToken, orgId),
      syncOwners(accessToken),
    ]);

    // Load org's sync config for property overrides, plus token fields so a
    // token that expires mid-run (e.g. a short-lived ~30min token outliving
    // its TTL across 12 sequential object-type syncs) can be refreshed
    // between iterations instead of only being checked once pre-flight.
    const org = await db.query.organizations.findFirst({
      where: eq(schema.organizations.id, orgId),
      columns: {
        syncConfig: true,
        refreshTokenEncrypted: true,
        tokenExpiresAt: true,
      },
    });
    const syncConfig = (org?.syncConfig as Record<string, unknown>) ?? null;

    const results: Record<string, { recordCount: number; error?: string; reason?: string }> = {};
    for (const objectType of SYNC_OBJECT_TYPES) {
      accessToken = await refreshTokenIfExpired(orgId, accessToken, org);
      results[objectType] = await syncObjectType(orgId, objectType, accessToken, syncConfig);
    }

    // Sync associations AFTER objects are synced (need deal IDs in DB first)
    accessToken = await refreshTokenIfExpired(orgId, accessToken, org);
    const assocResult = await syncAssociations(orgId, accessToken);
    results["associations"] = {
      recordCount: assocResult.synced,
      error: assocResult.error,
    };

    // Sync marketing campaigns (non-fatal — requires Marketing Hub Professional+)
    accessToken = await refreshTokenIfExpired(orgId, accessToken, org);
    const campaignResult = await syncCampaigns(orgId, accessToken);
    results["campaigns"] = {
      recordCount: campaignResult.synced,
      error: campaignResult.error,
    };

    // Capture daily pipeline snapshot after all sync is complete
    try {
      const snapshot = await capturePipelineSnapshot(orgId);
      results["pipeline_snapshots"] = {
        recordCount: snapshot.snapshotCount,
      };
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Pipeline snapshot failed";
      results["pipeline_snapshots"] = { recordCount: 0, error: message };
    }

    // Invalidate cache for this org after sync
    try {
      const { invalidateOrgCache } = await import("@/lib/cache");
      await invalidateOrgCache(orgId);
    } catch {
      // Cache invalidation failure is non-fatal
    }

    return results;
  } finally {
    await lock.release();
  }
}

// ---------------------------------------------------------------------------
// Rate limiter
// ---------------------------------------------------------------------------

/**
 * Token-bucket rate limiter for HubSpot API calls.
 * HubSpot allows 100 requests per 10 seconds for OAuth apps.
 *
 * Instantiated per `fetchAllObjects` call (i.e. once per object type sync)
 * and consulted before each paginated request, so pagination bursts during
 * a large-portal sync are throttled proactively instead of relying solely
 * on `HubSpotClient`'s reactive 429 backoff.
 */
export class RateLimiter {
  private tokens: number;
  private maxTokens: number;
  private refillRate: number; // tokens per ms
  private lastRefill: number;

  constructor(maxRequests: number = 100, windowMs: number = 10000) {
    this.tokens = maxRequests;
    this.maxTokens = maxRequests;
    this.refillRate = maxRequests / windowMs;
    this.lastRefill = Date.now();
  }

  async acquire(): Promise<void> {
    this.refill();

    if (this.tokens < 1) {
      const waitTime = (1 - this.tokens) / this.refillRate;
      await new Promise((resolve) => setTimeout(resolve, waitTime));
      this.refill();
    }

    this.tokens--;
  }

  private refill() {
    const now = Date.now();
    const elapsed = now - this.lastRefill;
    this.tokens = Math.min(
      this.maxTokens,
      this.tokens + elapsed * this.refillRate,
    );
    this.lastRefill = now;
  }
}
