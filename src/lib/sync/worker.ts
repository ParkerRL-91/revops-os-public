import { Worker, Queue } from "bullmq";
import {
  syncObjectType,
  syncAll,
  type SyncObjectType,
} from "./engine";

// ---------------------------------------------------------------------------
// Redis connection
// ---------------------------------------------------------------------------

import { env } from "@/lib/env";

const REDIS_URL = env.REDIS_URL || "redis://localhost:6379";

// Use a plain connection config object so BullMQ creates its own IORedis
// instance internally, avoiding version mismatches between top-level ioredis
// and BullMQ's bundled copy.
const connection = {
  url: REDIS_URL,
  maxRetriesPerRequest: null as null,
};

// ---------------------------------------------------------------------------
// Queue
// ---------------------------------------------------------------------------

const QUEUE_NAME = "hubspot-sync";

export const syncQueue = new Queue(QUEUE_NAME, { connection });

// ---------------------------------------------------------------------------
// Job data shape
// ---------------------------------------------------------------------------

export interface SyncJobData {
  orgId: string;
  accessToken: string;
  objectType?: SyncObjectType;
}

// ---------------------------------------------------------------------------
// Worker
// ---------------------------------------------------------------------------

export const syncWorker = new Worker<SyncJobData>(
  QUEUE_NAME,
  async (job) => {
    const { orgId, accessToken, objectType } = job.data;

    console.log(
      `[sync-worker] Processing job ${job.id} — org=${orgId} type=${objectType ?? "all"}`,
    );

    try {
      if (objectType) {
        const result = await syncObjectType(orgId, objectType, accessToken);
        if (result.error) {
          console.error(
            `[sync-worker] Error syncing ${objectType} for org ${orgId}: ${result.error}`,
          );
          throw new Error(result.error);
        }
        console.log(
          `[sync-worker] Completed ${objectType} for org ${orgId} — ${result.recordCount} records`,
        );
        return result;
      }

      const results = await syncAll(orgId, accessToken);
      const errors = Object.entries(results)
        .filter(([, r]) => r.error)
        .map(([type, r]) => `${type}: ${r.error}`);

      if (errors.length > 0) {
        console.error(
          `[sync-worker] Errors syncing org ${orgId}: ${errors.join("; ")}`,
        );
      }

      const totalRecords = Object.values(results).reduce(
        (sum, r) => sum + r.recordCount,
        0,
      );
      console.log(
        `[sync-worker] Completed all types for org ${orgId} — ${totalRecords} total records`,
      );
      return results;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Unknown worker error";
      console.error(`[sync-worker] Job ${job.id} failed: ${message}`);
      throw err;
    }
  },
  {
    connection,
    concurrency: 2,
  },
);

// Graceful error handling on the worker itself
syncWorker.on("failed", (job, err) => {
  console.error(
    `[sync-worker] Job ${job?.id} failed permanently: ${err.message}`,
  );
});

syncWorker.on("completed", (job) => {
  console.log(`[sync-worker] Job ${job.id} completed successfully`);
});

// ---------------------------------------------------------------------------
// Helper functions
// ---------------------------------------------------------------------------

/**
 * Enqueue a one-off sync job.
 */
export async function enqueueSyncJob(
  orgId: string,
  accessToken: string,
  objectType?: SyncObjectType,
): Promise<string> {
  const job = await syncQueue.add(
    objectType ? `sync-${objectType}` : "sync-all",
    { orgId, accessToken, objectType },
    {
      attempts: 3,
      backoff: { type: "exponential", delay: 5000 },
      removeOnComplete: 100,
      removeOnFail: 200,
    },
  );
  return job.id!;
}

/**
 * Enqueue a repeatable (scheduled) sync job.
 */
export async function enqueueScheduledSync(
  orgId: string,
  accessToken: string,
  cronExpression: string,
): Promise<string> {
  const job = await syncQueue.add(
    `scheduled-sync-${orgId}`,
    { orgId, accessToken },
    {
      repeat: { pattern: cronExpression },
      attempts: 3,
      backoff: { type: "exponential", delay: 5000 },
      removeOnComplete: 50,
      removeOnFail: 100,
    },
  );
  return job.id!;
}
