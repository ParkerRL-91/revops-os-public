import { describe, it, expect, vi, beforeEach } from "vitest";

const createObjectMock = vi.fn();
const setMock = vi.fn();
const logAuditEventMock = vi.fn();

vi.mock("@/lib/auth/with-tenant", () => ({
  withTenant: vi.fn().mockResolvedValue({ orgId: "org-1", userId: "user-1", hubId: "hub-1", role: "admin", ownerHubspotId: null }),
}));

vi.mock("@/lib/db", () => ({
  db: {
    insert: () => ({ values: () => ({ returning: async () => [{ id: "renewal-row-1" }] }) }),
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ accessTokenEncrypted: "enc" }] }) }) }),
    update: () => ({ set: (v: unknown) => (setMock(v), { where: async () => undefined }) }),
  },
}));

vi.mock("@/lib/db/schema", () => ({ organizations: { id: "id" }, dealRenewals: { id: "id" } }));
vi.mock("@/lib/crypto", () => ({ decrypt: () => "token" }));

vi.mock("@/lib/hubspot/client", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/hubspot/client")>();
  return {
    ...actual,
    HubSpotClient: vi.fn().mockImplementation(function () {
      return { createObject: createObjectMock };
    }),
  };
});

vi.mock("@/lib/audit", () => ({
  logAuditEvent: logAuditEventMock,
  AUDIT_ACTIONS: { RENEWAL_CREATE: "renewal.create" },
}));

const { HubSpotApiError } = await import("@/lib/hubspot/client");
const { POST } = await import("./route");

const RAW_BODY = '{"status":"error","message":"Property values were not valid: portal 4417 secret_internal_prop","correlationId":"abc"}';

function makeRequest() {
  return new Request("http://localhost/api/renewals/create", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      proposal: { originalDeal: { hubspotId: "deal-1" }, renewalDeal: {}, renewalLineItems: [], renewalNumber: 1 },
    }),
  });
}

beforeEach(() => {
  createObjectMock.mockReset();
  setMock.mockReset();
  logAuditEventMock.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("POST /api/renewals/create HubSpot failures", () => {
  it("answers a HubSpot API error with a fixed message and keeps the raw body out of the response and the history row", async () => {
    createObjectMock.mockRejectedValue(new HubSpotApiError(`HubSpot API error 400: ${RAW_BODY}`, 400, RAW_BODY));

    const res = await POST(makeRequest());
    const text = await res.text();

    expect(res.status).toBe(502);
    expect(text).not.toContain("secret_internal_prop");
    expect(text).not.toContain("HubSpot API error 400");
    expect(JSON.parse(text).error).toMatch(/Could not create the renewal in HubSpot/);

    const failedRow = setMock.mock.calls.map(([v]) => v).find((v) => v.status === "failed");
    expect(failedRow.errorMessage).not.toContain("secret_internal_prop");

    expect(logAuditEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "renewal.create_failed",
        changes: { renewal: expect.objectContaining({ after: expect.objectContaining({ errorMessage: expect.stringContaining("secret_internal_prop") }) }) },
      })
    );
  });

  it("keeps the raw text in the renewal.create_failed audit event only", async () => {
    createObjectMock.mockRejectedValue(new HubSpotApiError(`HubSpot API error 400: ${RAW_BODY}`, 400, RAW_BODY));

    const text = await (await POST(makeRequest())).text();

    expect(text).not.toContain("secret_internal_prop");
    for (const [row] of setMock.mock.calls) expect(JSON.stringify(row)).not.toContain("secret_internal_prop");
    const leakingAudits = logAuditEventMock.mock.calls.filter(([e]) => JSON.stringify(e).includes("secret_internal_prop"));
    expect(leakingAudits.map(([e]) => e.action)).toEqual(["renewal.create_failed"]);
  });

  it("maps a MISSING_SCOPES 403 to a reconnect response that names only the missing scopes", async () => {
    const body = JSON.stringify({
      category: "MISSING_SCOPES",
      message: "raw scope text from HubSpot",
      errors: [{ context: { requiredGranularScopes: ["crm.objects.deals.write"] } }],
    });
    createObjectMock.mockRejectedValue(new HubSpotApiError(`HubSpot API error 403: ${body}`, 403, body));

    const res = await POST(makeRequest());
    const json = await res.json();

    expect(res.status).toBe(409);
    expect(json.code).toBe("hubspot_reconnect_required");
    expect(json.missingScopes).toEqual(["crm.objects.deals.write"]);
    expect(JSON.stringify(json)).not.toContain("raw scope text from HubSpot");
  });
});
