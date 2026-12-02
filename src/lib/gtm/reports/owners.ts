/**
 * Response by owner: for each HubSpot owner, over the last N weeks, how
 * many signals they received, how many they actioned within the deadline, how many are open and
 * overdue now, and the median time to action excluding Saturdays and Sundays. Every count and its
 * drill-down come from the same rows and the same predicate, so each count equals the number of
 * rows its drill-down returns.
 */
import { client } from "@/lib/db";
import { getRoutingSettings, ownerDirectory } from "../signals/assign";
import { INACTIVE_OWNER_NOTE, businessHoursBetween } from "../signals/routing";
import { signalHeadline } from "../signals/service";

const DAY_MS = 86_400_000;
/** Monday 00:00 UTC of the week containing `at`; the same weeks as the signals report. */
const weekStartOf = (at: Date) => {
  const d = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  return new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY_MS);
};
export const OWNER_METRICS = ["received", "actioned_in_time", "overdue"] as const;
export type OwnerMetric = (typeof OWNER_METRICS)[number];
/** The drill-down key for signals with no owner. */
export const UNASSIGNED = "unassigned";

interface OwnerSignal {
  id: string;
  ownerKey: string;
  type: string;
  status: string;
  subject: unknown;
  createdAt: Date;
  dueAt: Date | null;
  actedAt: Date | null;
}

export interface OwnerRow {
  ownerId: string;
  ownerName: string;
  received: number;
  actionedInTime: number;
  overdue: number;
  /** Median hours from creation to action, Saturdays and Sundays excluded; null when nothing was actioned. */
  medianHoursToAction: number | null;
}

export interface OwnerReport {
  timezone: string;
  sinceWeek: string;
  rows: OwnerRow[];
}

const matches: Record<OwnerMetric, (s: OwnerSignal, now: Date) => boolean> = {
  received: () => true,
  actioned_in_time: (s) => s.status === "actioned" && s.actedAt !== null && s.dueAt !== null && s.actedAt <= s.dueAt,
  overdue: (s, now) => s.status === "new" && s.dueAt !== null && s.dueAt <= now,
};

async function loadOwnerSignals(orgId: string, weekCount: number, now: Date): Promise<{ since: Date; signals: OwnerSignal[] }> {
  const since = new Date(weekStartOf(now).getTime() - (weekCount - 1) * 7 * DAY_MS);
  const rows = await client.unsafe(
    `SELECT id, assigned_owner_id, type, status, subject,
            to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_iso,
            to_char(due_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS due_iso,
            to_char(acted_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS acted_iso
       FROM gtm_signals
      WHERE org_id = $1::uuid AND created_at >= ($2::timestamptz AT TIME ZONE 'UTC') AND assignment_reason IS NOT NULL
      ORDER BY created_at DESC, id`,
    [orgId, since.toISOString()]
  );
  return {
    since,
    signals: rows.map((r) => ({
      id: String(r.id),
      ownerKey: r.assigned_owner_id ? String(r.assigned_owner_id) : UNASSIGNED,
      type: String(r.type),
      status: String(r.status),
      subject: r.subject,
      // Timestamps are formatted in SQL: they are stored without a zone, in UTC.
      createdAt: new Date(String(r.created_iso)),
      dueAt: r.due_iso ? new Date(String(r.due_iso)) : null,
      actedAt: r.acted_iso ? new Date(String(r.acted_iso)) : null,
    })),
  };
}

const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round(((s[mid - 1] + s[mid]) / 2) * 100) / 100;
};

export async function ownerResponseReport(orgId: string, weekCount = 12, now = new Date()): Promise<OwnerReport> {
  const [{ since, signals }, owners, settings] = await Promise.all([loadOwnerSignals(orgId, weekCount, now), ownerDirectory(orgId), getRoutingSettings(orgId)]);
  const byOwner = new Map<string, OwnerSignal[]>();
  for (const s of signals) byOwner.set(s.ownerKey, [...(byOwner.get(s.ownerKey) ?? []), s]);
  const rows: OwnerRow[] = [...byOwner.entries()].map(([key, list]) => ({
    ownerId: key,
    ownerName: key === UNASSIGNED ? "No owner" : owners.get(key)?.name ?? INACTIVE_OWNER_NOTE,
    received: list.filter((s) => matches.received(s, now)).length,
    actionedInTime: list.filter((s) => matches.actioned_in_time(s, now)).length,
    overdue: list.filter((s) => matches.overdue(s, now)).length,
    medianHoursToAction: median(list.filter((s) => s.status === "actioned" && s.actedAt).map((s) => businessHoursBetween(s.createdAt, s.actedAt!, settings.timezone))),
  }));
  rows.sort((a, b) => b.overdue - a.overdue || b.received - a.received || a.ownerName.localeCompare(b.ownerName));
  return { timezone: settings.timezone, sinceWeek: since.toISOString().slice(0, 10), rows };
}

export interface OwnerDrillSignal {
  id: string;
  type: string;
  status: string;
  title: string;
  createdAt: string;
  dueAt: string | null;
  actedAt: string | null;
}

/** The signals behind one owner count. */
export async function ownerResponseSignals(orgId: string, ownerKey: string, metric: OwnerMetric, weekCount = 12, now = new Date()): Promise<OwnerDrillSignal[]> {
  const { signals } = await loadOwnerSignals(orgId, weekCount, now);
  return signals
    .filter((s) => s.ownerKey === ownerKey && matches[metric](s, now))
    .map((s) => ({
      id: s.id,
      type: s.type,
      status: s.status,
      title: signalHeadline({ type: s.type, subject: s.subject as never }).title,
      createdAt: s.createdAt.toISOString(),
      dueAt: s.dueAt?.toISOString() ?? null,
      actedAt: s.actedAt?.toISOString() ?? null,
    }));
}

/** Open overdue signals per owner right now, for the weekly digest. */
export async function overdueByOwner(orgId: string): Promise<{ ownerName: string; overdue: number }[]> {
  const rows = await client.unsafe(
    `SELECT assigned_owner_id, count(*)::int AS n FROM gtm_signals
      WHERE org_id = $1::uuid AND status = 'new' AND due_at <= (now() AT TIME ZONE 'UTC')
      GROUP BY 1 ORDER BY 2 DESC`,
    [orgId]
  );
  if (!rows.length) return [];
  const owners = await ownerDirectory(orgId);
  return rows.map((r) => ({
    ownerName: r.assigned_owner_id ? owners.get(String(r.assigned_owner_id))?.name ?? INACTIVE_OWNER_NOTE : "No owner",
    overdue: Number(r.n),
  }));
}
