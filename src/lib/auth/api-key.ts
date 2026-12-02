/**
 * API Key Authentication — RevOps OS
 *
 * Enables external tools to access the API with read-only keys.
 * Keys are prefixed "revops_" and stored as SHA-256 hashes.
 *
 * Usage:
 *   import { authenticateApiKey, generateApiKey } from "@/lib/auth/api-key";
 */

import { createHash, randomBytes } from "crypto";
import { db, schema } from "@/lib/db";
import { eq, and, isNull } from "drizzle-orm";

/**
 * Generate a new API key. Returns the full key (shown once) and the hash.
 */
export function generateApiKey(): {
  key: string;
  keyHash: string;
  keyPrefix: string;
} {
  const raw = randomBytes(32).toString("hex");
  const key = `revops_${raw}`;
  const keyHash = createHash("sha256").update(key).digest("hex");
  const keyPrefix = `revops_${raw.substring(0, 8)}`;

  return { key, keyHash, keyPrefix };
}

/**
 * Hash an API key for lookup.
 */
export function hashApiKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

/**
 * Authenticate a request using an API key.
 * Returns the org context if valid, null otherwise.
 */
export async function authenticateApiKey(
  key: string
): Promise<{ orgId: string; keyId: string } | null> {
  const keyHash = hashApiKey(key);

  const apiKey = await db.query.apiKeys.findFirst({
    where: and(
      eq(schema.apiKeys.keyHash, keyHash),
      isNull(schema.apiKeys.revokedAt)
    ),
  });

  if (!apiKey) return null;

  // Update last used timestamp (fire-and-forget)
  db.update(schema.apiKeys)
    .set({ lastUsedAt: new Date() })
    .where(eq(schema.apiKeys.id, apiKey.id))
    .catch(() => {});

  return { orgId: apiKey.orgId, keyId: apiKey.id };
}

/**
 * Create a new API key for an org.
 */
export async function createApiKey(
  orgId: string,
  name: string,
  createdBy: string
): Promise<{ key: string; id: string }> {
  const { key, keyHash, keyPrefix } = generateApiKey();

  const [row] = await db
    .insert(schema.apiKeys)
    .values({
      orgId,
      name,
      keyHash,
      keyPrefix,
      createdBy,
    })
    .returning();

  return { key, id: row.id };
}

/**
 * Revoke an API key.
 */
export async function revokeApiKey(keyId: string, orgId: string): Promise<void> {
  await db
    .update(schema.apiKeys)
    .set({ revokedAt: new Date() })
    .where(and(eq(schema.apiKeys.id, keyId), eq(schema.apiKeys.orgId, orgId)));
}

/**
 * List API keys for an org (without hashes).
 */
export async function listApiKeys(orgId: string) {
  return db.query.apiKeys.findMany({
    where: eq(schema.apiKeys.orgId, orgId),
    columns: {
      id: true,
      name: true,
      keyPrefix: true,
      lastUsedAt: true,
      revokedAt: true,
      createdAt: true,
    },
    orderBy: (k, { desc }) => [desc(k.createdAt)],
  });
}
