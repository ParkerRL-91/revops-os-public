/**
 * Client-safe HubSpot deep-link helpers.
 *
 * HubSpot record URLs need the org's portal ID (hubId), not the record's own
 * ID: https://app.hubspot.com/contacts/{portalHubId}/deal/{dealHubspotId}.
 * Several surfaces have independently gotten this wrong by using the deal ID
 * as the portal ID, so link builders should go through this module.
 *
 * The portal ID comes from GET /api/org and is cached module-level across
 * component mounts. Callers should hide the link while hubId is null rather
 * than render a broken URL.
 */

let cachedHubId: string | null | undefined;

export async function fetchHubId(): Promise<string | null> {
  if (cachedHubId !== undefined) return cachedHubId;
  try {
    const r = await fetch("/api/org");
    const d = r.ok ? await r.json() : null;
    cachedHubId = d?.hubId ? String(d.hubId) : null;
  } catch {
    cachedHubId = null;
  }
  return cachedHubId;
}

export function hubspotDealUrl(hubId: string, dealHubspotId: string): string {
  return `https://app.hubspot.com/contacts/${hubId}/deal/${dealHubspotId}`;
}
