import { describe, it, expect, beforeAll, afterAll } from "vitest";
import postgres from "postgres";
import { dryRunRecipe } from "./engine";
import type { RecipeConfig } from "@/types";

/**
 * Integration test proving the statement-timeout mechanism for recipe execution.
 *
 * Runs against the real dev Postgres — mocking the client cannot exercise the
 * connection-pool + transaction semantics that make `SET LOCAL` work or not.
 *
 * Two claims are proven here, both required by 
 *   (a) THE NO-OP (reconciliation evidence for): issuing
 *       `SET LOCAL statement_timeout` as its own statement OUTSIDE a
 *       transaction on a pooled client does NOT bound a subsequent query.
 *       Postgres discards the LOCAL setting at statement end (there is no
 *       surrounding transaction to scope it to), and postgres.js may route
 *       the next query onto a different pooled connection entirely. A
 *       `pg_sleep(2)` runs to completion despite a nominal 500ms timeout.
 *   (b) THE FIX: the same `SET LOCAL` issued as the first statement INSIDE an
 *       explicit `client.begin(...)` transaction DOES bound the query — the
 *       `pg_sleep(2)` is cancelled with Postgres SQLSTATE 57014.
 */

const DATABASE_URL =
  process.env.DATABASE_URL ??
  "postgresql://revops:revops_dev_password@localhost:5433/revops";

// Pool of >1 so the no-op case can demonstrate the cross-connection hazard;
// the fix must hold regardless of pool size.
const client = postgres(DATABASE_URL, { max: 3 });

beforeAll(async () => {
  // Fail loudly if the dev DB is unreachable rather than silently passing.
  await client.unsafe("SELECT 1");
});

afterAll(async () => {
  await client.end();
});

describe("recipe statement timeout mechanism", () => {
  it("OLD PATTERN (no-op): SET LOCAL outside a transaction does NOT bound a slow query", async () => {
    // Mirror the previous code path exactly: two separate top-level
    // statements on the pooled client.
    await client.unsafe("SET LOCAL statement_timeout = '500'");

    const start = Date.now();
    const rows = await client.unsafe("SELECT pg_sleep(2) AS slept");
    const elapsed = Date.now() - start;

    // The sleep completed — the 500ms timeout never applied.
    expect(Array.isArray(rows)).toBe(true);
    expect(elapsed).toBeGreaterThan(1500);
  }, 15000);

  it("NEW MECHANISM: SET LOCAL as first statement inside client.begin() DOES abort a slow query with 57014", async () => {
    const start = Date.now();
    let caught: unknown;

    try {
      await client.begin(async (tx) => {
        await tx.unsafe("SET LOCAL statement_timeout = '500'");
        return tx.unsafe("SELECT pg_sleep(2) AS slept");
      });
    } catch (err) {
      caught = err;
    }

    const elapsed = Date.now() - start;
    const msg = caught instanceof Error ? caught.message : String(caught);

    expect(caught).toBeDefined();
    // Postgres cancels with SQLSTATE 57014 "canceling statement due to statement timeout".
    expect(
      msg.includes("statement timeout") ||
        msg.includes("canceling statement due to statement timeout") ||
        msg.includes("57014")
    ).toBe(true);
    // Aborted near the 500ms bound, nowhere near the 2s sleep.
    expect(elapsed).toBeLessThan(1500);
  }, 15000);
});

describe("dryRunRecipe timeout translation", () => {
  const config: RecipeConfig = {
    baseObject: "deals",
    joins: [],
    fields: [{ object: "deals", property: "amount", alias: "amount" }],
    computedFields: [],
    filters: { operator: "AND", rules: [] } as unknown as RecipeConfig["filters"],
    groupBy: [],
    orderBy: [],
    aggregations: [],
    having: null,
    limit: null,
    schedule: null,
    changeAlertThreshold: null,
  };

  it("surfaces friendly guidance (not a raw 57014) when the preview probe times out", async () => {
    // Stub client: base-object count returns data (so we reach the preview
    // step), then the bounded preview COUNT throws a Postgres timeout — the
    // exact shape the transactional SET LOCAL produces on a real slow join.
    let call = 0;
    const stub = {
      unsafe: async () => {
        call += 1;
        // First call: base object COUNT — report rows exist.
        return [{ cnt: "100" }];
      },
      begin: async <T>(cb: (tx: { unsafe: (...a: unknown[]) => Promise<unknown[]> }) => Promise<T>): Promise<T> => {
        void call;
        return cb({
          unsafe: async (q: unknown) => {
            if (String(q).includes("SET LOCAL")) return [];
            const err = new Error(
              "canceling statement due to statement timeout"
            ) as Error & { code?: string };
            err.code = "57014";
            throw err;
          },
        });
      },
    };

    const result = await dryRunRecipe(config, "org-1", stub as unknown as Parameters<typeof dryRunRecipe>[2]);

    expect(result.valid).toBe(false);
    const joined = result.errors.join(" ");
    expect(joined).toContain("took too long");
    // The raw SQLSTATE / driver text must not leak to the user.
    expect(joined).not.toContain("57014");
    expect(joined).not.toContain("canceling statement");
  });
});
