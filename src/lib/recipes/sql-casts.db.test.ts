// @vitest-environment node
/**
 * The text-to-type casts in engine.ts, evaluated by real Postgres. A string assertion would
 * only prove the SQL looks right; the point of these helpers is that bad input yields NULL
 * instead of aborting the whole query, which only the database can confirm.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/lib/recipes/sql-casts.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, hasTestDb, type TestDatabase } from "@/test/test-db";
import { sqlBoolean, sqlNumber, sqlText, sqlTimestamp } from "./engine";

describe.skipIf(!hasTestDb)("recipes SQL casts", () => {
  let t: TestDatabase;

  beforeAll(async () => {
    t = await createTestDatabase("revops_sql_casts", { migrate: false });
  }, 120_000);

  afterAll(async () => {
    await t?.drop();
  });

  async function evalExpr(expr: (input: string) => string, value: string | null): Promise<unknown> {
    const [row] = await t.sql.unsafe<{ v: unknown }[]>(`SELECT ${expr("$1::text")} AS v`, [value]);
    return row.v;
  }

  it("sqlText trims and turns blanks into NULL", async () => {
    expect(await evalExpr(sqlText, "  Acme  ")).toBe("Acme");
    expect(await evalExpr(sqlText, "   ")).toBeNull();
    expect(await evalExpr(sqlText, null)).toBeNull();
  });

  it("sqlNumber parses numbers and returns NULL for garbage", async () => {
    expect(Number(await evalExpr(sqlNumber, " 1234567.89 "))).toBe(1234567.89);
    expect(Number(await evalExpr(sqlNumber, "-2.5e3"))).toBe(-2500);
    expect(await evalExpr(sqlNumber, "12abc")).toBeNull();
    expect(await evalExpr(sqlNumber, "")).toBeNull();
  });

  it("sqlTimestamp accepts ISO dates and epoch ms and rejects impossible days", async () => {
    const iso = (await evalExpr(sqlTimestamp, "2026-03-15T10:00:00Z")) as Date;
    expect(iso.toISOString()).toBe("2026-03-15T10:00:00.000Z");
    const epoch = (await evalExpr(sqlTimestamp, "1773568800000")) as Date;
    expect(epoch.toISOString()).toBe("2026-03-15T10:00:00.000Z");
    expect(await evalExpr(sqlTimestamp, "2026-02-30")).toBeNull();
    expect(await evalExpr(sqlTimestamp, "next tuesday")).toBeNull();
  });

  it("sqlBoolean maps HubSpot flags and returns NULL otherwise", async () => {
    expect(await evalExpr(sqlBoolean, "true")).toBe(true);
    expect(await evalExpr(sqlBoolean, " NO ")).toBe(false);
    expect(await evalExpr(sqlBoolean, "maybe")).toBeNull();
  });
});
