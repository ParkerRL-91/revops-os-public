import { HubSpotApiError } from "./client";

export const requiredQuotingScopes = [
  "crm.objects.deals.read",
  "crm.objects.deals.write",
  "crm.objects.line_items.read",
  "crm.objects.line_items.write",
  "crm.objects.quotes.read",
  "crm.objects.quotes.write",
  "crm.schemas.quotes.read",
  "crm.schemas.quotes.write",
  "crm.objects.owners.read",
  "files",
] as const;

/**
 * Creating a product in the HubSpot product library needs `e-commerce`, HubSpot's write
 * scope for products. It is checked only by the create action: read-only quoting and the reconnect
 * banner do not need it, so it is deliberately not in `requiredQuotingScopes`.
 */
export const productWriteScopes = ["e-commerce"] as const;

/**
 * The product write scopes the org has not granted. `null` (scopes never recorded, an org that has
 * not logged in since) returns [] so the write is attempted and a refusal is mapped from
 * HubSpot's own 403 by `mapHubSpotError`.
 */
export function missingProductWriteScopes(granted: readonly string[] | null | undefined): string[] {
  if (!granted) return [];
  const have = new Set(granted);
  return productWriteScopes.filter((s) => !have.has(s));
}

export function parseGrantedScopes(raw: unknown): string[] | null {
  let list: unknown[];
  if (Array.isArray(raw)) list = raw;
  else if (typeof raw === "string") list = raw.split(/[\s,]+/);
  else return null;
  const scopes = list.filter((s): s is string => typeof s === "string" && s.trim() !== "").map((s) => s.trim());
  if (scopes.length === 0) return null;
  return [...new Set(scopes)].sort();
}

// Apps created or edited after HubSpot's granular-scope rollout are granted
// files.read/files.write instead of the legacy "files" scope; PRIVATE uploads
// (uploadFile) work with files.write.
const SCOPE_EQUIVALENTS: Record<string, readonly string[]> = {
  files: ["files.write"],
};

export function missingQuotingScopes(granted: readonly string[] | null | undefined): string[] {
  const have = new Set(granted ?? []);
  return requiredQuotingScopes.filter((s) => !have.has(s) && !(SCOPE_EQUIVALENTS[s] ?? []).some((e) => have.has(e)));
}

export class HubSpotReconnectRequiredError extends Error {
  readonly reconnectRequired = true;
  readonly missingScopes: string[];
  constructor(missingScopes: string[]) {
    super(
      missingScopes.length > 0
        ? `HubSpot needs to be reconnected to grant: ${missingScopes.join(", ")}`
        : "HubSpot needs to be reconnected to grant the permissions this action requires"
    );
    this.name = "HubSpotReconnectRequiredError";
    this.missingScopes = missingScopes;
  }
}

/** HubSpot reports an ungranted scope as a 403 with category MISSING_SCOPES. */
export function mapHubSpotError(err: unknown): unknown {
  if (!(err instanceof HubSpotApiError) || err.status !== 403 || !err.body) return err;
  let parsed: { category?: string; errors?: { context?: { requiredGranularScopes?: unknown } }[] };
  try {
    parsed = JSON.parse(err.body);
  } catch {
    return err;
  }
  if (parsed?.category !== "MISSING_SCOPES") return err;
  const scopes = (parsed.errors ?? []).flatMap((e) => {
    const s = e?.context?.requiredGranularScopes;
    return Array.isArray(s) ? s.filter((x): x is string => typeof x === "string") : [];
  });
  return new HubSpotReconnectRequiredError([...new Set(scopes)]);
}
