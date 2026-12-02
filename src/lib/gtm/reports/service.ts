/**
 * Monitoring reports: what monitors found, what was done with it, and what
 * it cost, by week. Every total is computed from the same rows the drill-downs return, so the
 * report foots.
 */
import { client } from "@/lib/db";
import type { AlertConfig } from "@/lib/automation/alert-dispatcher";
import { dispatchAlert } from "@/lib/automation/alert-dispatcher";
import { loadOrgTransportConfig } from "@/lib/automation/org-transport-config";
import { listBudgets } from "../credit-controls";
import { signalHeadline } from "../signals/service";
import { overdueByOwner } from "./owners";

export const SIGNAL_TYPES = ["person_moved", "title_changed", "new_target_person", "new_target_people_count"] as const;
const PAID_SCOPES = `('monitor', 'reveal')`;
const DAY_MS = 86_400_000;

export interface ReportRow {
  weekStart: string;
  type: string;
  signals: number;
  actioned: number;
  dismissed: number;
}

export interface ReportWeek {
  weekStart: string;
  signals: number;
  actioned: number;
  dismissed: number;
  credits: number;
  /** Credits spent that week (monitor checks and reveals) divided by signals actioned; null when none were actioned. */
  creditsPerActioned: number | null;
}

export interface GtmReport {
  weeks: ReportWeek[];
  rows: ReportRow[];
  totals: Omit<ReportWeek, "weekStart">;
}

/** Monday 00:00 UTC of the week containing `at`. */
export function weekStartOf(at: Date): Date {
  const d = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  return new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY_MS);
}

const ratio = (credits: number, actioned: number) => (actioned > 0 ? Math.round((credits / actioned) * 100) / 100 : null);

/** The last `weekCount` weeks of signals and paid spend, newest week first. Weeks with nothing are omitted. */
export async function gtmReport(orgId: string, weekCount = 12, now = new Date()): Promise<GtmReport> {
  const since = new Date(weekStartOf(now).getTime() - (weekCount - 1) * 7 * DAY_MS).toISOString();
  const signalRows = await client.unsafe(
    `SELECT to_char(date_trunc('week', created_at), 'YYYY-MM-DD') AS week, type,
            count(*)::int AS signals,
            count(*) FILTER (WHERE status = 'actioned')::int AS actioned,
            count(*) FILTER (WHERE status = 'dismissed')::int AS dismissed
       FROM gtm_signals
      WHERE org_id = $1::uuid AND created_at >= ($2::timestamptz AT TIME ZONE 'UTC')
      GROUP BY 1, 2`,
    [orgId, since]
  );
  const creditRows = await client.unsafe(
    `SELECT to_char(date_trunc('week', created_at), 'YYYY-MM-DD') AS week, sum(coalesce(actual, 0))::float AS credits
       FROM gtm_credit_ledger
      WHERE org_id = $1::uuid AND entry_type = 'settle' AND scope_type IN ${PAID_SCOPES}
        AND created_at >= ($2::timestamptz AT TIME ZONE 'UTC')
      GROUP BY 1`,
    [orgId, since]
  );

  const rows: ReportRow[] = signalRows
    .map((r) => ({ weekStart: String(r.week), type: String(r.type), signals: Number(r.signals), actioned: Number(r.actioned), dismissed: Number(r.dismissed) }))
    .sort((a, b) => b.weekStart.localeCompare(a.weekStart) || SIGNAL_TYPES.indexOf(a.type as never) - SIGNAL_TYPES.indexOf(b.type as never));

  const byWeek = new Map<string, ReportWeek>();
  const week = (w: string) => {
    if (!byWeek.has(w)) byWeek.set(w, { weekStart: w, signals: 0, actioned: 0, dismissed: 0, credits: 0, creditsPerActioned: null });
    return byWeek.get(w)!;
  };
  for (const r of rows) {
    const w = week(r.weekStart);
    w.signals += r.signals;
    w.actioned += r.actioned;
    w.dismissed += r.dismissed;
  }
  for (const c of creditRows) week(String(c.week)).credits = Number(c.credits);
  const weeks = [...byWeek.values()].sort((a, b) => b.weekStart.localeCompare(a.weekStart));
  for (const w of weeks) w.creditsPerActioned = ratio(w.credits, w.actioned);

  const totals = weeks.reduce(
    (t, w) => ({ ...t, signals: t.signals + w.signals, actioned: t.actioned + w.actioned, dismissed: t.dismissed + w.dismissed, credits: t.credits + w.credits }),
    { signals: 0, actioned: 0, dismissed: 0, credits: 0, creditsPerActioned: null as number | null }
  );
  totals.creditsPerActioned = ratio(totals.credits, totals.actioned);
  return { weeks, rows, totals };
}

export interface DrillSignal {
  id: string;
  type: string;
  status: string;
  title: string;
  createdAt: string;
  credits: number;
}

/** The signals behind one report count: a week, optionally narrowed to a type and a status. */
export async function reportSignals(orgId: string, f: { weekStart: string; type?: string | null; status?: string | null }): Promise<DrillSignal[]> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.weekStart)) throw new Error("weekStart must be YYYY-MM-DD");
  const params: unknown[] = [orgId, f.weekStart];
  let where = "";
  if (f.type) where += ` AND type = $${params.push(f.type)}`;
  if (f.status) where += ` AND status = $${params.push(f.status)}`;
  const rows = await client.unsafe(
    `SELECT id, type, status, subject, credits, to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_iso
       FROM gtm_signals
      WHERE org_id = $1::uuid AND created_at >= $2::date AND created_at < $2::date + interval '7 days' ${where}
      ORDER BY created_at DESC, id`,
    params as never[]
  );
  return rows.map((r) => ({
    id: String(r.id),
    type: String(r.type),
    status: String(r.status),
    title: signalHeadline({ type: String(r.type), subject: r.subject as never }).title,
    createdAt: String(r.created_iso),
    credits: Number(r.credits),
  }));
}

export interface DrillCredit {
  createdAt: string;
  scope: string;
  credits: number;
}

/** The ledger settlements behind one week's credits figure. */
export async function reportCredits(orgId: string, weekStart: string): Promise<DrillCredit[]> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(weekStart)) throw new Error("weekStart must be YYYY-MM-DD");
  const rows = await client.unsafe(
    `SELECT to_char(l.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_iso, l.scope_type, l.scope_id,
            coalesce(l.actual, 0)::float AS credits, m.name AS monitor_name
       FROM gtm_credit_ledger l
       LEFT JOIN gtm_monitors m ON l.scope_type = 'monitor' AND m.id::text = l.scope_id
      WHERE l.org_id = $1::uuid AND l.entry_type = 'settle' AND l.scope_type IN ${PAID_SCOPES}
        AND l.created_at >= $2::date AND l.created_at < $2::date + interval '7 days'
      ORDER BY l.created_at DESC, l.id`,
    [orgId, weekStart]
  );
  return rows.map((r) => ({
    createdAt: String(r.created_iso),
    scope: r.scope_type === "reveal" ? "Email reveals" : r.monitor_name ? `Monitor: ${r.monitor_name}` : "A deleted monitor",
    credits: Number(r.credits),
  }));
}

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** The report as CSV: one line per week and type, then one total line per week. */
export function reportCsv(report: GtmReport): string {
  const lines = [["week_start", "row", "signals", "actioned", "dismissed", "credits", "credits_per_actioned"].join(",")];
  for (const w of report.weeks) {
    for (const r of report.rows.filter((x) => x.weekStart === w.weekStart)) {
      lines.push([r.weekStart, r.type, r.signals, r.actioned, r.dismissed, "", ""].map(csvCell).join(","));
    }
    lines.push([w.weekStart, "week_total", w.signals, w.actioned, w.dismissed, w.credits, w.creditsPerActioned ?? ""].map(csvCell).join(","));
  }
  const t = report.totals;
  lines.push(["", "report_total", t.signals, t.actioned, t.dismissed, t.credits, t.creditsPerActioned ?? ""].map(csvCell).join(","));
  return `${lines.join("\n")}\n`;
}

// ─── Weekly digest ──────────────────────────────────────────

export interface WeeklyDigest {
  weekStart: string;
  newProspects: string[];
  newProspectCount: number;
  buyerMoves: number;
  newTargetPeople: number;
  credits: number;
  monitors: { name: string; used: number; budget: number }[];
  title: string;
  message: string;
}

/** The previous full week (Monday to Sunday, UTC) as of `now`. */
export async function buildWeeklyDigest(orgId: string, now = new Date()): Promise<WeeklyDigest> {
  const end = weekStartOf(now);
  const start = new Date(end.getTime() - 7 * DAY_MS);
  const range = [orgId, start.toISOString(), end.toISOString()];
  const signals = await client.unsafe(
    `SELECT type, subject FROM gtm_signals
      WHERE org_id = $1::uuid AND created_at >= ($2::timestamptz AT TIME ZONE 'UTC') AND created_at < ($3::timestamptz AT TIME ZONE 'UTC')
      ORDER BY created_at DESC`,
    range
  );
  const [{ credits }] = await client.unsafe(
    `SELECT coalesce(sum(coalesce(actual, 0)), 0)::float AS credits FROM gtm_credit_ledger
      WHERE org_id = $1::uuid AND entry_type = 'settle' AND scope_type IN ${PAID_SCOPES}
        AND created_at >= ($2::timestamptz AT TIME ZONE 'UTC') AND created_at < ($3::timestamptz AT TIME ZONE 'UTC')`,
    range
  );
  const prospects = signals.filter((s) => s.type === "person_moved" && (s.subject as { prospect?: { label?: string } }).prospect?.label === "new_prospect");
  const buyerMoves = signals.filter((s) => (s.type === "person_moved" && !prospects.includes(s)) || s.type === "title_changed").length;
  const newTargetPeople = signals
    .filter((s) => s.type === "new_target_person" || s.type === "new_target_people_count")
    .reduce((n, s) => n + (s.type === "new_target_people_count" ? Number((s.subject as { count?: number }).count ?? 0) : 1), 0);
  const monitors = (await listBudgets(orgId, "apollo", new Date(end.getTime() - 1)))
    .filter((b) => b.scopeType === "monitor" || b.scopeType === "reveal")
    .map((b) => ({ name: b.name ?? (b.scopeType === "reveal" ? "Email reveals" : "Monitor"), used: b.used, budget: b.monthlyBudget }));

  const weekStart = start.toISOString().slice(0, 10);
  const names = prospects.slice(0, 5).map((s) => signalHeadline({ type: String(s.type), subject: s.subject as never }).title);
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const lines = [
    `${plural(prospects.length, "new prospect", "new prospects")} from buyer moves, ${plural(buyerMoves, "other buyer move", "other buyer moves")}, and ${plural(newTargetPeople, "new person", "new people")} at target accounts.`,
    ...names.map((n) => `- ${n}`),
    ...(prospects.length > names.length ? [`- and ${prospects.length - names.length} more on the Signals page`] : []),
    `Credits spent on monitoring and reveals: ${credits}.`,
    ...monitors.map((m) => `- ${m.name}: ${m.used} of ${m.budget} credits used this month`),
    ...overdueLines(await overdueByOwner(orgId)),
  ];
  return {
    weekStart,
    newProspects: names,
    newProspectCount: prospects.length,
    buyerMoves,
    newTargetPeople,
    credits: Number(credits),
    monitors,
    title: `GTM monitoring for the week of ${weekStart}`,
    message: lines.join("\n"),
  };
}

/** Who has signals past their deadline, so the digest reader can follow up. */
function overdueLines(rows: { ownerName: string; overdue: number }[]): string[] {
  if (!rows.length) return [];
  return ["Signals past their deadline, by owner:", ...rows.map((r) => `- ${r.ownerName}: ${r.overdue} overdue`)];
}

const GTM_EVENT_TYPES = ["gtm_new_prospect", "gtm_buyer_moved", "gtm_new_target_person"];

/**
 * The channels the org chose for GTM signals: the union of every enabled alert rule that
 * subscribes to a GTM event type. No such rule means nobody asked for GTM alerts, so no digest.
 */
async function gtmDigestChannels(orgId: string): Promise<AlertConfig | null> {
  const rules = await client.unsafe(
    `SELECT config, channels FROM alerts WHERE org_id = $1::uuid AND type = 'event_rule' AND enabled
       AND config->'eventTypes' ?| $2::text[]`,
    [orgId, GTM_EVENT_TYPES]
  );
  if (rules.length === 0) return null;
  const channels = new Set<AlertConfig["channels"][number]>();
  const recipients = new Set<string>();
  for (const r of rules) {
    for (const c of (r.channels as AlertConfig["channels"]) ?? []) channels.add(c);
    for (const e of ((r.config as { recipients?: string[] }).recipients ?? [])) recipients.add(e);
  }
  if (channels.size === 0) return null;
  return { channels: [...channels], severity: "all", recipients: recipients.size ? [...recipients] : undefined, cooldownMinutes: 0 };
}

export interface DigestOutcome {
  orgId: string;
  status: "sent" | "skipped" | "failed";
  reason?: string;
}

/** Claims this org's digest for the week; false when it was already claimed (sent) by an earlier tick. */
async function claimDigestWeek(orgId: string, weekStart: string): Promise<boolean> {
  const rows = await client.unsafe(
    `INSERT INTO app_config (key, value, updated_at) VALUES ($1, $2, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now() WHERE app_config.value <> EXCLUDED.value
     RETURNING key`,
    [`gtm_digest_week:${orgId}`, weekStart]
  );
  return rows.length > 0;
}

async function releaseDigestWeek(orgId: string, weekStart: string): Promise<void> {
  await client.unsafe(`DELETE FROM app_config WHERE key = $1 AND value = $2`, [`gtm_digest_week:${orgId}`, weekStart]);
}

/** Sends last week's digest to every org with a GTM alert rule, at most once per org per week. */
export async function sendWeeklyDigests(now = new Date(), orgId?: string): Promise<DigestOutcome[]> {
  const orgs = orgId
    ? [{ org_id: orgId }]
    : await client.unsafe(`SELECT DISTINCT org_id FROM alerts WHERE type = 'event_rule' AND enabled AND config->'eventTypes' ?| $1::text[]`, [GTM_EVENT_TYPES]);
  const out: DigestOutcome[] = [];
  for (const o of orgs) {
    const id = String(o.org_id);
    try {
      const alertConfig = await gtmDigestChannels(id);
      if (!alertConfig) {
        out.push({ orgId: id, status: "skipped", reason: "No alert rule subscribes to GTM signals" });
        continue;
      }
      const digest = await buildWeeklyDigest(id, now);
      if (digest.newProspectCount + digest.buyerMoves + digest.newTargetPeople === 0 && digest.credits === 0) {
        out.push({ orgId: id, status: "skipped", reason: "Nothing found and nothing spent last week" });
        continue;
      }
      if (!(await claimDigestWeek(id, digest.weekStart))) {
        out.push({ orgId: id, status: "skipped", reason: "Already sent for this week" });
        continue;
      }
      const result = await dispatchAlert(
        { orgId: id, title: digest.title, message: digest.message, severity: "info", sourceType: "gtm_digest", metadata: { weekStart: digest.weekStart, link: "/gtm/reports" } },
        alertConfig,
        await loadOrgTransportConfig(id)
      );
      if (!result.dispatched || !result.channels.some((c) => c.success)) {
        await releaseDigestWeek(id, digest.weekStart);
        out.push({ orgId: id, status: "failed", reason: result.reason ?? result.channels.map((c) => `${c.channel}: ${c.error ?? c.status}`).join("; ") });
        continue;
      }
      out.push({ orgId: id, status: "sent" });
    } catch (e) {
      out.push({ orgId: id, status: "failed", reason: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}
