import { describe, it, expect } from "vitest";
import { HubSpotApiError } from "./client";
import {
  requiredQuotingScopes,
  missingQuotingScopes,
  missingProductWriteScopes,
  productWriteScopes,
  parseGrantedScopes,
  mapHubSpotError,
  HubSpotReconnectRequiredError,
} from "./quoting-scopes";

const MISSING_SCOPES_BODY = JSON.stringify({
  status: "error",
  message: "This app hasn't been granted all required scopes to make this call.",
  category: "MISSING_SCOPES",
  errors: [
    {
      message: "One or more of the following scopes are required.",
      context: { requiredGranularScopes: ["crm.objects.line_items.write"] },
    },
  ],
});

describe("requiredQuotingScopes", () => {
  it("includes the write scopes quoting needs", () => {
    for (const s of [
      "crm.objects.line_items.write",
      "crm.objects.quotes.write",
      "crm.objects.deals.write",
      "files",
      "crm.schemas.quotes.write",
    ]) {
      expect(requiredQuotingScopes).toContain(s);
    }
  });
});

describe("missingQuotingScopes", () => {
  const rest = requiredQuotingScopes.filter((s) => s !== "files");

  it("accepts HubSpot's granular files.write in place of the legacy files scope", () => {
    expect(missingQuotingScopes([...rest, "files.read", "files.write"])).toEqual([]);
  });

  it("still accepts the legacy files scope", () => {
    expect(missingQuotingScopes([...rest, "files"])).toEqual([]);
  });

  it("reports files when only files.read was granted", () => {
    expect(missingQuotingScopes([...rest, "files.read"])).toEqual(["files"]);
  });
});

describe("parseGrantedScopes", () => {
  it("accepts HubSpot's token-info array", () => {
    expect(parseGrantedScopes(["oauth", "files", "files"])).toEqual(["files", "oauth"]);
  });

  it("accepts a space- or comma-separated scope string", () => {
    expect(parseGrantedScopes("oauth files,crm.objects.quotes.write")).toEqual([
      "crm.objects.quotes.write",
      "files",
      "oauth",
    ]);
  });

  it("returns null when nothing usable is present", () => {
    expect(parseGrantedScopes(undefined)).toBeNull();
    expect(parseGrantedScopes(42)).toBeNull();
  });
});

describe("missingQuotingScopes", () => {
  it("lists every required scope when none were granted", () => {
    expect(missingQuotingScopes([])).toEqual([...requiredQuotingScopes]);
  });

  it("is empty when all required scopes were granted", () => {
    expect(missingQuotingScopes([...requiredQuotingScopes, "oauth"])).toEqual([]);
  });

  it("treats an unrecorded grant (null) as everything missing", () => {
    expect(missingQuotingScopes(null)).toEqual([...requiredQuotingScopes]);
  });
});

describe("mapHubSpotError", () => {
  it("maps a missing-scope 403 to a reconnect-required error naming the scope", () => {
    const mapped = mapHubSpotError(new HubSpotApiError("HubSpot API error 403", 403, MISSING_SCOPES_BODY));
    expect(mapped).toBeInstanceOf(HubSpotReconnectRequiredError);
    expect((mapped as HubSpotReconnectRequiredError).reconnectRequired).toBe(true);
    expect((mapped as HubSpotReconnectRequiredError).missingScopes).toEqual(["crm.objects.line_items.write"]);
  });

  it("leaves a 403 that is not a scope problem unchanged", () => {
    const err = new HubSpotApiError("HubSpot API error 403", 403, JSON.stringify({ category: "FORBIDDEN" }));
    expect(mapHubSpotError(err)).toBe(err);
  });

  it("leaves other errors unchanged", () => {
    const err = new HubSpotApiError("HubSpot API error 500", 500, "boom");
    expect(mapHubSpotError(err)).toBe(err);
    const plain = new Error("x");
    expect(mapHubSpotError(plain)).toBe(plain);
  });
});

describe("product write scopes", () => {
  it("asks for e-commerce for the create action only, never for read-only quoting", () => {
    expect(productWriteScopes).toEqual(["e-commerce"]);
    expect(requiredQuotingScopes as readonly string[]).not.toContain("e-commerce");
    // A portal with every quoting scope but no e-commerce still passes the quoting banner.
    expect(missingQuotingScopes([...requiredQuotingScopes])).toEqual([]);
  });

  it("reports e-commerce as missing when the recorded grant lacks it", () => {
    expect(missingProductWriteScopes([...requiredQuotingScopes])).toEqual(["e-commerce"]);
    expect(missingProductWriteScopes([...requiredQuotingScopes, "e-commerce"])).toEqual([]);
  });

  it("does not pre-block an org whose scopes were never recorded; HubSpot's 403 decides", () => {
    expect(missingProductWriteScopes(null)).toEqual([]);
    expect(missingProductWriteScopes(undefined)).toEqual([]);
  });

  it("maps HubSpot's missing e-commerce 403 to the reconnect error", () => {
    const body = JSON.stringify({ category: "MISSING_SCOPES", errors: [{ context: { requiredGranularScopes: ["e-commerce"] } }] });
    const mapped = mapHubSpotError(new HubSpotApiError("403", 403, body));
    expect(mapped).toBeInstanceOf(HubSpotReconnectRequiredError);
    expect((mapped as HubSpotReconnectRequiredError).missingScopes).toEqual(["e-commerce"]);
  });
});
