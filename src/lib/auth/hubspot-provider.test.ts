import { describe, expect, it } from "vitest";
import HubSpotProvider from "./hubspot-provider";
import { requiredQuotingScopes } from "@/lib/hubspot/quoting-scopes";

const quotingWriteScopes = [
  "crm.objects.deals.write",
  "crm.objects.line_items.write",
  "crm.objects.quotes.write",
  "crm.schemas.quotes.write",
  "files",
];

function authParams() {
  const provider = HubSpotProvider({ clientId: "id", clientSecret: "secret" });
  return provider.authorization.params;
}

describe("HubSpot authorize scopes", () => {
  it("requests the five quoting write scopes as optional, not required", () => {
    const params = authParams();
    const optional = params.optional_scope.split(" ");
    for (const s of quotingWriteScopes) expect(optional).toContain(s);
    expect(params.scope).toBe("oauth");
  });

  it("requests e-commerce (product creation) as optional, not required", () => {
    const params = authParams();
    expect(params.optional_scope.split(" ")).toContain("e-commerce");
    expect(params.scope).toBe("oauth");
  });

  it("requests every scope the quoting banner checks, except oauth-level ones", () => {
    const optional = authParams().optional_scope.split(" ");
    for (const s of requiredQuotingScopes) expect(optional).toContain(s);
  });
});
