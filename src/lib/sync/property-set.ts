/**
 * Which HubSpot properties each object type was last synced with.
 *
 * An incremental sync only fetches records modified since the last run, so a property added to
 * the requested list (a new default such as `jobtitle`, or a field an admin adds under sync
 * fields) would never reach records that have not changed since. When the list gains a
 * property, the next sync of that object type fetches everything once.
 */
import { client } from "@/lib/db";

const key = (orgId: string, objectType: string) => `sync_properties:${orgId}:${objectType}`;

/** True when the records must be fetched in full: nothing recorded yet, or a property was added. */
export function needsFullRefetch(previous: string[] | null, current: string[]): boolean {
  if (previous === null) return true;
  const had = new Set(previous);
  return current.some((p) => !had.has(p));
}

export async function loadSyncedProperties(orgId: string, objectType: string): Promise<string[] | null> {
  const [row] = await client.unsafe(`SELECT value FROM app_config WHERE key = $1`, [key(orgId, objectType)]);
  if (!row) return null;
  try {
    const parsed = JSON.parse(String(row.value)) as unknown;
    return Array.isArray(parsed) ? parsed.map(String) : null;
  } catch {
    return null;
  }
}

/** Called only after a successful sync, so a failed full fetch is retried in full next time. */
export async function saveSyncedProperties(orgId: string, objectType: string, properties: string[]): Promise<void> {
  await client.unsafe(
    `INSERT INTO app_config (key, value, updated_at) VALUES ($1, $2, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [key(orgId, objectType), JSON.stringify([...properties].sort())]
  );
}
