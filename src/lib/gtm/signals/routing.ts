/**
 * Who a GTM signal belongs to and when it is due.
 *
 * Signals go to HubSpot owners, not app users: reps work in HubSpot and mostly have no
 * RevOps OS login, so they are reached at the email address in the owners cache. Pure and
 * synchronous so the rules can be tested without a database.
 */

export interface OwnerInfo {
  id: string;
  name: string;
  email: string | null;
}

export type AssignmentReason = "deal_owner" | "contact_owner" | "company_owner" | "pool" | "unassigned";

export interface Assignment {
  ownerId: string | null;
  reason: AssignmentReason;
  /** Why a signal did not go to its record's owner, shown on the signal. */
  note: string | null;
}

export interface RecordOwners {
  dealOwnerId?: string | null;
  contactOwnerId?: string | null;
  companyOwnerId?: string | null;
}

/** Signal types about an open deal; they go to the deal owner before anyone else. */
export const DEAL_SIGNAL_TYPES: ReadonlySet<string> = new Set(["deal_contact_left"]);

export const INACTIVE_OWNER_NOTE = "Owner no longer active in HubSpot";

/**
 * Picks the owner for a signal: the first owner in the type's routing order, or the round-robin
 * pool when that owner cannot be reached (not in the cache, or no email). Returns the pool cursor
 * to store, unchanged when the pool was not used.
 */
export function resolveOwner(
  type: string,
  ids: RecordOwners,
  owners: ReadonlyMap<string, OwnerInfo>,
  pool: readonly string[],
  cursor: number
): { assignment: Assignment; nextCursor: number } {
  const order: [AssignmentReason, string | null | undefined][] = DEAL_SIGNAL_TYPES.has(type)
    ? [["deal_owner", ids.dealOwnerId], ["contact_owner", ids.contactOwnerId], ["company_owner", ids.companyOwnerId]]
    : [["contact_owner", ids.contactOwnerId], ["company_owner", ids.companyOwnerId]];
  const first = order.find(([, id]) => Boolean(id));
  let note: string | null = null;
  if (first) {
    const owner = owners.get(String(first[1]));
    if (owner?.email) return { assignment: { ownerId: owner.id, reason: first[0], note: null }, nextCursor: cursor };
    note = owner ? `HubSpot owner ${owner.name} has no email address` : INACTIVE_OWNER_NOTE;
  }
  const reachable = (id: string) => Boolean(owners.get(id)?.email);
  for (let i = 0; i < pool.length; i++) {
    const index = (cursor + i) % pool.length;
    if (reachable(pool[index])) {
      return { assignment: { ownerId: pool[index], reason: "pool", note }, nextCursor: index + 1 };
    }
  }
  return { assignment: { ownerId: null, reason: "unassigned", note }, nextCursor: cursor };
}

// ─── Deadlines ───────────────────────────────────────────────────

/** Every signal type a monitor can emit today, plus the new-prospect split of person_moved. */
export const DEADLINE_KEYS = [
  "person_moved_new_prospect",
  "person_moved",
  "title_changed",
  "new_target_person",
  "new_target_people_count",
  "deal_contact_left",
] as const;
export type DeadlineKey = (typeof DEADLINE_KEYS)[number];

const DEFAULT_DEADLINE_DAYS: Record<string, number> = { person_moved_new_prospect: 2, deal_contact_left: 2 };
const FALLBACK_DEADLINE_DAYS = 5;

export function deadlineKeyOf(s: { type: string; subject: unknown }): string {
  const label = (s.subject as { prospect?: { label?: string } } | null)?.prospect?.label;
  return s.type === "person_moved" && label === "new_prospect" ? "person_moved_new_prospect" : s.type;
}

export function deadlineDaysFor(key: string, settings: Pick<RoutingSettings, "deadlineDays">): number {
  return settings.deadlineDays[key] ?? DEFAULT_DEADLINE_DAYS[key] ?? FALLBACK_DEADLINE_DAYS;
}

interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number;
}

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

function localParts(at: Date, timeZone: string): LocalParts {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    weekday: "short",
  }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "0";
  return {
    year: Number(get("year")),
    month: Number(get("month")),
    day: Number(get("day")),
    hour: Number(get("hour")),
    minute: Number(get("minute")),
    second: Number(get("second")),
    weekday: WEEKDAYS[get("weekday")] ?? 0,
  };
}

/** The UTC instant at which the routing timezone's wall clock reads the given local time. */
function fromLocal(p: Omit<LocalParts, "weekday">, ms: number, timeZone: string): Date {
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second, ms);
  let guess = wall;
  for (let i = 0; i < 3; i++) {
    const seen = localParts(new Date(guess), timeZone);
    const seenWall = Date.UTC(seen.year, seen.month - 1, seen.day, seen.hour, seen.minute, seen.second, ms);
    const drift = seenWall - wall;
    if (drift === 0) break;
    guess -= drift;
  }
  return new Date(guess);
}

/**
 * Creation time advanced by `days` business days (Monday–Friday in the routing timezone),
 * keeping the local clock time.
 */
export function businessDueAt(createdAt: Date, days: number, timeZone: string): Date {
  const start = localParts(createdAt, timeZone);
  const cursor = new Date(Date.UTC(start.year, start.month - 1, start.day));
  let counted = 0;
  while (counted < days) {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    const weekday = cursor.getUTCDay();
    if (weekday !== 0 && weekday !== 6) counted++;
  }
  return fromLocal(
    { year: cursor.getUTCFullYear(), month: cursor.getUTCMonth() + 1, day: cursor.getUTCDate(), hour: start.hour, minute: start.minute, second: start.second },
    createdAt.getUTCMilliseconds(),
    timeZone
  );
}

/** Elapsed hours between two instants, leaving out time that falls on a local Saturday or Sunday. */
export function businessHoursBetween(from: Date, to: Date, timeZone: string): number {
  if (to <= from) return 0;
  const STEP = 15 * 60 * 1000;
  let ms = 0;
  for (let t = from.getTime(); t < to.getTime(); t += STEP) {
    const slice = Math.min(STEP, to.getTime() - t);
    const weekday = localParts(new Date(t), timeZone).weekday;
    if (weekday !== 0 && weekday !== 6) ms += slice;
  }
  return Math.round((ms / 3_600_000) * 100) / 100;
}

// ─── Settings ────────────────────────────────────────────────────

export interface RoutingSettings {
  timezone: string;
  deadlineDays: Record<string, number>;
  poolOwnerIds: string[];
  emailOffOwnerIds: string[];
}

export const DEFAULT_ROUTING: RoutingSettings = { timezone: "UTC", deadlineDays: {}, poolOwnerIds: [], emailOffOwnerIds: [] };

export class RoutingSettingsError extends Error {}

function isTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * Validates routing settings at input time. `knownOwnerIds` is the owners cache: an owner who is
 * not in HubSpot cannot be put in the pool or have email turned off.
 */
export function parseRoutingSettings(raw: unknown, knownOwnerIds: ReadonlySet<string>): RoutingSettings {
  const r = (raw ?? {}) as Partial<Record<keyof RoutingSettings, unknown>>;
  const timezone = r.timezone === undefined ? DEFAULT_ROUTING.timezone : String(r.timezone);
  if (!isTimeZone(timezone)) throw new RoutingSettingsError(`"${timezone}" is not a timezone. Use a name like Europe/London.`);

  const deadlineDays: Record<string, number> = {};
  for (const [key, value] of Object.entries((r.deadlineDays ?? {}) as Record<string, unknown>)) {
    if (!(DEADLINE_KEYS as readonly string[]).includes(key)) throw new RoutingSettingsError(`"${key}" is not a signal type with a deadline.`);
    const n = Number(value);
    if (!Number.isInteger(n)) throw new RoutingSettingsError(`The deadline for ${key} must be a whole number of business days.`);
    if (n < 1 || n > 30) throw new RoutingSettingsError(`The deadline for ${key} must be between 1 and 30 business days.`);
    deadlineDays[key] = n;
  }

  const ownerList = (value: unknown, label: string): string[] => {
    const ids = [...new Set(((value ?? []) as unknown[]).map(String))];
    const unknown = ids.filter((id) => !knownOwnerIds.has(id));
    if (unknown.length) throw new RoutingSettingsError(`${label} includes owners not found in HubSpot: ${unknown.join(", ")}.`);
    return ids;
  };

  return {
    timezone,
    poolOwnerIds: ownerList(r.poolOwnerIds, "The round-robin pool"),
    emailOffOwnerIds: ownerList(r.emailOffOwnerIds, "The email opt-out list"),
    deadlineDays,
  };
}
