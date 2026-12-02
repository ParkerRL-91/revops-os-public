import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * Cron-schedule guard.
 *
 * Every src/app/api/cron/<name>/route.ts must be listed in vercel.json crons,
 * or it is an endpoint nothing calls (quoting-retention shipped that way).
 * UNSCHEDULED_CRON_ROUTES is a documented allowlist for a route that is
 * deliberately not on Vercel; it is empty today. The Docker deploy has no
 * built-in scheduler, so the compose scheduler service must also call the
 * quoting retention sweep with the CRON_SECRET bearer header.
 */

const ROOT = process.cwd();
const UNSCHEDULED_CRON_ROUTES = new Set<string>([]);

function cronRoutes(): string[] {
  const dir = path.join(ROOT, "src/app/api/cron");
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(dir, e.name, "route.ts")))
    .map((e) => `/api/cron/${e.name}`);
}

const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, "vercel.json"), "utf8")) as {
  crons: { path: string; schedule: string }[];
};

describe("cron schedule guard", () => {
  it("lists every /api/cron route in vercel.json unless allowlisted", () => {
    const scheduled = new Set(vercel.crons.map((c) => c.path));
    const missing = cronRoutes().filter((r) => !scheduled.has(r) && !UNSCHEDULED_CRON_ROUTES.has(r));
    expect(missing).toEqual([]);
  });

  it("has no stale allowlist entries", () => {
    const routes = new Set(cronRoutes());
    const scheduled = new Set(vercel.crons.map((c) => c.path));
    const stale = [...UNSCHEDULED_CRON_ROUTES].filter((r) => !routes.has(r) || scheduled.has(r));
    expect(stale).toEqual([]);
  });

  it("schedules the quoting retention sweep daily", () => {
    const entry = vercel.crons.find((c) => c.path === "/api/cron/quoting-retention");
    expect(entry).toBeDefined();
    expect(entry!.schedule).toMatch(/^\d+ \d+ \* \* \*$/);
  });

  it("calls the quoting retention sweep from the docker-compose scheduler with the CRON_SECRET bearer", () => {
    const compose = fs.readFileSync(path.join(ROOT, "docker-compose.yml"), "utf8");
    expect(compose).toMatch(/^ {2}scheduler:/m);
    expect(compose).toContain("/api/cron/quoting-retention");
    expect(compose).toMatch(/Authorization: Bearer \$\$CRON_SECRET/);
  });
});
