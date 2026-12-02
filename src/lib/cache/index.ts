/**
 * Cache Layer — RevOps OS
 *
 * Deployment-agnostic caching with Redis (ioredis) or no-op fallback.
 * Cache keys are tenant-isolated: revops:{orgId}:{route}:{paramsHash}
 *
 * Usage:
 *   import { cache } from "@/lib/cache";
 *   const data = await cache.get<MyType>(key);
 *   await cache.set(key, data, 300); // 5 min TTL
 *   await cache.invalidate(key);
 *   await cache.invalidatePattern("revops:org_123:*");
 */

import { createHash } from "crypto";
import { env } from "@/lib/env";

// ─── Cache Interface ────────────────────────────────────────────

export interface CacheProvider {
  get<T>(key: string): Promise<T | null>;
  set<T>(key: string, value: T, ttlSeconds?: number): Promise<void>;
  invalidate(key: string): Promise<void>;
  invalidatePattern(pattern: string): Promise<void>;
}

// ─── No-Op Implementation ───────────────────────────────────────

class NoopCache implements CacheProvider {
  async get<T>(): Promise<T | null> {
    return null;
  }
  async set(): Promise<void> {}
  async invalidate(): Promise<void> {}
  async invalidatePattern(): Promise<void> {}
}

// ─── Redis Implementation (ioredis) ─────────────────────────────

class RedisCache implements CacheProvider {
  private client: import("ioredis").default | null = null;
  private connecting: Promise<void> | null = null;

  private async getClient(): Promise<import("ioredis").default> {
    if (this.client) return this.client;

    if (!this.connecting) {
      this.connecting = (async () => {
        const Redis = (await import("ioredis")).default;
        this.client = new Redis(env.REDIS_URL!, {
          maxRetriesPerRequest: 3,
          lazyConnect: true,
          connectTimeout: 5000,
        });
        await this.client.connect();
      })();
    }

    await this.connecting;
    return this.client!;
  }

  async get<T>(key: string): Promise<T | null> {
    try {
      const redis = await this.getClient();
      const raw = await redis.get(key);
      if (raw === null) return null;
      return JSON.parse(raw) as T;
    } catch {
      return null; // Graceful degradation
    }
  }

  async set<T>(key: string, value: T, ttlSeconds = 300): Promise<void> {
    try {
      const redis = await this.getClient();
      await redis.set(key, JSON.stringify(value), "EX", ttlSeconds);
    } catch {
      // Graceful degradation — cache write failure is non-fatal
    }
  }

  async invalidate(key: string): Promise<void> {
    try {
      const redis = await this.getClient();
      await redis.del(key);
    } catch {
      // Graceful degradation
    }
  }

  async invalidatePattern(pattern: string): Promise<void> {
    try {
      const redis = await this.getClient();
      let cursor = "0";
      do {
        const [nextCursor, keys] = await redis.scan(
          cursor,
          "MATCH",
          pattern,
          "COUNT",
          100
        );
        cursor = nextCursor;
        if (keys.length > 0) {
          await redis.del(...keys);
        }
      } while (cursor !== "0");
    } catch {
      // Graceful degradation
    }
  }
}

// ─── Factory ────────────────────────────────────────────────────

function createCache(): CacheProvider {
  if (env.REDIS_URL) {
    return new RedisCache();
  }
  return new NoopCache();
}

export const cache: CacheProvider = createCache();

// ─── Cache Key Helpers ──────────────────────────────────────────

/** Default TTL values in seconds */
export const TTL = {
  DASHBOARD: 300, // 5 minutes
  SCHEMA: 3600, // 1 hour
  QUERY: 300, // 5 minutes
  REVENUE_INTELLIGENCE: 300, // 5 minutes
} as const;

/**
 * Build a tenant-isolated cache key.
 * Pattern: revops:{orgId}:{route}:{paramsHash}
 */
export function cacheKey(
  orgId: string,
  route: string,
  params?: Record<string, string | number | boolean | null | undefined>
): string {
  const base = `revops:${orgId}:${route}`;
  if (!params || Object.keys(params).length === 0) return base;

  // Sort keys for consistent hashing
  const sorted = Object.entries(params)
    .filter(([, v]) => v !== null && v !== undefined && v !== "")
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");

  if (!sorted) return base;

  const hash = createHash("sha256").update(sorted).digest("hex").substring(0, 12);
  return `${base}:${hash}`;
}

/**
 * Invalidate all cache entries for an organization.
 * Called after sync completes.
 */
export async function invalidateOrgCache(orgId: string): Promise<void> {
  await cache.invalidatePattern(`revops:${orgId}:*`);
}
