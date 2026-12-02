/**
 * Prerequisite state composer
 *
 * Pure aggregation from raw DB reads into the shape the setup-guidance layer
 * consumes. Kept free of drizzle/`db` so it is unit-testable per the project's
 * "transformers require tests" rule; the route (`/api/setup/prerequisites`)
 * does the org-scoped reads and hands the raw values here.
 */

export interface PrerequisiteState {
  /** True when the org can sync: an unexpired access token, or a refresh token the sync route can renew it with. */
  hubspotConnected: boolean;
  /** The connected HubSpot portal (hub) ID, or null when none is stored. */
  hubspotPortalId: string | null;
  /** ISO timestamp of the most recent completed sync across all object types, or null if never synced. */
  lastSyncAt: string | null;
  /** Per-object-type synced row counts (e.g. { deals: 1200, companies: 340, contacts: 15000 }). */
  objectCounts: Record<string, number>;
  /** True when at least one quota row exists for the org. */
  quotasConfigured: boolean;
  /** True when at least one forecast scenario exists for the org. */
  scenariosExist: boolean;
}

export interface PrerequisiteInputs {
  /** The org's token expiry, or null when no token is stored. */
  tokenExpiresAt: Date | null;
  /** True when a refresh token is stored; `POST /api/sync` renews expired access tokens with it. */
  hasRefreshToken?: boolean;
  /** The org's stored HubSpot hub ID. */
  hubId?: string | null;
  /** Sync cursor rows for the org — only `lastSyncCompleted` is read. */
  syncCursors: { lastSyncCompleted: Date | null }[];
  /** Per-object-type counts as read from `crm_objects`, grouped by `object_type`. */
  objectCounts: { objectType: string; count: number }[];
  /** Number of quota rows for the org. */
  quotaCount: number;
  /** Number of forecast scenario rows for the org. */
  scenarioCount: number;
  /** Reference "now" for token-expiry comparison; defaults to the current time. */
  now?: Date;
}

/**
 * Compose the prerequisite state from raw, already-org-scoped DB reads.
 * HubSpot access tokens expire after 30 minutes, so an expired token still
 * counts as connected while a refresh token is stored.
 */
export function composePrerequisites(inputs: PrerequisiteInputs): PrerequisiteState {
  const now = inputs.now ?? new Date();

  const accessTokenLive =
    inputs.tokenExpiresAt !== null && inputs.tokenExpiresAt.getTime() > now.getTime();
  const hubspotConnected = accessTokenLive || inputs.hasRefreshToken === true;

  const lastSyncCompleted = inputs.syncCursors.reduce<Date | null>((latest, c) => {
    if (!c.lastSyncCompleted) return latest;
    if (!latest || c.lastSyncCompleted.getTime() > latest.getTime()) return c.lastSyncCompleted;
    return latest;
  }, null);

  const objectCounts: Record<string, number> = {};
  for (const row of inputs.objectCounts) {
    objectCounts[row.objectType] = Number(row.count) || 0;
  }

  return {
    hubspotConnected,
    hubspotPortalId: hubspotConnected ? (inputs.hubId ?? null) : null,
    lastSyncAt: lastSyncCompleted ? lastSyncCompleted.toISOString() : null,
    objectCounts,
    quotasConfigured: inputs.quotaCount > 0,
    scenariosExist: inputs.scenarioCount > 0,
  };
}
