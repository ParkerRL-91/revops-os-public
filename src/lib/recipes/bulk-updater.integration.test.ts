// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type postgres from "postgres";
import {
  bindAppDb,
  createTestDatabase,
  hasTestDb,
  seedCrmObjects,
  seedOrg,
  type TestDatabase,
} from "@/test/test-db";

/**
 * Real-Postgres proofs for applyBulkUpdate, through the app's own drizzle-wrapped
 * client (@/lib/db bound to a fresh migrated database). A mocked client cannot
 * prove the SQL predicates, and a plain postgres.js client hides parameter
 * serialization the drizzle wrapper changes (a raw Date
 * parameter throws through the app client).
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/lib/recipes/bulk-updater.integration.test.ts
 */

let t: TestDatabase;
let sql: postgres.Sql;
let ORG_ID: string;
const SHARED_ID = "999";

async function loadUpdater() {
  return import("./bulk-updater");
}

beforeAll(async () => {
  if (!hasTestDb) return;
  t = await createTestDatabase("bulk_updater");
  sql = t.sql;
  await bindAppDb(t.url);
  ORG_ID = await seedOrg(sql);

  // A deal and a contact that share hubspot_id 999 in the same org.
  await sql`
    INSERT INTO crm_objects (org_id, object_type, hubspot_id, properties)
    VALUES
      (${ORG_ID}, 'deals',    ${SHARED_ID}, ${sql.json({ dealname: "Shared-ID Deal", amount: "1000" })}),
      (${ORG_ID}, 'contacts', ${SHARED_ID}, ${sql.json({ email: "shared@example.com", amount: "1000" })})
  `;
}, 120_000);

afterAll(async () => {
  if (!hasTestDb) return;
  const { client } = await import("@/lib/db");
  await client.end({ timeout: 5 });
  await t.drop();
});

describe.skipIf(!hasTestDb)("applyBulkUpdate object_type scoping (real DB)", () => {
  it("writes only the deal row when a deal and contact share a hubspot_id", async () => {
    const { applyBulkUpdate } = await loadUpdater();

    const result = await applyBulkUpdate(
      ORG_ID,
      [{ hubspot_id: SHARED_ID, new_amount: "5000" }],
      {
        identifierColumn: "hubspot_id",
        objectType: "deals",
        fieldColumn: "new_amount",
        targetField: "amount",
      }
    );

    expect(result.updated).toBe(1);

    const rows = await sql.unsafe(
      `SELECT object_type, properties->>'amount' AS amount
       FROM crm_objects
       WHERE org_id = $1 AND hubspot_id = $2
       ORDER BY object_type`,
      [ORG_ID, SHARED_ID]
    );

    const byType = Object.fromEntries(
      rows.map((r) => [r.object_type, r.amount])
    );

    // The deal was updated; the contact (same hubspot_id) was left untouched.
    expect(byType.deals).toBe("5000");
    expect(byType.contacts).toBe("1000");
  }, 30_000); // the first test pays the dynamic import of @/lib/db on a loaded machine
});

// every local UPDATE runs in one transaction, so a failure part way
// through a batch leaves every record as it was (before, the rows before the
// failure stayed written while the response reported a partial failure).
describe.skipIf(!hasTestDb)("applyBulkUpdate atomicity (real DB)", () => {
  it("a mid-batch failure applies nothing", async () => {
    const { applyBulkUpdate } = await loadUpdater();
    await sql`
      INSERT INTO crm_objects (org_id, object_type, hubspot_id, properties)
      VALUES
        (${ORG_ID}, 'deals', 'tx-1', ${sql.json({ dealname: "Tx One", amount: "1" })}),
        (${ORG_ID}, 'deals', 'tx-2', ${sql.json({ dealname: "Tx Two", amount: "2" })})
    `;

    // Postgres rejects a NUL byte in text, so the second UPDATE fails.
    const result = await applyBulkUpdate(
      ORG_ID,
      [
        { hubspot_id: "tx-1", new_amount: "100" },
        { hubspot_id: "tx-2", new_amount: "bad\u0000value" },
      ],
      { identifierColumn: "hubspot_id", objectType: "deals", fieldColumn: "new_amount", targetField: "amount" }
    );

    expect(result.updated).toBe(0);
    expect(result.applied).toEqual([]);
    const rows = await sql.unsafe(
      `SELECT hubspot_id, properties->>'amount' AS amount FROM crm_objects
       WHERE org_id = $1 AND hubspot_id IN ('tx-1', 'tx-2') ORDER BY hubspot_id`,
      [ORG_ID]
    );
    expect(rows.map((r) => [r.hubspot_id, r.amount])).toEqual([
      ["tx-1", "1"],
      ["tx-2", "2"],
    ]);
  }, 30_000);
});

// Regression: the staleness guard (snapshotAt from a preview) passed a
// raw Date to unsafe(). The app's drizzle-wrapped client rejects that, and with
// the single transaction every apply from the UI rolled back as "0 updated,
// N failed". A stale row must be skipped and the fresh row written.
describe.skipIf(!hasTestDb)("applyBulkUpdate staleness guard through the app client (real DB)", () => {
  it("writes the fresh row and skips the row modified after the snapshot", async () => {
    const { applyBulkUpdate } = await loadUpdater();
    const now = Date.now();
    await seedCrmObjects(sql, ORG_ID, "deals", [
      { hubspotId: "fresh", properties: { dealname: "Fresh", amount: "10" }, lastModifiedAt: new Date(now - 2 * 3600_000) },
      { hubspotId: "stale", properties: { dealname: "Stale", amount: "20" }, lastModifiedAt: new Date(now) },
    ]);

    const result = await applyBulkUpdate(
      ORG_ID,
      [
        { hubspot_id: "fresh", new_amount: "111" },
        { hubspot_id: "stale", new_amount: "222" },
      ],
      { identifierColumn: "hubspot_id", objectType: "deals", fieldColumn: "new_amount", targetField: "amount" },
      new Date(now - 3600_000)
    );

    expect(result.errors.filter((e) => e.includes("rolled back"))).toEqual([]);
    expect(result.updated).toBe(1);
    expect(result.staleSkipped).toBe(1);
    expect(result.failed).toBe(0);
    expect(result.applied).toEqual([{ id: "fresh", value: "111" }]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toContain("stale");
    expect(result.errors[0]).toContain("modified more recently");

    const rows = await sql.unsafe(
      `SELECT hubspot_id, properties->>'amount' AS amount FROM crm_objects
       WHERE org_id = $1 AND object_type = 'deals' AND hubspot_id IN ('fresh', 'stale') ORDER BY hubspot_id`,
      [ORG_ID]
    );
    expect(rows.map((r) => [r.hubspot_id, r.amount])).toEqual([
      ["fresh", "111"],
      ["stale", "20"],
    ]);
  }, 30_000);
});
