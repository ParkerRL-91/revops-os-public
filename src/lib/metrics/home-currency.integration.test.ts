import { describe, it, expect, beforeAll, afterAll } from "vitest";
import postgres from "postgres";
import { dealAmountHomeCurrencySql } from "./home-currency";

/**
 * Real-DB behavioral proof for 
 *
 * Two deals in a throwaway org:
 *   - a USD deal with amount=100 and NO amount_in_home_currency (pre-backfill row)
 *   - a GBP deal with amount=100 AND amount_in_home_currency=170 (post-backfill row)
 *
 * The home currency is USD, so the true total is 100 + 170 = 270.
 *
 * The pre-fix expression `amount × COALESCE(hs_exchange_rate, 1)` summed both
 * at face value (100 + 100 = 200) because hs_exchange_rate is blank. The helper
 * prefers amount_in_home_currency where present, yielding 270. This test would
 * fail at 200 against the old expression and passes at 270 with the helper.
 */

const DATABASE_URL =
  process.env.DATABASE_URL ??
  "postgresql://revops:revops_dev_password@localhost:5433/revops";

const client = postgres(DATABASE_URL, { max: 2 });

let orgId: string;

beforeAll(async () => {
  await client.unsafe("SELECT 1");
  const rows = await client.unsafe(
    `INSERT INTO organizations
       (name, hub_id, access_token_encrypted, refresh_token_encrypted, token_expires_at)
     VALUES ($1, $2, 'x', 'y', now())
     RETURNING id`,
    ["FX test org", `fx-test-${Date.now()}`],
  );
  orgId = (rows[0] as unknown as { id: string }).id;

  // postgres.js serializes a JS object straight into a jsonb column; passing a
  // JSON.stringify'd string instead double-encodes it as a jsonb *string*
  // scalar (properties->>'amount' would then read NULL).
  await client.unsafe(
    `INSERT INTO crm_objects (org_id, object_type, hubspot_id, properties)
     VALUES
       ($1, 'deals', 'cad-1', $2),
       ($1, 'deals', 'gbp-1', $3)`,
    [
      orgId,
      // USD deal, home currency, no precomputed home field (pre-backfill).
      { amount: "100", deal_currency_code: "USD" },
      // GBP deal: 100 GBP == 170 USD, home value already synced.
      { amount: "100", deal_currency_code: "GBP", amount_in_home_currency: "170" },
    ] as never[],
  );
});

afterAll(async () => {
  if (orgId) {
    await client.unsafe(`DELETE FROM crm_objects WHERE org_id = $1`, [orgId]);
    await client.unsafe(`DELETE FROM organizations WHERE id = $1`, [orgId]);
  }
  await client.end();
});

describe("dealAmountHomeCurrencySql — real-DB home-currency sum", () => {
  it("sums mixed-currency deals in home currency (270), not at face value (200)", async () => {
    const rows = await client.unsafe(
      `SELECT COALESCE(SUM(${dealAmountHomeCurrencySql()}), 0) AS total
         FROM crm_objects
        WHERE org_id = $1 AND object_type = 'deals'`,
      [orgId],
    );
    expect(Number((rows[0] as unknown as { total: string }).total)).toBe(270);
  });

  it("the pre-fix amount × fx expression would have summed only 200 (documents the bug)", async () => {
    const rows = await client.unsafe(
      `SELECT COALESCE(SUM(
         NULLIF(properties->>'amount', '')::numeric
         * COALESCE(NULLIF(properties->>'hs_exchange_rate', '')::numeric, 1)
       ), 0) AS total
         FROM crm_objects
        WHERE org_id = $1 AND object_type = 'deals'`,
      [orgId],
    );
    expect(Number((rows[0] as unknown as { total: string }).total)).toBe(200);
  });
});
