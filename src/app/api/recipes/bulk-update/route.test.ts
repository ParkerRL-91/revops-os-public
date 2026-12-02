import { describe, it, expect, vi, beforeEach } from "vitest";

// The HubSpot leg of a bulk update must push only the rows the local
// apply actually wrote. Previously it rebuilt the push from the
// client-supplied `data`, so a row the staleness check rejected locally was
// still written to HubSpot.

const withTenant = vi.fn();
const applyBulkUpdate = vi.fn();
const previewBulkUpdate = vi.fn();
const batchUpdateHubSpot = vi.fn();
const logAuditEvent = vi.fn();

vi.mock("@/lib/auth/with-tenant", () => ({ withTenant: () => withTenant() }));
vi.mock("@/lib/recipes/bulk-updater", () => ({
  applyBulkUpdate: (...args: unknown[]) => applyBulkUpdate(...args),
  previewBulkUpdate: (...args: unknown[]) => previewBulkUpdate(...args),
}));
vi.mock("@/lib/hubspot/batch-update", () => ({
  batchUpdateHubSpot: (...args: unknown[]) => batchUpdateHubSpot(...args),
}));
vi.mock("@/lib/audit", () => ({ logAuditEvent: (...args: unknown[]) => logAuditEvent(...args), AUDIT_ACTIONS: { RECIPE_BULK_UPDATE: "recipe.bulk_update" } }));

const { POST } = await import("./route");

const mapping = { identifierColumn: "hubspot_id", objectType: "deals", fieldColumn: "new_amount", targetField: "amount" };
const data = [
  { hubspot_id: "fresh", new_amount: "100" },
  { hubspot_id: "stale", new_amount: "200" },
];

function post(body: unknown) {
  return POST(new Request("http://test/api/recipes/bulk-update", { method: "POST", body: JSON.stringify(body) }) as never);
}

beforeEach(() => {
  withTenant.mockReset().mockResolvedValue({ orgId: "org-1", userId: "u1", hubId: "1", role: "admin", ownerHubspotId: null });
  applyBulkUpdate.mockReset();
  previewBulkUpdate.mockReset();
  logAuditEvent.mockReset();
  batchUpdateHubSpot.mockReset().mockResolvedValue({ total: 1, updated: 1, failed: 0, errors: [] });
});

describe("POST /api/recipes/bulk-update — HubSpot push uses the applied rows", () => {
  it("does not push a row the staleness check rejected locally", async () => {
    applyBulkUpdate.mockResolvedValue({
      total: 2,
      updated: 1,
      failed: 0,
      skipped: 0,
      staleSkipped: 1,
      errors: ["stale: skipped — record was modified more recently than this update's snapshot"],
      applied: [{ id: "fresh", value: "100" }],
    });

    const res = await post({ mode: "apply", data, mapping, syncToHubSpot: true, snapshotAt: "2026-11-06T00:00:00Z" });
    expect(res.status).toBe(200);
    expect(batchUpdateHubSpot).toHaveBeenCalledTimes(1);
    expect(batchUpdateHubSpot).toHaveBeenCalledWith("org-1", "deals", [{ id: "fresh", properties: { amount: "100" } }]);
    expect(logAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        changes: expect.objectContaining({
          bulkUpdate: expect.objectContaining({
            after: expect.objectContaining({ updated: 1, failed: 0, staleSkipped: 1 }),
          }),
        }),
      })
    );
  });

  it("pushes the value that was applied, not a value edited in the request", async () => {
    applyBulkUpdate.mockResolvedValue({
      total: 1, updated: 1, failed: 0, skipped: 0, staleSkipped: 0, errors: [],
      applied: [{ id: "fresh", value: "100" }],
    });
    await post({ mode: "apply", data: [{ hubspot_id: "fresh", new_amount: "100" }, { hubspot_id: "other", new_amount: "999" }], mapping, syncToHubSpot: true });
    const pushed = batchUpdateHubSpot.mock.calls[0][2] as { id: string }[];
    expect(pushed.map((r) => r.id)).toEqual(["fresh"]);
  });

  it("pushes nothing when the local apply rolled back", async () => {
    applyBulkUpdate.mockResolvedValue({
      total: 2, updated: 0, failed: 2, skipped: 0, staleSkipped: 0,
      errors: ["Bulk update rolled back"], applied: [],
    });
    const res = await post({ mode: "apply", data, mapping, syncToHubSpot: true });
    expect(res.status).toBe(200);
    expect(batchUpdateHubSpot).not.toHaveBeenCalled();
  });

  it("audits a rolled-back apply with its reason, not as a bare updated: 0", async () => {
    const reason = "Bulk update rolled back, no records were changed. stale: value too long";
    applyBulkUpdate.mockResolvedValue({
      total: 2, updated: 0, failed: 2, skipped: 0, staleSkipped: 0,
      errors: [reason], applied: [],
    });
    const res = await post({ mode: "apply", data, mapping, syncToHubSpot: true });
    expect(res.status).toBe(200);
    expect(batchUpdateHubSpot).not.toHaveBeenCalled();
    expect(logAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        changes: expect.objectContaining({
          bulkUpdate: expect.objectContaining({
            after: expect.objectContaining({ updated: 0, failed: 2, rollbackReason: reason }),
          }),
        }),
      })
    );
  });

  it("audits an all-stale apply that committed with its stale count, not as a rollback", async () => {
    const staleMessage = "stale: skipped — record was modified more recently than this update's snapshot";
    applyBulkUpdate.mockResolvedValue({
      total: 1, updated: 0, failed: 0, skipped: 0, staleSkipped: 1,
      errors: [staleMessage], applied: [],
    });
    const res = await post({ mode: "apply", data: [data[1]], mapping, syncToHubSpot: true, snapshotAt: "2026-11-06T00:00:00Z" });
    expect(res.status).toBe(200);
    expect(batchUpdateHubSpot).not.toHaveBeenCalled();
    const after = logAuditEvent.mock.calls[0][0].changes.bulkUpdate.after as Record<string, unknown>;
    expect(after).not.toHaveProperty("rollbackReason");
    expect(after).toMatchObject({ updated: 0, failed: 0, staleSkipped: 1, staleMessages: [staleMessage] });
  });

  it("preview mode never applies or pushes", async () => {
    previewBulkUpdate.mockResolvedValue({ records: [], totalRecords: 2, snapshotAt: new Date() });
    const res = await post({ mode: "preview", data, mapping, syncToHubSpot: true });
    expect(res.status).toBe(200);
    expect(applyBulkUpdate).not.toHaveBeenCalled();
    expect(batchUpdateHubSpot).not.toHaveBeenCalled();
  });
});
