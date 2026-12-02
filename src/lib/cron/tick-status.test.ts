import { describe, expect, it } from "vitest";
import {
  CRON_TICK_STATUS_FIELDS,
  RECIPE_CRON_ENDPOINT,
  RECIPE_CRON_LEASE_TTL_MS,
  RECIPE_TICK_READ_ERROR,
  describeRecipeTick,
  parseCronTickStatusEntry,
  parseCronTickStatusRow,
  recipeTickBox,
  recipeTickForOrg,
  recipeTickPayloadFromRow,
  type CronTickStatus,
} from "./tick-status";

describe("recipeTickForOrg", () => {
  it("returns null when no tick status has been recorded", () => {
    expect(recipeTickForOrg(undefined, "org-a")).toBeNull();
  });

  it("exposes only the viewing org's deferred count, never other orgs' ids", () => {
    const view = recipeTickForOrg(
      {
        lastSkippedAt: "2026-11-07T10:20:00.000Z",
        lastSkipReason: "another recipe tick already held the lease",
        lastSkipLeaseUntil: "2026-11-07T10:21:30.000Z",
        lastTickAt: "2026-11-07T10:15:00.000Z",
        lastDeferredCount: 7,
        lastDeferredByOrg: { "org-a": 3, "org-b": 4 },
      },
      "org-a"
    );
    expect(view).toEqual({
      lastSkippedAt: "2026-11-07T10:20:00.000Z",
      lastSkipReason: "another recipe tick already held the lease",
      lastSkipLeaseUntil: "2026-11-07T10:21:30.000Z",
      lastTickAt: "2026-11-07T10:15:00.000Z",
      deferredCount: 3,
      unfinishedTickStartedAt: null,
      lastTickStale: false,
    });
    expect(JSON.stringify(view)).not.toContain("org-b");
  });

  it("reports zero deferred for an org that had nothing deferred on the last tick", () => {
    expect(recipeTickForOrg({ lastTickAt: "2026-11-07T10:15:00.000Z", lastDeferredByOrg: { "org-b": 4 } }, "org-a"))
      .toEqual({
        lastSkippedAt: null,
        lastSkipReason: null,
        lastSkipLeaseUntil: null,
        lastTickAt: "2026-11-07T10:15:00.000Z",
        deferredCount: 0,
        unfinishedTickStartedAt: null,
        lastTickStale: false,
      });
  });

  it("drops a skip that a later clean tick superseded, so one benign overlap does not stay on the page", () => {
    const view = recipeTickForOrg(
      {
        lastSkippedAt: "2026-11-07T10:00:00.000Z",
        lastSkipReason: "another recipe tick already held the lease",
        lastSkipLeaseUntil: "2026-11-07T10:01:30.000Z",
        lastTickAt: "2026-11-07T10:00:05.000Z",
        lastDeferredByOrg: {},
      },
      "org-a"
    );
    expect(view).toEqual({
      lastSkippedAt: null,
      lastSkipReason: null,
      lastSkipLeaseUntil: null,
      lastTickAt: "2026-11-07T10:00:05.000Z",
      deferredCount: 0,
      unfinishedTickStartedAt: null,
      lastTickStale: false,
    });
    const lines = describeRecipeTick(view, (iso) => `<${iso}>`);
    expect(lines.some((l) => /skipped/i.test(l))).toBe(false);
    expect(lines).toEqual(["The last recipe tick at <2026-11-07T10:00:05.000Z> ran every due recipe within its time budget."]);
  });

  it("drops a skip recorded at the same instant as the last clean tick (only a strictly later skip counts)", () => {
    const at = "2026-11-07T10:00:00.000Z";
    expect(recipeTickForOrg({ lastSkippedAt: at, lastSkipReason: "x", lastTickAt: at }, "org-a")?.lastSkippedAt).toBeNull();
  });

  it("keeps a skip recorded after the last clean tick", () => {
    const view = recipeTickForOrg(
      {
        lastTickAt: "2026-11-07T10:00:00.000Z",
        lastSkippedAt: "2026-11-07T10:05:00.000Z",
        lastSkipReason: "another recipe tick already held the lease",
        lastSkipLeaseUntil: "2026-11-07T10:06:30.000Z",
      },
      "org-a"
    );
    expect(view?.lastSkippedAt).toBe("2026-11-07T10:05:00.000Z");
    expect(view?.lastSkipReason).toBe("another recipe tick already held the lease");
    expect(view?.lastSkipLeaseUntil).toBe("2026-11-07T10:06:30.000Z");
  });

  it("keeps a skip when no clean tick has ever been recorded", () => {
    const view = recipeTickForOrg(
      { lastSkippedAt: "2026-11-07T10:05:00.000Z", lastSkipReason: "another recipe tick already held the lease" },
      "org-a"
    );
    expect(view?.lastSkippedAt).toBe("2026-11-07T10:05:00.000Z");
    expect(view?.lastSkipReason).toBe("another recipe tick already held the lease");
    expect(view?.lastSkipLeaseUntil).toBeNull();
  });

  it("treats skip fields a clean tick nulled out as no skip", () => {
    expect(
      recipeTickForOrg({ lastSkippedAt: null, lastSkipReason: null, lastSkipLeaseUntil: null, lastTickAt: "2026-11-07T10:00:00.000Z" }, "org-a")
    ).toEqual({
      lastSkippedAt: null,
      lastSkipReason: null,
      lastSkipLeaseUntil: null,
      lastTickAt: "2026-11-07T10:00:00.000Z",
      deferredCount: 0,
      unfinishedTickStartedAt: null,
      lastTickStale: false,
    });
  });
});

describe("describeRecipeTick", () => {
  const fmt = (iso: string) => `<${iso}>`;

  it("says so when no recipe tick has been recorded, instead of rendering nothing", () => {
    expect(describeRecipeTick(null, fmt)).toEqual([
      "No recipe cron tick has been recorded yet, so there is no skip or deferral to report.",
    ]);
    expect(describeRecipeTick(undefined, fmt)).toHaveLength(1);
  });

  it("describes a skipped tick in one plain sentence with the lease expiry formatted by the caller", () => {
    const lines = describeRecipeTick(
      {
        lastSkippedAt: "2026-11-07T10:20:00.000Z",
        lastSkipReason: "another recipe tick already held the lease",
        lastSkipLeaseUntil: "2026-11-07T10:21:30.000Z",
        lastTickAt: "2026-11-07T10:15:00.000Z",
        deferredCount: 2,
        unfinishedTickStartedAt: null,
        lastTickStale: false,
      },
      fmt
    );
    expect(lines).toEqual([
      "A recipe tick was skipped at <2026-11-07T10:20:00.000Z> because another recipe tick already held the lease until <2026-11-07T10:21:30.000Z>.",
      "2 recipes were deferred to the next tick because the last recipe tick at <2026-11-07T10:15:00.000Z> ran out of its time budget.",
    ]);
    expect(lines.join(" ")).not.toMatch(/\d+-[0-9a-f]{8}/);
  });

  it("omits the until clause when the lease expiry is unknown", () => {
    expect(
      describeRecipeTick(
        { lastSkippedAt: "2026-11-07T10:20:00.000Z", lastSkipReason: "another recipe tick already held the lease", lastSkipLeaseUntil: null, lastTickAt: null, deferredCount: 0, unfinishedTickStartedAt: null, lastTickStale: false },
        fmt
      )
    ).toEqual(["A recipe tick was skipped at <2026-11-07T10:20:00.000Z> because another recipe tick already held the lease."]);
  });

  it("uses the singular for one deferred recipe and reports a clean last tick", () => {
    expect(
      describeRecipeTick({ lastSkippedAt: null, lastSkipReason: null, lastSkipLeaseUntil: null, lastTickAt: "2026-11-07T10:15:00.000Z", deferredCount: 1, unfinishedTickStartedAt: null, lastTickStale: false }, fmt)
    ).toEqual(["1 recipe was deferred to the next tick because the last recipe tick at <2026-11-07T10:15:00.000Z> ran out of its time budget."]);
    expect(
      describeRecipeTick({ lastSkippedAt: null, lastSkipReason: null, lastSkipLeaseUntil: null, lastTickAt: "2026-11-07T10:15:00.000Z", deferredCount: 0, unfinishedTickStartedAt: null, lastTickStale: false }, fmt)
    ).toEqual(["The last recipe tick at <2026-11-07T10:15:00.000Z> ran every due recipe within its time budget."]);
  });
});

const ORG = "org-a";
const STALE_MS = 30 * 60_000;
const ERROR_SUFFIX = "so recipe tick skips and deferrals cannot be shown until the next completed tick rewrites it.";
const validEntry: CronTickStatus = {
  lastTickAt: "2026-11-07T10:00:05.000Z",
  lastDeferredCount: 0,
  lastDeferredByOrg: {},
  lastSkippedAt: null,
  lastSkipReason: null,
  lastSkipLeaseUntil: null,
};
const rowOf = (entry: unknown) => JSON.stringify({ [RECIPE_CRON_ENDPOINT]: entry });
const at = (iso: string, plusMs: number) => new Date(Date.parse(iso) + plusMs);

describe("parseCronTickStatusRow: an unreadable row is an error, only an absent row is empty (status read)", () => {
  it("treats a missing row as no status", () => {
    expect(parseCronTickStatusRow(null)).toEqual({ ok: true, value: {} });
    expect(parseCronTickStatusRow(undefined)).toEqual({ ok: true, value: {} });
  });

  it("rejects a value that is not valid JSON instead of returning an empty map", () => {
    expect(parseCronTickStatusRow("{not json")).toEqual({
      ok: false,
      error: `The stored recipe cron tick status is not valid JSON, ${ERROR_SUFFIX}`,
    });
    expect(parseCronTickStatusRow("")).toMatchObject({ ok: false });
  });

  it("rejects an array, null or a scalar row", () => {
    for (const value of ["[]", "[{\"lastTickAt\":\"2026-11-07T10:00:00.000Z\"}]", "null", "42", "\"text\""]) {
      expect(parseCronTickStatusRow(value)).toEqual({
        ok: false,
        error: `The stored recipe cron tick status is not a JSON object, ${ERROR_SUFFIX}`,
      });
    }
  });
});

describe("parseCronTickStatusEntry: one validator for every CronTickStatus field (status read)", () => {
  it("accepts a well-formed entry and an absent one", () => {
    expect(parseCronTickStatusEntry(validEntry)).toEqual({ ok: true, value: validEntry });
    expect(parseCronTickStatusEntry(undefined)).toEqual({ ok: true, value: undefined });
  });

  it("rejects an entry that is not an object", () => {
    for (const entry of [null, [], "x", 3]) {
      expect(parseCronTickStatusEntry(entry)).toEqual({
        ok: false,
        error: `The stored recipe cron tick entry is not a JSON object, ${ERROR_SUFFIX}`,
      });
    }
  });

  const bad: [keyof CronTickStatus, unknown, string][] = [
    ["lastTickAt", 1731000000000, "an ISO timestamp"],
    ["lastTickAt", "yesterday", "an ISO timestamp"],
    ["lastSkippedAt", 5, "an ISO timestamp"],
    ["lastSkipLeaseUntil", {}, "an ISO timestamp"],
    ["lastSkipReason", 12, "text"],
    ["lastDeferredCount", "3", "a non-negative whole number"],
    ["lastDeferredCount", -1, "a non-negative whole number"],
    ["lastDeferredCount", 1.5, "a non-negative whole number"],
    ["lastDeferredByOrg", "org-a", "a map of org ids to non-negative whole numbers"],
    ["lastDeferredByOrg", [3], "a map of org ids to non-negative whole numbers"],
    ["lastDeferredByOrg", { "org-b": "4" }, "a map of org ids to non-negative whole numbers"],
    ["lastDeferredByOrg", { "org-b": Number.NaN }, "a map of org ids to non-negative whole numbers"],
  ];
  it.each(bad)("rejects %s = %j with an error naming the field but not its value", (field, value, expected) => {
    const result = parseCronTickStatusEntry({ ...validEntry, [field]: value });
    expect(result).toEqual({
      ok: false,
      error: `The stored recipe cron tick field ${field} is not ${expected}, ${ERROR_SUFFIX}`,
    });
    if (!result.ok) expect(result.error).not.toContain("org-b");
  });

  it("ignores keys it does not know, so an older or newer writer's extra field does not break the page", () => {
    expect(parseCronTickStatusEntry({ ...validEntry, lastDeferredAt: "2026-11-07T10:00:00.000Z" })).toEqual({
      ok: true,
      value: validEntry,
    });
  });

  it("guard: every CronTickStatus field has a validator, so a new 'last X' field cannot reach the page unvalidated", () => {
    // Required<CronTickStatus> makes tsc fail here when a field is added to the interface without this fixture.
    const everyField: Required<CronTickStatus> = {
      lastSkippedAt: "2026-11-07T10:00:00.000Z",
      lastSkipReason: "another recipe tick already held the lease",
      lastSkipLeaseUntil: "2026-11-07T10:01:30.000Z",
      lastTickAt: "2026-11-07T10:00:05.000Z",
      lastDeferredCount: 1,
      lastDeferredByOrg: { [ORG]: 1 },
    };
    expect(Object.keys(CRON_TICK_STATUS_FIELDS).sort()).toEqual(Object.keys(everyField).sort());
    expect(parseCronTickStatusEntry(everyField)).toEqual({ ok: true, value: everyField });
    for (const key of Object.keys(everyField)) {
      expect(parseCronTickStatusEntry({ ...everyField, [key]: { wrong: true } }), key).toMatchObject({ ok: false });
    }
  });
});

describe("recipeTickPayloadFromRow: the status API's recipe tick slice (status read)", () => {
  const now = at("2026-11-07T10:00:05.000Z", 60_000);
  const opts = { now, staleAfterMs: STALE_MS };

  it("returns no tick and no error only when the row or the recipe entry is genuinely absent", () => {
    expect(recipeTickPayloadFromRow(null, ORG, opts)).toEqual({ recipeTick: null, recipeTickError: null });
    expect(recipeTickPayloadFromRow(JSON.stringify({ "/api/other/cron": {} }), ORG, opts)).toEqual({
      recipeTick: null,
      recipeTickError: null,
    });
  });

  it("turns a corrupt row, an array row or a malformed entry into recipeTickError, never a null tick with no error", () => {
    for (const row of ["{not json", "[]", rowOf([]), rowOf({ ...validEntry, lastTickAt: 5 }), rowOf({ ...validEntry, lastDeferredByOrg: "x" })]) {
      const payload = recipeTickPayloadFromRow(row, ORG, opts);
      expect(payload.recipeTick, row).toBeNull();
      expect(payload.recipeTickError, row).toMatch(/^The stored recipe cron tick .+ cannot be shown/);
    }
  });

  it("exposes exactly the RecipeTickView keys and only the viewing org's deferred count", () => {
    const payload = recipeTickPayloadFromRow(
      rowOf({ ...validEntry, lastDeferredCount: 7, lastDeferredByOrg: { [ORG]: 3, "org-b": 4 } }),
      ORG,
      opts
    );
    expect(Object.keys(payload).sort()).toEqual(["recipeTick", "recipeTickError"]);
    expect(Object.keys(payload.recipeTick ?? {}).sort()).toEqual([
      "deferredCount",
      "lastSkipLeaseUntil",
      "lastSkipReason",
      "lastSkippedAt",
      "lastTickAt",
      "lastTickStale",
      "unfinishedTickStartedAt",
    ]);
    expect(payload.recipeTick?.deferredCount).toBe(3);
    expect(JSON.stringify(payload)).not.toContain("org-b");
  });
});

describe("recipeTickForOrg: a started tick that never finished, and a stale last tick (status read)", () => {
  const lastTickAt = "2026-11-07T10:00:05.000Z";
  const entry: CronTickStatus = { ...validEntry, lastTickAt };

  it("flags a tick whose heartbeat is newer than lastTickAt and older than the lease TTL as not finished", () => {
    const heartbeatAt = at(lastTickAt, 15 * 60_000).toISOString();
    const view = recipeTickForOrg(entry, ORG, { now: at(heartbeatAt, RECIPE_CRON_LEASE_TTL_MS + 30_000), heartbeatAt, staleAfterMs: STALE_MS });
    expect(view?.unfinishedTickStartedAt).toBe(heartbeatAt);
    const box = recipeTickBox({ recipeTick: view, recipeTickError: null }, (iso) => `<${iso}>`);
    expect(box.tone).toBe("warning");
    expect(box.lines).toEqual([`The last recipe tick started at <${heartbeatAt}> and has not recorded a finish within its 90-second lease, so it was stopped or crashed, or it is still running past its lease.`]);
    expect(box.lines.join(" ")).not.toMatch(/ran every due recipe/);
  });

  it("flags a tick that started less than 90 s after the previous one finished, once the TTL has passed", () => {
    const heartbeatAt = at(lastTickAt, 30_000).toISOString();
    const view = recipeTickForOrg(entry, ORG, { now: at(heartbeatAt, RECIPE_CRON_LEASE_TTL_MS + 1), heartbeatAt, staleAfterMs: STALE_MS });
    expect(view?.unfinishedTickStartedAt).toBe(heartbeatAt);
  });

  it("does not flag a tick that is still inside its lease TTL (it may still be running)", () => {
    const heartbeatAt = at(lastTickAt, 15 * 60_000).toISOString();
    const view = recipeTickForOrg(entry, ORG, { now: at(heartbeatAt, 20_000), heartbeatAt, staleAfterMs: STALE_MS });
    expect(view?.unfinishedTickStartedAt).toBeNull();
  });

  it("does not flag a heartbeat that the last completed tick already covers", () => {
    const heartbeatAt = at(lastTickAt, -400).toISOString();
    const view = recipeTickForOrg(entry, ORG, { now: at(lastTickAt, 10 * 60_000), heartbeatAt, staleAfterMs: STALE_MS });
    expect(view?.unfinishedTickStartedAt).toBeNull();
    expect(recipeTickBox({ recipeTick: view, recipeTickError: null }, (iso) => iso).tone).toBe("neutral");
  });

  it("flags a started tick when no tick has ever completed", () => {
    const heartbeatAt = "2026-11-07T10:00:00.000Z";
    const view = recipeTickForOrg(
      { lastSkippedAt: null, lastSkipReason: null, lastSkipLeaseUntil: null },
      ORG,
      { now: at(heartbeatAt, 5 * 60_000), heartbeatAt, staleAfterMs: STALE_MS }
    );
    expect(view?.unfinishedTickStartedAt).toBe(heartbeatAt);
  });

  it("ignores a heartbeat that is not a timestamp", () => {
    const view = recipeTickForOrg(entry, ORG, { now: at(lastTickAt, 60_000), heartbeatAt: "garbage", staleAfterMs: STALE_MS });
    expect(view?.unfinishedTickStartedAt).toBeNull();
  });

  it("marks a clean last tick older than the scheduler staleness threshold as stale, in the warning style", () => {
    const view = recipeTickForOrg(entry, ORG, { now: at(lastTickAt, STALE_MS + 60_000), staleAfterMs: STALE_MS });
    expect(view?.lastTickStale).toBe(true);
    const box = recipeTickBox({ recipeTick: view, recipeTickError: null }, (iso) => `<${iso}>`);
    expect(box.tone).toBe("warning");
    expect(box.lines).toEqual([
      `The last recipe tick finished at <${lastTickAt}>, longer ago than the scheduler staleness threshold, so due recipes may not have run since then.`,
    ]);
  });

  it("keeps a recent clean tick neutral (same threshold edge as isSchedulerStale: exactly the threshold is not stale)", () => {
    const view = recipeTickForOrg(entry, ORG, { now: at(lastTickAt, STALE_MS), staleAfterMs: STALE_MS });
    expect(view?.lastTickStale).toBe(false);
    const box = recipeTickBox({ recipeTick: view, recipeTickError: null }, (iso) => `<${iso}>`);
    expect(box).toEqual({
      tone: "neutral",
      lines: [`The last recipe tick at <${lastTickAt}> ran every due recipe within its time budget.`],
    });
  });
});

describe("recipeTickBox: the automation page's recipe tick line (status read)", () => {
  const fmt = (iso: string) => `<${iso}>`;

  it("renders a read error as the warning line, never as the empty 'no tick recorded' line", () => {
    expect(recipeTickBox({ recipeTick: null, recipeTickError: RECIPE_TICK_READ_ERROR }, fmt)).toEqual({
      tone: "warning",
      lines: [RECIPE_TICK_READ_ERROR],
    });
  });

  it("says no tick has been recorded, in the neutral style, only when there is neither a tick nor an error", () => {
    for (const payload of [{ recipeTick: null, recipeTickError: null }, {}, null, undefined]) {
      expect(recipeTickBox(payload, fmt)).toEqual({
        tone: "neutral",
        lines: ["No recipe cron tick has been recorded yet, so there is no skip or deferral to report."],
      });
    }
  });

  it("uses the warning style for a current skip or a deferral", () => {
    const base = recipeTickForOrg(validEntry, ORG)!;
    expect(recipeTickBox({ recipeTick: { ...base, deferredCount: 2 }, recipeTickError: null }, fmt).tone).toBe("warning");
    expect(
      recipeTickBox({ recipeTick: { ...base, lastSkippedAt: "2026-11-07T10:05:00.000Z", lastSkipReason: "x" }, recipeTickError: null }, fmt).tone
    ).toBe("warning");
  });
});

describe("status read: no empty or clean line can hide an unfinished or stale tick", () => {
  const fmt = (iso: string) => `<${iso}>`;
  const NO_TICK = "No recipe cron tick has been recorded yet, so there is no skip or deferral to report.";
  const now = new Date("2026-11-07T20:00:00.000Z");
  const opts = { now, heartbeatAt: "2026-11-07T19:50:00.000Z", staleAfterMs: 1_800_000 };

  it("reports an unfinished first tick when there is no tick status row, instead of the neutral 'no tick' line", () => {
    const payload = recipeTickPayloadFromRow(null, "o1", opts);
    expect(payload.recipeTickError).toBeNull();
    expect(payload.recipeTick).toEqual({
      lastSkippedAt: null,
      lastSkipReason: null,
      lastSkipLeaseUntil: null,
      lastTickAt: null,
      deferredCount: 0,
      unfinishedTickStartedAt: "2026-11-07T19:50:00.000Z",
      lastTickStale: false,
    });
    const box = recipeTickBox(payload, fmt);
    expect(box.tone).toBe("warning");
    expect(box.lines[0]).toMatch(/^The last recipe tick started at /);
    expect(box.lines).not.toContain(NO_TICK);
  });

  it("reports an unfinished first tick when the row holds only another endpoint's entry", () => {
    const box = recipeTickBox(recipeTickPayloadFromRow(JSON.stringify({ "/api/sync/cron": { lastTickAt: "2026-11-07T19:00:00.000Z" } }), "o1", opts), fmt);
    expect(box.tone).toBe("warning");
    expect(box.lines[0]).toMatch(/^The last recipe tick started at /);
    expect(box.lines).not.toContain(NO_TICK);
  });

  it("guard: with no recorded tick, a tick still inside its lease or no heartbeat at all stays neutral", () => {
    const inFlight = recipeTickPayloadFromRow(null, "o1", { ...opts, heartbeatAt: new Date(now.getTime() - 30_000).toISOString() });
    expect(inFlight).toEqual({ recipeTick: null, recipeTickError: null });
    expect(recipeTickBox(inFlight, fmt)).toEqual({ tone: "neutral", lines: [NO_TICK] });
    for (const heartbeatAt of [null, undefined]) {
      const none = recipeTickPayloadFromRow(null, "o1", { ...opts, heartbeatAt });
      expect(recipeTickBox(none, fmt)).toEqual({ tone: "neutral", lines: [NO_TICK] });
    }
    expect(recipeTickForOrg(undefined, "o1", { ...opts, heartbeatAt: "2026-11-07T19:59:30.000Z" })).toBeNull();
  });

  it("shows the stale sentence alongside a deferral, so a deferral cannot hide a stale last tick", () => {
    const row = JSON.stringify({ [RECIPE_CRON_ENDPOINT]: { lastTickAt: "2026-11-04T20:00:00Z", lastDeferredByOrg: { o1: 2 } } });
    const box = recipeTickBox(recipeTickPayloadFromRow(row, "o1", { now, staleAfterMs: 1_800_000 }), fmt);
    expect(box.tone).toBe("warning");
    expect(box.lines).toEqual([
      "2 recipes were deferred to the next tick because the last recipe tick at <2026-11-04T20:00:00Z> ran out of its time budget.",
      "The last recipe tick finished at <2026-11-04T20:00:00Z>, longer ago than the scheduler staleness threshold, so due recipes may not have run since then.",
    ]);
    expect(box.lines.join(" ")).not.toMatch(/ran every due recipe/);
  });

  it("states a deferral in a full sentence even when no completed tick time is known", () => {
    expect(
      describeRecipeTick(
        { lastSkippedAt: null, lastSkipReason: null, lastSkipLeaseUntil: null, lastTickAt: null, deferredCount: 3, unfinishedTickStartedAt: null, lastTickStale: false },
        fmt
      )
    ).toEqual(["3 recipes were deferred to the next tick because the last recipe tick ran out of its time budget."]);
  });

  it.each(["1", "1731000000000", "Sat Nov 07 2026 10:00:00 GMT-0500", "11/07/2026", "2026"])(
    "rejects a non-ISO lastTickAt %j as recipeTickError rather than reading it as a date",
    (lastTickAt) => {
      const payload = recipeTickPayloadFromRow(rowOf({ ...validEntry, lastTickAt }), "o1", { now, staleAfterMs: 1_800_000 });
      expect(payload.recipeTick).toBeNull();
      expect(payload.recipeTickError).toBe(`The stored recipe cron tick field lastTickAt is not an ISO timestamp, ${ERROR_SUFFIX}`);
    }
  );

  it("accepts the cron route's own writes (Date#toISOString) and ISO timestamps with an offset", () => {
    for (const iso of [new Date().toISOString(), "2026-11-07T20:00:00Z", "2026-11-07T15:00:00-05:00", "2026-11-07T20:00Z"]) {
      expect(parseCronTickStatusEntry({ ...validEntry, lastTickAt: iso, lastSkippedAt: iso, lastSkipLeaseUntil: iso }), iso).toMatchObject({ ok: true });
    }
  });

  it("ignores a non-ISO heartbeat instead of reading it as a 2001 start time", () => {
    expect(recipeTickForOrg(undefined, "o1", { ...opts, heartbeatAt: "1" })).toBeNull();
  });
});
