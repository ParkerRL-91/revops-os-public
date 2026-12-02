import { db } from "@/lib/db";
import { appConfig } from "@/lib/db/schema";
import { decrypt } from "@/lib/crypto";
import { eq } from "drizzle-orm";

export interface HubSpotCredentials {
  clientId: string;
  clientSecret: string;
}

let cache: HubSpotCredentials | null = null;
let cacheTimestamp = 0;
const CACHE_TTL = 60_000; // 1 minute

export async function getHubSpotCredentials(): Promise<HubSpotCredentials | null> {
  if (cache && Date.now() - cacheTimestamp < CACHE_TTL) {
    return cache;
  }

  try {
    const [clientIdRow, clientSecretRow] = await Promise.all([
      db
        .select()
        .from(appConfig)
        .where(eq(appConfig.key, "hubspot_client_id"))
        .limit(1),
      db
        .select()
        .from(appConfig)
        .where(eq(appConfig.key, "hubspot_client_secret"))
        .limit(1),
    ]);

    if (!clientIdRow[0] || !clientSecretRow[0]) return null;

    cache = {
      clientId: decrypt(clientIdRow[0].value),
      clientSecret: decrypt(clientSecretRow[0].value),
    };
    cacheTimestamp = Date.now();
    return cache;
  } catch {
    return null;
  }
}

export function invalidateCredentialsCache() {
  cache = null;
  cacheTimestamp = 0;
}
