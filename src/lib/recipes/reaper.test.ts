import { describe, it, expect, vi } from "vitest";
import {
  reapStuckRuns,
  reapStuckRunsForRecipe,
  reapStuckRecipeStatuses,
  deleteExpiredRuns,
  STUCK_RUN_MAX_AGE_MS,
} from "./reaper";

/**
 * Unit-level coverage of the stuck-run reaper and started_at-keyed TTL sweep.
 * The SQL is exercised against a real DB in cron.integration.test.ts; here we
 * assert the query text and bind values so a regression in the WHERE keys
 * (the completed_at-keyed TTL bug class) is caught cheaply.
 */

function captureClient() {
  const calls: { sql: string; params: unknown[] }[] = [];
  const client = {
    unsafe: vi.fn(async (sql: string, params: unknown[]) => {
      calls.push({ sql, params });
      return [{ id: "r1" }, { id: "r2" }];
    }),
  };
  return { client, calls };
}

describe("reapStuckRuns", () => {
  it("marks only status='running' rows older than the max age as failed, keyed on started_at", async () => {
    const { client, calls } = captureClient();
    const now = new Date("2026-07-02T12:00:00.000Z");

    const { reaped } = await reapStuckRuns(client as never, now);

    expect(reaped).toBe(2);
    const { sql, params } = calls[0];
    expect(sql).toContain("status = 'running'");
    expect(sql).toContain("started_at <");
    expect(sql).toContain("status = 'error'");
    expect(sql).toContain("run abandoned");
    // completed_at is set so the reaped run can later age out of the TTL sweep.
    expect(sql).toContain("completed_at = $1");
    // cutoff = now - STUCK_RUN_MAX_AGE_MS
    const expectedCutoff = new Date(now.getTime() - STUCK_RUN_MAX_AGE_MS).toISOString();
    expect(params).toEqual([now.toISOString(), expectedCutoff]);
  });

  it("returns reaped: 0 when nothing matches", async () => {
    const client = { unsafe: vi.fn(async () => []) };
    const { reaped } = await reapStuckRuns(client as never);
    expect(reaped).toBe(0);
  });
});

describe("deleteExpiredRuns", () => {
  it("deletes runs past TTL keyed on started_at (not completed_at) so NULL-completed runs are cleaned", async () => {
    const { client, calls } = captureClient();
    const cutoff = new Date("2026-06-01T00:00:00.000Z");

    const deleted = await deleteExpiredRuns(client as never, "rec-1", "org-1", cutoff);

    expect(deleted).toBe(2);
    const { sql, params } = calls[0];
    expect(sql).toContain("DELETE FROM recipe_runs");
    expect(sql).toContain("started_at < $3");
    // Must NOT gate on completed_at — that was the bug that let stuck runs survive.
    expect(sql).not.toContain("completed_at");
    expect(params).toEqual(["rec-1", "org-1", cutoff.toISOString()]);
  });
});

describe("reapStuckRunsForRecipe", () => {
  it("reaps only this recipe's stuck runs, with the same age bound as the global reaper", async () => {
    const { client, calls } = captureClient();
    const now = new Date("2026-07-02T12:00:00.000Z");

    const { reaped } = await reapStuckRunsForRecipe(client as never, "rec-9", now);

    expect(reaped).toBe(2);
    const { sql, params } = calls[0];
    expect(sql).toContain("status = 'running'");
    expect(sql).toContain("started_at < $2");
    expect(sql).toContain("recipe_id = $3");
    expect(sql).toContain("run abandoned");
    const expectedCutoff = new Date(now.getTime() - STUCK_RUN_MAX_AGE_MS).toISOString();
    expect(params).toEqual([now.toISOString(), expectedCutoff, "rec-9"]);
  });
});

describe("reapStuckRecipeStatuses", () => {
  it("moves recipes stuck at last_run_status 'running' with no running run left to 'error'", async () => {
    const { client, calls } = captureClient();
    const now = new Date("2026-07-02T12:00:00.000Z");

    const corrected = await reapStuckRecipeStatuses(client as never, now);

    expect(corrected).toBe(2);
    const { sql, params } = calls[0];
    expect(sql).toContain("UPDATE recipes");
    expect(sql).toContain("last_run_status = 'error'");
    expect(sql).toMatch(/last_run_error = '[^']+'/);
    expect(sql).toContain("WHERE last_run_status = 'running'");
    expect(sql).toMatch(/NOT EXISTS \(\s*SELECT 1 FROM recipe_runs r\s+WHERE r\.recipe_id = recipes\.id AND r\.status = 'running'\s*\)/);
    expect(params).toEqual([now.toISOString()]);
  });

  it("reapStuckRuns also corrects recipe statuses after reaping runs", async () => {
    const { client, calls } = captureClient();
    await reapStuckRuns(client as never, new Date("2026-07-02T12:00:00.000Z"));
    expect(calls).toHaveLength(2);
    expect(calls[0].sql).toContain("UPDATE recipe_runs");
    expect(calls[1].sql).toContain("UPDATE recipes");
  });
});
