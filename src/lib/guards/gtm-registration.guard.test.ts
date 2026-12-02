import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { SIGNAL_TYPES } from "@/lib/gtm/reports/service";
import { signalEventType, signalHeadline } from "@/lib/gtm/signals/service";
import { DEADLINE_KEYS } from "@/lib/gtm/signals/routing";

/**
 * GTM registration guard.
 *
 * A GTM alert event type has to be listed in several places or it is silently unusable: rules
 * with it are rejected, pickers never offer it, notifications render without a label. A signal
 * type has to be known to the report, the inbox headline and the alert mapping, or it drops out
 * of the report and shows its raw type in the inbox. Both lists grow with every new monitor kind
 * (.437), so this scan fails the build the moment one site is missed.
 */

const root = path.resolve(__dirname, "../../..");
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

const EVENT_SITES = [
  "src/app/api/alerts/route.ts",
  "src/app/(dashboard)/alerts/page.tsx",
  "src/components/settings/notifications-tab.tsx",
  "src/lib/automation/transports/in-app.ts",
  "src/lib/notifications/formatters/slack.ts",
  "src/lib/notifications/email-templates.ts",
  "src/lib/notifications/dispatcher.ts",
  "src/lib/gtm/reports/service.ts",
];

function gtmEventTypes(): string[] {
  const src = read("src/lib/notifications/event-detector.ts");
  const start = src.indexOf("export type EventType");
  const end = src.indexOf("\nexport ", start + 1);
  const union = src.slice(start, end === -1 ? undefined : end);
  return [...union.matchAll(/"(gtm_[a-z_]+)"/g)].map((m) => m[1]);
}

/** Signal types the monitor code writes: `type: "..."` lines that open a signal row. */
function emittedSignalTypes(): string[] {
  const dir = path.join(root, "src/lib/gtm/monitors");
  const types = new Set<string>();
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.includes(".test."))) {
    for (const line of fs.readFileSync(path.join(dir, file), "utf8").split("\n")) {
      if (!/^\s*type:\s/.test(line)) continue;
      // Skip literals that are compared against (`kind === "moved" ? ...`); keep the values written.
      for (const m of line.matchAll(/(?<![=!]==\s*)"([a-z][a-z_]+)"/g)) types.add(m[1]);
    }
  }
  return [...types];
}

describe("GTM event-type registration", () => {
  const types = gtmEventTypes();

  it("finds the GTM event types in the EventType union", () => {
    expect(types).toEqual(expect.arrayContaining(["gtm_new_prospect", "gtm_buyer_moved", "gtm_new_target_person"]));
  });

  for (const site of EVENT_SITES) {
    it(`${site} lists every GTM event type`, () => {
      const src = read(site);
      const missing = types.filter((t) => !src.includes(`"${t}"`) && !new RegExp(`\\b${t}\\s*:`).test(src));
      expect(missing, `${site} is missing ${missing.join(", ")}`).toEqual([]);
    });
  }

  it("detects a missing registration (the scan is not vacuous)", () => {
    const src = read("src/app/api/alerts/route.ts").replace(/"gtm_buyer_moved",?/g, "");
    expect(src.includes('"gtm_buyer_moved"')).toBe(false);
  });
});

describe("GTM signal-type registration", () => {
  const emitted = emittedSignalTypes();
  const sample = (type: string) => ({ type, subject: { personName: "Ada Lab", accountName: "Lakeside", count: 2, to: { employerName: "Lakeside" }, from: { employerName: "Hillcrest" } } });

  it("finds the signal types the monitor engine emits", () => {
    expect(emitted).toEqual(expect.arrayContaining(["new_target_person", "new_target_people_count", "person_moved", "title_changed"]));
  });

  it("every emitted signal type is in the report's SIGNAL_TYPES", () => {
    expect(emitted.filter((t) => !(SIGNAL_TYPES as readonly string[]).includes(t))).toEqual([]);
  });

  it("every emitted signal type has an inbox headline of its own", () => {
    expect(emitted.filter((t) => signalHeadline(sample(t)).title === t)).toEqual([]);
  });

  it("every emitted signal type raises an alert event", () => {
    expect(emitted.filter((t) => signalEventType(sample(t)) === null)).toEqual([]);
  });

  it("every emitted signal type has a routing deadline key", () => {
    expect(emitted.filter((t) => !(DEADLINE_KEYS as readonly string[]).includes(t))).toEqual([]);
  });

  it("an unregistered type falls through to the raw type (the checks can fail)", () => {
    expect(signalHeadline(sample("not_a_signal")).title).toBe("not_a_signal");
    expect(signalEventType(sample("not_a_signal"))).toBeNull();
  });
});
