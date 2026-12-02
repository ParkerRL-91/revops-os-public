/**
 * Connecting a GTM data source. The RevOps-OS hub had no way to store a provider key,
 * so nothing could ever call Apollo.
 *
 * Rules enforced here:
 *   A key is stored only after Apollo accepts it, and only encrypted (src/lib/crypto.ts).
 *   A rejected key is never kept: the row records why it failed, with no credential.
 *   Verifying uses Apollo's free /api/v1/auth/health, so connecting spends nothing.
 */
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { gtmSources } from "@/lib/db/gtm-schema";
import { encrypt } from "@/lib/crypto";
import { APOLLO_ADAPTER_VERSION, ApolloAdapter } from "./providers/apollo/adapter";
import type { VerifyResult } from "./providers/types";

export type SourceStatus = "ok" | "invalid_key" | "error";

export interface ConnectResult {
  status: SourceStatus;
  reason: string | null;
}

export interface SourceDeps {
  conn: typeof db;
  /** Checks a key with the provider. Injected in tests; the real Apollo adapter otherwise. */
  verifyKey: (apiKey: string, orgId: string) => Promise<VerifyResult>;
  now: () => Date;
}

const defaultVerify: SourceDeps["verifyKey"] = (apiKey, orgId) =>
  new ApolloAdapter(apiKey, { limiterKey: `org:${orgId}`, maxRetries: 1 }).verify();

function withDefaults(deps?: Partial<SourceDeps>): SourceDeps {
  return { conn: deps?.conn ?? db, verifyKey: deps?.verifyKey ?? defaultVerify, now: deps?.now ?? (() => new Date()) };
}

/** True for a verify failure caused by the key itself rather than by reaching Apollo. */
function isKeyRejection(reason: string): boolean {
  return /rejected the api key|not logged in/i.test(reason);
}

export async function connectApolloSource(
  orgId: string,
  rawKey: string,
  deps?: Partial<SourceDeps>
): Promise<ConnectResult> {
  const apiKey = rawKey.trim();
  if (!apiKey) throw new RangeError("An Apollo API key is required");
  const d = withDefaults(deps);

  const result = await d.verifyKey(apiKey, orgId);
  const now = d.now();
  const status: SourceStatus = result.ok ? "ok" : isKeyRejection(result.reason) ? "invalid_key" : "error";
  const values = {
    displayName: "Apollo",
    credentialsEncrypted: result.ok ? encrypt(apiKey) : null,
    capabilitiesSnapshot: result.ok ? result.capabilities : null,
    adapterVersion: APOLLO_ADAPTER_VERSION,
    status,
    statusReason: result.ok ? null : result.reason,
    lastVerifiedAt: now,
    updatedAt: now,
  };

  await d.conn
    .insert(gtmSources)
    .values({ orgId, provider: "apollo", ...values })
    .onConflictDoUpdate({ target: [gtmSources.orgId, gtmSources.provider], set: values });

  return { status, reason: result.ok ? null : result.reason };
}

/** Removes the org's Apollo source and its stored key. Returns whether one existed. */
export async function disconnectApolloSource(orgId: string, deps?: Partial<SourceDeps>): Promise<boolean> {
  const d = withDefaults(deps);
  const removed = await d.conn
    .delete(gtmSources)
    .where(and(eq(gtmSources.orgId, orgId), eq(gtmSources.provider, "apollo")))
    .returning({ id: gtmSources.id });
  return removed.length > 0;
}
