import { describe, it, expect, vi, beforeEach } from "vitest";

const mockUnsafe = vi.fn();
// applyBulkUpdate writes inside one transaction; the mock tx runs
// its statements on the same mockUnsafe so call counts stay comparable.
const mockBegin = vi.fn(async (cb: (tx: { unsafe: typeof mockUnsafe }) => Promise<unknown>) => cb({ unsafe: mockUnsafe }));
vi.mock("@/lib/db", () => ({
  client: { unsafe: mockUnsafe, begin: mockBegin },
}));

import type { BulkUpdateMapping } from "./bulk-updater";

const { applyBulkUpdate, previewBulkUpdate } = await import("./bulk-updater");

beforeEach(() => {
  mockUnsafe.mockReset();
  mockBegin.mockClear();
});

describe("Bulk Updater (mocked client)", () => {
  const mapping: BulkUpdateMapping = {
    identifierColumn: "hubspot_id",
    objectType: "deals",
    fieldColumn: "new_amount",
    targetField: "amount",
  };

  // ─── Real module behavior: batching + skip counting (was tautological) ──

  describe("applyBulkUpdate — batching and skip counting", () => {
    it("issues one UPDATE per valid record across multiple batches (25 records → 25 updates)", async () => {
      // Every UPDATE returns a row → counted as updated. 25 records exceed the
      // internal BATCH_SIZE of 10, exercising the batch loop for real.
      mockUnsafe.mockResolvedValue([{ id: "row" }]);

      const data = Array.from({ length: 25 }, (_, i) => ({
        hubspot_id: `deal-${i}`,
        new_amount: String(i * 100),
      }));

      const result = await applyBulkUpdate("org-1", data, mapping);

      expect(result.total).toBe(25);
      expect(result.updated).toBe(25);
      expect(result.skipped).toBe(0);
      // One UPDATE call per record (no snapshot → no existence probe).
      expect(mockUnsafe).toHaveBeenCalledTimes(25);
    });

    it("skips records missing the identifier or field column and counts them", async () => {
      mockUnsafe.mockResolvedValue([{ id: "row" }]);

      const data = [
        { hubspot_id: "123", new_amount: "5000" },
        { hubspot_id: "", new_amount: "3000" }, // no id
        { new_amount: "2000" }, // no id
        { hubspot_id: "789", new_amount: null }, // no value
        { hubspot_id: "456", new_amount: "1000" },
      ];

      const result = await applyBulkUpdate("org-1", data, mapping);

      expect(result.total).toBe(2); // only 123 and 456 are valid
      expect(result.updated).toBe(2);
      expect(result.skipped).toBe(3);
      // No UPDATE issued for the 3 invalid rows.
      expect(mockUnsafe).toHaveBeenCalledTimes(2);
    });

    it("handles an empty data array without issuing any query", async () => {
      const result = await applyBulkUpdate("org-1", [], mapping);
      expect(result.total).toBe(0);
      expect(result.updated).toBe(0);
      expect(mockUnsafe).not.toHaveBeenCalled();
    });
  });

  // ─── Real module behavior: object_type is scoped in emitted SQL ──

  describe("object_type scoping in emitted SQL", () => {
    it("applyBulkUpdate includes object_type in the UPDATE WHERE clause and params", async () => {
      mockUnsafe.mockResolvedValue([{ id: "row" }]);

      await applyBulkUpdate("org-1", [{ hubspot_id: "999", new_amount: "5" }], mapping);

      const [sql, params] = mockUnsafe.mock.calls[0];
      expect(String(sql)).toContain("object_type =");
      expect(params).toContain("deals");
      expect(params).toContain("999");
    });

    it("previewBulkUpdate includes object_type in the SELECT WHERE clause and params", async () => {
      mockUnsafe.mockResolvedValue([
        { record_name: "Acme deal", current_value: "100" },
      ]);

      await previewBulkUpdate("org-1", [{ hubspot_id: "999", new_amount: "5" }], mapping);

      const [sql, params] = mockUnsafe.mock.calls[0];
      expect(String(sql)).toContain("object_type =");
      expect(params).toContain("deals");
    });
  });

  // ─── Staleness guard (retained; params list grew with object_type) ──────

  describe("applyBulkUpdate staleness guard", () => {
    const staleMapping: BulkUpdateMapping = {
      identifierColumn: "hubspot_id",
      objectType: "deals",
      fieldColumn: "new_amount",
      targetField: "amount",
    };

    it("rejects the write when the record was modified locally after the snapshot was taken", async () => {
      // UPDATE ... WHERE last_modified_at <= snapshotAt finds no matching row
      // because the record changed (e.g. a newer HubSpot sync) after the snapshot.
      mockUnsafe.mockResolvedValueOnce([]);
      // Existence check confirms the record is still there (just stale), not deleted.
      mockUnsafe.mockResolvedValueOnce([{ 1: 1 }]);

      const data = [{ hubspot_id: "deal-1", new_amount: "5000" }];
      const snapshotAt = new Date("2026-06-01T00:00:00Z");

      const result = await applyBulkUpdate("org-1", data, staleMapping, snapshotAt);

      expect(result.updated).toBe(0);
      expect(result.staleSkipped).toBe(1);

      // Bound as an ISO string: the app's drizzle-wrapped client rejects a raw
      // Date parameter.
      const [sqlText, params] = mockUnsafe.mock.calls[0];
      expect(params).toContain(snapshotAt.toISOString());
      expect(sqlText).toContain("last_modified_at <= $5::timestamptz");
      for (const [, p] of mockUnsafe.mock.calls) {
        expect((p as unknown[]).some((v) => v instanceof Date)).toBe(false);
      }
    });

    it("applies the write when the record has not changed since the snapshot", async () => {
      mockUnsafe.mockResolvedValueOnce([{ id: "row-1" }]);

      const data = [{ hubspot_id: "deal-1", new_amount: "5000" }];
      const snapshotAt = new Date("2026-06-01T00:00:00Z");

      const result = await applyBulkUpdate("org-1", data, staleMapping, snapshotAt);

      expect(result.updated).toBe(1);
      expect(result.staleSkipped).toBe(0);
    });

    it("applies without a staleness check when no snapshotAt is provided (back-compat)", async () => {
      mockUnsafe.mockResolvedValueOnce([{ id: "row-1" }]);

      const data = [{ hubspot_id: "deal-1", new_amount: "5000" }];
      const result = await applyBulkUpdate("org-1", data, staleMapping);

      expect(result.updated).toBe(1);
      expect(result.staleSkipped).toBe(0);
    });
  });
});

// ─── applied records and one transaction ──────────────────
describe("applyBulkUpdate — applied records and atomicity", () => {
  const mapping: BulkUpdateMapping = {
    identifierColumn: "hubspot_id",
    objectType: "deals",
    fieldColumn: "new_amount",
    targetField: "amount",
  };

  it("returns exactly the records it wrote, with the value written", async () => {
    // fresh: UPDATE matches. stale: UPDATE matches nothing, existence probe finds it.
    mockUnsafe
      .mockResolvedValueOnce([{ id: "row-1" }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ 1: 1 }]);
    const result = await applyBulkUpdate(
      "org-1",
      [
        { hubspot_id: "fresh", new_amount: 100 },
        { hubspot_id: "stale", new_amount: "200" },
      ],
      mapping,
      new Date("2026-06-01T00:00:00Z")
    );
    expect(result.updated).toBe(1);
    expect(result.staleSkipped).toBe(1);
    expect(result.applied).toEqual([{ id: "fresh", value: "100" }]);
  });

  it("runs every UPDATE inside a single transaction", async () => {
    mockUnsafe.mockResolvedValue([{ id: "row" }]);
    const data = Array.from({ length: 12 }, (_, i) => ({ hubspot_id: `d-${i}`, new_amount: "1" }));
    await applyBulkUpdate("org-1", data, mapping);
    expect(mockBegin).toHaveBeenCalledTimes(1);
  });

  it("a failure mid-batch rolls the whole apply back and reports nothing applied", async () => {
    mockUnsafe.mockResolvedValueOnce([{ id: "row-1" }]).mockRejectedValueOnce(new Error("invalid byte sequence"));
    const result = await applyBulkUpdate(
      "org-1",
      [
        { hubspot_id: "a", new_amount: "1" },
        { hubspot_id: "b", new_amount: "2" },
        { hubspot_id: "c", new_amount: "3" },
      ],
      mapping
    );
    expect(result.updated).toBe(0);
    expect(result.applied).toEqual([]);
    expect(result.failed).toBe(3);
    expect(result.errors.join(" ")).toMatch(/rolled back/i);
    expect(result.errors.join(" ")).toContain("b");
  });
});
