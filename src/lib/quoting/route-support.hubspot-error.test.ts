import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/cron/lock", () => ({ withCronLock: vi.fn() }));
vi.mock("@/lib/hubspot/batch-update", () => ({ getHubSpotClient: vi.fn() }));

const { HubSpotApiError } = await import("@/lib/hubspot/client");
const { errorResponse } = await import("./route-support");

const RAW_BODY = '{"status":"error","message":"Object not found. objectId portal 4417 secret_internal_prop","correlationId":"abc"}';

let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("errorResponse HubSpot failures", () => {
  it.each([
    [404, "hubspot_not_found"],
    [400, "hubspot_error"],
    [500, "hubspot_error"],
  ])("answers a HubSpot %i with a fixed message and code %s, logging the raw body server-side", async (status, code) => {
    const err = new HubSpotApiError(`HubSpot API error ${status}: ${RAW_BODY}`, status, RAW_BODY);

    const res = errorResponse(err, "load the deal");
    const text = await res.text();

    expect(res.status).toBe(status === 404 ? 404 : 502);
    expect(JSON.parse(text).code).toBe(code);
    expect(text).not.toContain("secret_internal_prop");
    expect(text).not.toContain(`HubSpot API error ${status}`);
    expect(JSON.parse(text).error).toMatch(/HubSpot/);
    expect(JSON.stringify(consoleError.mock.calls)).toContain("secret_internal_prop");
  });
});
