/**
 * HubSpot Batch Update Module
 *
 * Provides shared infrastructure for syncing local DB changes to HubSpot
 * via the Batch Update API (/crm/v3/objects/{objectType}/batch/update).
 *
 * Features:
 * - Batch chunking (max 100 per request per HubSpot API limits)
 * - Rate limiting (configurable delay between batches)
 * - Partial failure handling — continues on per-record errors
 * - Retry logic for 429 (rate limit) responses
 */

import { HubSpotClient } from "./client";
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { decrypt, encrypt } from "@/lib/crypto";

// ─── Types ──────────────────────────────────────────────────────

export interface BatchUpdateRecord {
  id: string; // HubSpot object ID
  properties: Record<string, string>;
}

export interface BatchUpdateOptions {
  /** Max records per API call (default: 100, HubSpot max) */
  batchSize?: number;
  /** Delay in ms between batch requests (default: 100) */
  delayBetweenBatches?: number;
  /** Max retries for rate-limited (429) requests (default: 3) */
  maxRetries?: number;
}

export interface BatchUpdateResult {
  total: number;
  updated: number;
  failed: number;
  errors: { id: string; message: string }[];
}

// ─── Constants ──────────────────────────────────────────────────

const DEFAULT_BATCH_SIZE = 100;
const DEFAULT_DELAY_MS = 100;
const DEFAULT_MAX_RETRIES = 3;
const RETRY_BACKOFF_MS = 2000;

// ─── Main Function ──────────────────────────────────────────────

/**
 * Batch update objects in HubSpot.
 *
 * @param orgId - Organization ID (used to get HubSpot credentials)
 * @param objectType - HubSpot object type (deals, contacts, companies)
 * @param updates - Array of records to update
 * @param options - Batch size, delay, retry configuration
 */
export async function batchUpdateHubSpot(
  orgId: string,
  objectType: string,
  updates: BatchUpdateRecord[],
  options: BatchUpdateOptions = {}
): Promise<BatchUpdateResult> {
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  const delayMs = options.delayBetweenBatches ?? DEFAULT_DELAY_MS;
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;

  if (updates.length === 0) {
    return { total: 0, updated: 0, failed: 0, errors: [] };
  }

  // Get HubSpot client with valid token
  const hsClient = await getHubSpotClient(orgId);

  const result: BatchUpdateResult = {
    total: updates.length,
    updated: 0,
    failed: 0,
    errors: [],
  };

  // Chunk into batches of batchSize
  const batches: BatchUpdateRecord[][] = [];
  for (let i = 0; i < updates.length; i += batchSize) {
    batches.push(updates.slice(i, i + batchSize));
  }

  for (let batchIdx = 0; batchIdx < batches.length; batchIdx++) {
    const batch = batches[batchIdx];

    // Add delay between batches (skip first batch)
    if (batchIdx > 0 && delayMs > 0) {
      await sleep(delayMs);
    }

    // Execute batch with retry logic
    let lastError: Error | null = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const response = await hsClient.batchUpdateObjects(objectType, batch);
        result.updated += response.results?.length ?? 0;
        lastError = null;
        break;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        const isRateLimit = lastError.message.includes("429") || lastError.message.includes("rate limit");

        if (isRateLimit && attempt < maxRetries) {
          // Exponential backoff for rate limits
          await sleep(RETRY_BACKOFF_MS * Math.pow(2, attempt));
          continue;
        }

        // Not a rate limit or exhausted retries — record per-batch failure
        break;
      }
    }

    if (lastError) {
      // Record failure for each record in the batch
      for (const record of batch) {
        result.failed++;
        result.errors.push({ id: record.id, message: lastError.message });
      }
    }
  }

  return result;
}

// ─── Helpers ────────────────────────────────────────────────────

export async function getHubSpotClient(orgId: string): Promise<HubSpotClient> {
  const org = await db.query.organizations.findFirst({
    where: eq(schema.organizations.id, orgId),
  });

  if (!org) {
    throw new Error(`Organization ${orgId} not found`);
  }

  let accessToken = decrypt(org.accessTokenEncrypted);

  // Check if the token is expired and refresh if possible (mirrors sync/route.ts)
  if (org.tokenExpiresAt && new Date(org.tokenExpiresAt) <= new Date()) {
    if (!org.refreshTokenEncrypted) {
      throw new Error(
        "Access token expired and no refresh token available. Please re-authenticate."
      );
    }

    const refreshToken = decrypt(org.refreshTokenEncrypted);
    const newTokens = await HubSpotClient.refreshToken(refreshToken);
    accessToken = newTokens.access_token;

    await db
      .update(schema.organizations)
      .set({
        accessTokenEncrypted: encrypt(newTokens.access_token),
        refreshTokenEncrypted: encrypt(newTokens.refresh_token),
        tokenExpiresAt: new Date(Date.now() + newTokens.expires_in * 1000),
        updatedAt: new Date(),
      })
      .where(eq(schema.organizations.id, orgId));
  }

  return new HubSpotClient(accessToken);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
