/**
 * The monitor engine: scheduled checks that diff a list against Apollo and
 * turn differences into signals.
 *
 *   new_people  (account lists) — free: Apollo people search per account.
 *   job_changes (people lists)  — paid: one person match per member, reserved through the credit
 *                                 ledger under the monitor's own budget before Apollo is called.
 *
 * A check runs across cron ticks: each step handles at most `maxMembers` and stores a cursor.
 * A failed provider call fails the check and keeps every previous snapshot.
 */
import { and, asc, eq, gt, isNull, lte, or, sql } from "drizzle-orm";
import { client, db } from "@/lib/db";
import {
  gtmListMembers,
  gtmLists,
  gtmMonitorChecks,
  gtmMonitorSnapshots,
  gtmMonitors,
  gtmSignals,
  gtmSources,
} from "@/lib/db/gtm-schema";
import { decrypt } from "@/lib/crypto";
import { reserveCredits, settleCredits } from "../credits";
import { listBudgets, setScopeBudget } from "../credit-controls";
import { ApolloAdapter } from "../providers/apollo/adapter";
import { accountIdentity } from "../matching/normalize";
import { loadCompanyIndex, matchAccount, type CompanyIndex } from "../matching/matcher";
import { estimateApollo } from "../providers/apollo/costs";
import type { CreditEstimate, GtmProvider, ProviderPerson } from "../providers/types";
import { insertSignals } from "../signals/assign";
import { checksPerMonth, diffJob, diffNewPeople, jobStateOf, nextCheckAfter, type JobState, type NewPeopleState } from "./diff";

export type MonitorKind = "new_people" | "job_changes";
export class MonitorError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

/** Paid matches are reserved in batches of this size (Apollo's bulk limit), called one at a time. */
const PAID_BATCH = 10;
export const DEFAULT_MAX_MEMBERS_PER_STEP = 250;

export interface MonitorView {
  id: string;
  listId: string;
  listName: string;
  name: string;
  kind: MonitorKind;
  titles: string[];
  cadence: string;
  enabled: boolean;
  status: string;
  statusReason: string | null;
  lastCheckAt: string | null;
  nextCheckAt: string | null;
  budget: { monthlyBudget: number; used: number; exhausted: boolean; resetsAt: string } | null;
  lastCheck: { status: string; membersChecked: number; signals: number; credits: number; baseline: boolean; error: string | null; finishedAt: string | null } | null;
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

// ─── Management ──────────────────────────────────────────────────

function cleanTitles(v: unknown): string[] {
  return Array.isArray(v) ? [...new Set(v.map((t) => String(t).trim()).filter(Boolean))].slice(0, 50) : [];
}

export async function createMonitor(args: {
  orgId: string;
  userId: string | null;
  listId: string;
  name: string;
  kind: string;
  titles?: unknown;
  cadence?: string;
  monthlyBudget?: number | null;
}): Promise<{ id: string }> {
  const [list] = await db.select({ kind: gtmLists.kind, name: gtmLists.name }).from(gtmLists).where(and(eq(gtmLists.id, args.listId), eq(gtmLists.orgId, args.orgId))).limit(1);
  if (!list) throw new MonitorError("No such list", 404);
  if (args.kind !== "new_people" && args.kind !== "job_changes") throw new MonitorError("Unknown monitor type.");
  if (args.kind === "new_people" && list.kind !== "account") throw new MonitorError("New-people monitors watch account lists.");
  if (args.kind === "job_changes" && list.kind !== "person") throw new MonitorError("Job-change monitors watch people lists.");
  const titles = cleanTitles(args.titles);
  if (args.kind === "new_people" && titles.length === 0) throw new MonitorError("Add at least one job title to watch for.");
  const cadence = args.cadence ?? (args.kind === "job_changes" ? "monthly" : "weekly");
  if (cadence !== "weekly" && cadence !== "monthly") throw new MonitorError("Cadence must be weekly or monthly.");
  const budget = args.monthlyBudget;
  if (args.kind === "job_changes" && (budget === null || budget === undefined || !Number.isFinite(budget) || budget < 0)) {
    throw new MonitorError("A job-change monitor spends credits, so it needs a monthly credit budget.");
  }
  const name = args.name.trim() || (args.kind === "job_changes" ? `Job changes on ${list.name}` : `New people at ${list.name}`);

  const [row] = await db
    .insert(gtmMonitors)
    .values({ orgId: args.orgId, listId: args.listId, name: name.slice(0, 255), kind: args.kind, config: { titles }, cadence, createdBy: args.userId, nextCheckAt: null })
    .returning({ id: gtmMonitors.id });
  if (args.kind === "job_changes") {
    await setScopeBudget({ orgId: args.orgId, provider: "apollo", scopeType: "monitor", scopeId: row.id, name, monthlyBudget: budget! });
  }
  return row;
}

export async function updateMonitor(args: {
  orgId: string;
  monitorId: string;
  enabled?: boolean;
  cadence?: string;
  monthlyBudget?: number | null;
  titles?: unknown;
}): Promise<{ before: Record<string, unknown>; after: Record<string, unknown> }> {
  const [m] = await db.select().from(gtmMonitors).where(and(eq(gtmMonitors.id, args.monitorId), eq(gtmMonitors.orgId, args.orgId))).limit(1);
  if (!m) throw new MonitorError("No such monitor", 404);
  const set: Partial<typeof gtmMonitors.$inferInsert> = { updatedAt: new Date() };
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  if (args.enabled !== undefined && args.enabled !== m.enabled) {
    before.enabled = m.enabled;
    after.enabled = args.enabled;
    set.enabled = args.enabled;
    if (args.enabled && m.status === "failed") Object.assign(set, { status: "idle", statusReason: null });
  }
  if (args.cadence !== undefined && args.cadence !== m.cadence) {
    if (args.cadence !== "weekly" && args.cadence !== "monthly") throw new MonitorError("Cadence must be weekly or monthly.");
    before.cadence = m.cadence;
    after.cadence = args.cadence;
    set.cadence = args.cadence;
    // The next check follows the new cadence immediately.
    // A monitor that has never run stays due now (null); otherwise count from its last check.
    set.nextCheckAt = m.lastCheckAt ? nextCheckAfter(m.lastCheckAt, args.cadence) : null;
  }
  if (args.titles !== undefined) {
    const titles = cleanTitles(args.titles);
    if (m.kind === "new_people" && titles.length === 0) throw new MonitorError("Add at least one job title to watch for.");
    before.titles = (m.config as { titles?: string[] }).titles ?? [];
    after.titles = titles;
    set.config = { ...(m.config as object), titles };
  }
  if (Object.keys(set).length > 1) await db.update(gtmMonitors).set(set).where(eq(gtmMonitors.id, m.id));
  if (args.monthlyBudget !== undefined && args.monthlyBudget !== null) {
    if (m.kind !== "job_changes") throw new MonitorError("Only job-change monitors spend credits.");
    const current = (await listBudgets(args.orgId, "apollo")).find((b) => b.scopeId === m.id);
    before.monthlyBudget = current?.monthlyBudget ?? null;
    after.monthlyBudget = args.monthlyBudget;
    await setScopeBudget({ orgId: args.orgId, provider: "apollo", scopeType: "monitor", scopeId: m.id, name: m.name, monthlyBudget: args.monthlyBudget });
    // A raised budget lifts a budget pause on the next step.
    if (m.status === "paused_budget") await db.update(gtmMonitors).set({ status: "idle", statusReason: null }).where(eq(gtmMonitors.id, m.id));
  }
  return { before, after };
}

export async function listMonitors(orgId: string, listId?: string): Promise<MonitorView[]> {
  const rows = await db
    .select({ m: gtmMonitors, listName: gtmLists.name })
    .from(gtmMonitors)
    .innerJoin(gtmLists, eq(gtmLists.id, gtmMonitors.listId))
    .where(and(eq(gtmMonitors.orgId, orgId), listId ? eq(gtmMonitors.listId, listId) : undefined))
    .orderBy(asc(gtmMonitors.createdAt));
  if (rows.length === 0) return [];
  const budgets = new Map((await listBudgets(orgId, "apollo")).filter((b) => b.scopeType === "monitor").map((b) => [b.scopeId, b]));
  const checks = await client.unsafe(
    `SELECT DISTINCT ON (monitor_id) monitor_id, status, members_checked, signals, credits, baseline, error,
       to_char(finished_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS finished_at
     FROM gtm_monitor_checks WHERE org_id = $1::uuid AND monitor_id = ANY($2::uuid[]) ORDER BY monitor_id, started_at DESC`,
    [orgId, rows.map((r) => r.m.id)]
  );
  const last = new Map(checks.map((c) => [String(c.monitor_id), c]));
  return rows.map(({ m, listName }) => {
    const b = budgets.get(m.id);
    const c = last.get(m.id);
    return {
      id: m.id,
      listId: m.listId,
      listName,
      name: m.name,
      kind: m.kind as MonitorKind,
      titles: ((m.config as { titles?: string[] }).titles ?? []) as string[],
      cadence: m.cadence,
      enabled: m.enabled,
      status: m.status,
      statusReason: m.statusReason,
      lastCheckAt: iso(m.lastCheckAt),
      nextCheckAt: iso(m.nextCheckAt),
      budget: b ? { monthlyBudget: b.monthlyBudget, used: b.used, exhausted: b.exhausted, resetsAt: b.resetsAt } : null,
      lastCheck: c
        ? {
            status: String(c.status),
            membersChecked: Number(c.members_checked),
            signals: Number(c.signals),
            credits: Number(c.credits),
            baseline: Boolean(c.baseline),
            error: (c.error as string | null) ?? null,
            finishedAt: (c.finished_at as string | null) ?? null,
          }
        : null,
    };
  });
}

/** Names of a list's monitors, for the delete confirmation. */
export async function monitorNamesOnList(orgId: string, listId: string): Promise<string[]> {
  const rows = await db.select({ name: gtmMonitors.name }).from(gtmMonitors).where(and(eq(gtmMonitors.orgId, orgId), eq(gtmMonitors.listId, listId)));
  return rows.map((r) => r.name);
}

/**
 * What a monitor costs. Free monitors cost nothing; job-change monitors cost one person
 * match per member per check.
 */
export async function monitorEstimate(orgId: string, listId: string, kind: string, cadence: string): Promise<{ members: number; perCheck: CreditEstimate; perMonthMax: number }> {
  // Paid checks can only match (and are only charged for) people with an email in HubSpot.
  const [{ n }] = await client.unsafe(
    kind === "job_changes"
      ? `SELECT count(*)::int AS n FROM gtm_list_members m JOIN crm_objects p ON p.org_id = m.org_id AND p.object_type = 'contacts'
           AND p.hubspot_id = m.hubspot_contact_id AND coalesce(p.properties->>'email', '') <> ''
         WHERE m.org_id = $1::uuid AND m.list_id = $2::uuid`
      : `SELECT count(*)::int AS n FROM gtm_list_members WHERE org_id = $1::uuid AND list_id = $2::uuid`,
    [orgId, listId]
  );
  const members = Number(n);
  const perCheck =
    kind === "job_changes"
      ? estimateApollo({ kind: "enrichPerson", count: members })
      : {
          unit: "credit" as const,
          expected: 0,
          min: 0,
          max: 0,
          verified: true,
          notes: ["Apollo people search is free."],
        };
  return { members, perCheck, perMonthMax: Math.ceil(perCheck.max * checksPerMonth(cadence)) };
}

// ─── Running ─────────────────────────────────────────────────────

export interface EngineDeps {
  now: () => Date;
  /** The org's provider, or null when no verified Apollo source is connected. */
  providerFor: (orgId: string) => Promise<GtmProvider | null>;
  maxMembers: number;
}

export async function apolloProviderFor(orgId: string): Promise<GtmProvider | null> {
  const [src] = await db
    .select({ key: gtmSources.credentialsEncrypted })
    .from(gtmSources)
    .where(and(eq(gtmSources.orgId, orgId), eq(gtmSources.provider, "apollo"), eq(gtmSources.status, "ok")))
    .limit(1);
  if (!src?.key) return null;
  return new ApolloAdapter(decrypt(src.key), { limiterKey: `org:${orgId}` });
}

const defaultDeps = (): EngineDeps => ({ now: () => new Date(), providerFor: apolloProviderFor, maxMembers: DEFAULT_MAX_MEMBERS_PER_STEP });

export interface StepResult {
  monitorId: string;
  outcome: "skipped" | "waiting_source" | "paused_budget" | "progress" | "completed" | "failed";
  membersChecked: number;
  signals: number;
  credits: number;
  detail?: string;
}

/** Runs one step of every enabled monitor that is due or has a check in flight. */
export async function runDueMonitors(deps: Partial<EngineDeps> = {}, orgId?: string): Promise<StepResult[]> {
  const d = { ...defaultDeps(), ...deps };
  const now = d.now();
  const due = await db
    .select({ id: gtmMonitors.id })
    .from(gtmMonitors)
    .where(
      and(
        eq(gtmMonitors.enabled, true),
        orgId ? eq(gtmMonitors.orgId, orgId) : undefined,
        or(lte(gtmMonitors.nextCheckAt, now), sql`${gtmMonitors.currentCheckId} IS NOT NULL`, isNull(gtmMonitors.nextCheckAt))
      )
    );
  const results: StepResult[] = [];
  for (const m of due) results.push(await stepMonitor(m.id, d));
  return results;
}

async function setStatus(monitorId: string, status: string, reason: string | null) {
  await db.update(gtmMonitors).set({ status, statusReason: reason, updatedAt: new Date() }).where(eq(gtmMonitors.id, monitorId));
}

export async function stepMonitor(monitorId: string, deps: Partial<EngineDeps> = {}): Promise<StepResult> {
  const d = { ...defaultDeps(), ...deps };
  const [m] = await db.select().from(gtmMonitors).where(eq(gtmMonitors.id, monitorId)).limit(1);
  const empty = { monitorId, membersChecked: 0, signals: 0, credits: 0 };
  if (!m || !m.enabled) return { ...empty, outcome: "skipped" };
  const now = d.now();

  const provider = await d.providerFor(m.orgId);
  if (!provider) {
    await setStatus(m.id, "waiting_source", "Waiting for Apollo to be connected on Sources and credits.");
    return { ...empty, outcome: "waiting_source" };
  }

  if (m.kind === "job_changes") {
    const budget = (await listBudgets(m.orgId, "apollo", now)).find((b) => b.scopeId === m.id);
    if (!budget || budget.exhausted) {
      const reason = `Budget reached; paid checks resume ${(budget?.resetsAt ?? now.toISOString()).slice(0, 10)}.`;
      await setStatus(m.id, "paused_budget", reason);
      return { ...empty, outcome: "paused_budget", detail: reason };
    }
  }

  let checkId = m.currentCheckId;
  if (!checkId) {
    const [{ n }] = await client.unsafe(`SELECT count(*)::int AS n FROM gtm_monitor_snapshots WHERE monitor_id = $1::uuid`, [m.id]);
    const [c] = await db.insert(gtmMonitorChecks).values({ orgId: m.orgId, monitorId: m.id, baseline: Number(n) === 0, startedAt: now }).returning({ id: gtmMonitorChecks.id });
    checkId = c.id;
    await db.update(gtmMonitors).set({ currentCheckId: checkId, status: "running", statusReason: null }).where(eq(gtmMonitors.id, m.id));
  }

  const members = await db
    .select()
    .from(gtmListMembers)
    .where(and(eq(gtmListMembers.listId, m.listId), eq(gtmListMembers.orgId, m.orgId), m.cursor ? gt(gtmListMembers.memberKey, m.cursor) : undefined))
    .orderBy(asc(gtmListMembers.memberKey))
    .limit(d.maxMembers);

  const tally = { membersChecked: 0, signals: 0, credits: 0 };
  let lastKey = m.cursor;
  // Loaded only when someone moves: matching the new employer against HubSpot .
  let indexPromise: Promise<CompanyIndex> | null = null;
  const getIndex = () => (indexPromise ??= loadCompanyIndex(m.orgId));
  try {
    if (m.kind === "new_people") {
      const titles = ((m.config as { titles?: string[] }).titles ?? []) as string[];
      for (const member of members) {
        const domain = member.domain ?? (await companyDomain(m.orgId, member.hubspotCompanyId));
        if (domain) {
          const page = await provider.searchPeople!({ titles, organizationDomains: [domain], includeSimilarTitles: false }, { perPage: 25 });
          tally.signals += await applyNewPeople(m, checkId, member, page.items, now);
        }
        tally.membersChecked++;
        lastKey = member.memberKey;
      }
    } else {
      for (let i = 0; i < members.length; i += PAID_BATCH) {
        const batch = members.slice(i, i + PAID_BATCH);
        const contacts = await contactRefs(m.orgId, batch.map((b) => b.hubspotContactId).filter((x): x is string => !!x));
        const billable = batch.filter((b) => b.hubspotContactId && contacts.get(b.hubspotContactId)?.email);
        if (billable.length > 0) {
          const estimate = estimateApollo({ kind: "enrichPerson", count: billable.length });
          const reservation = await reserveCredits({ orgId: m.orgId, provider: "apollo", scope: { type: "monitor", id: m.id }, operation: "personMatch", estimate });
          if (!reservation.ok) {
            const reason =
              reservation.reason === "budget_exceeded"
                ? `Budget reached; paid checks resume ${reservation.budget?.resetsAt.toISOString().slice(0, 10) ?? "next month"}.`
                : reservation.reason === "no_cap"
                  ? "No monthly credit cap is set, so paid checks are blocked."
                  : "The org's monthly credit cap is reached.";
            await db.update(gtmMonitors).set({ status: "paused_budget", statusReason: reason, cursor: lastKey }).where(eq(gtmMonitors.id, m.id));
            await finishCheck(checkId, "stopped_budget", tally, reason, now, false);
            return { monitorId, outcome: "paused_budget", ...tally, detail: reason };
          }
          let spent = 0;
          try {
            for (const member of billable) {
              const c = contacts.get(member.hubspotContactId!)!;
              const page = await provider.enrichPeople!([{ email: c.email, firstName: c.firstName, lastName: c.lastName, companyDomain: c.companyDomain }]);
              spent += page.cost.quantity;
              const matched = page.items.find((p) => p.providerId) ?? null;
              if (matched) tally.signals += await applyJobChange(m, checkId, member, c, matched, page.cost.quantity, now, getIndex);
              // Advance per person, so a failure mid-batch never re-buys the people already checked.
              lastKey = member.memberKey;
            }
          } finally {
            await settleCredits({ orgId: m.orgId, provider: "apollo", scope: { type: "monitor", id: m.id }, operation: "personMatch", reserved: reservation.reserved, cost: { quantity: spent } });
            tally.credits += spent;
          }
        }
        tally.membersChecked += batch.length;
        lastKey = batch[batch.length - 1].memberKey;
      }
    }
  } catch (e) {
    // The check fails loudly; snapshots already written stay, nothing claims "no changes".
    const message = e instanceof Error ? e.message : String(e);
    await db.update(gtmMonitors).set({ status: "failed", statusReason: `Last check failed: ${message}`, cursor: lastKey, currentCheckId: null }).where(eq(gtmMonitors.id, m.id));
    await finishCheck(checkId, "failed", tally, message, now, false);
    return { monitorId, outcome: "failed", ...tally, detail: message };
  }

  if (members.length < d.maxMembers) {
    await db
      .update(gtmMonitors)
      .set({ status: "idle", statusReason: null, cursor: null, currentCheckId: null, lastCheckAt: now, nextCheckAt: nextCheckAfter(now, m.cadence), updatedAt: now })
      .where(eq(gtmMonitors.id, m.id));
    await finishCheck(checkId, "completed", tally, null, now, true);
    return { monitorId, outcome: "completed", ...tally };
  }
  await db.update(gtmMonitors).set({ cursor: lastKey, updatedAt: now }).where(eq(gtmMonitors.id, m.id));
  await finishCheck(checkId, "running", tally, null, now, false);
  return { monitorId, outcome: "progress", ...tally };
}

async function finishCheck(checkId: string, status: string, t: { membersChecked: number; signals: number; credits: number }, error: string | null, now: Date, done: boolean) {
  await db
    .update(gtmMonitorChecks)
    .set({
      status,
      membersChecked: sql`${gtmMonitorChecks.membersChecked} + ${t.membersChecked}`,
      signals: sql`${gtmMonitorChecks.signals} + ${t.signals}`,
      credits: sql`${gtmMonitorChecks.credits} + ${String(t.credits)}::numeric`,
      error,
      finishedAt: done || status !== "running" ? now : null,
    })
    .where(eq(gtmMonitorChecks.id, checkId));
}

async function companyDomain(orgId: string, hubspotCompanyId: string | null): Promise<string | null> {
  if (!hubspotCompanyId) return null;
  const [r] = await client.unsafe(`SELECT properties->>'domain' AS d FROM crm_objects WHERE org_id = $1::uuid AND object_type = 'companies' AND hubspot_id = $2`, [orgId, hubspotCompanyId]);
  return (r?.d as string | null) ?? null;
}

/** Contact details read from the HubSpot mirror at check time; never copied into GTM tables. */
async function contactRefs(orgId: string, ids: string[]) {
  const map = new Map<string, { email: string | null; firstName: string | null; lastName: string | null; companyDomain: string | null }>();
  if (ids.length === 0) return map;
  const rows = await client.unsafe(
    `SELECT p.hubspot_id, p.properties->>'email' AS email, p.properties->>'firstname' AS fn, p.properties->>'lastname' AS ln, c.properties->>'domain' AS domain
     FROM crm_objects p LEFT JOIN crm_objects c ON c.org_id = p.org_id AND c.object_type = 'companies' AND c.hubspot_id = p.associations->'companies'->>0
     WHERE p.org_id = $1::uuid AND p.object_type = 'contacts' AND p.hubspot_id = ANY($2::text[])`,
    [orgId, ids]
  );
  for (const r of rows) {
    map.set(String(r.hubspot_id), { email: (r.email as string | null) ?? null, firstName: (r.fn as string | null) ?? null, lastName: (r.ln as string | null) ?? null, companyDomain: (r.domain as string | null) ?? null });
  }
  return map;
}

type Monitor = typeof gtmMonitors.$inferSelect;
type Member = typeof gtmListMembers.$inferSelect;

async function readSnapshot<T>(monitorId: string, memberKey: string): Promise<{ state: T; observedAt: Date } | null> {
  const [s] = await db
    .select({ state: gtmMonitorSnapshots.state, observedAt: gtmMonitorSnapshots.observedAt })
    .from(gtmMonitorSnapshots)
    .where(and(eq(gtmMonitorSnapshots.monitorId, monitorId), eq(gtmMonitorSnapshots.memberKey, memberKey)))
    .limit(1);
  return s ? { state: s.state as T, observedAt: s.observedAt } : null;
}

async function writeSnapshot(m: Monitor, memberKey: string, state: unknown, now: Date) {
  await db
    .insert(gtmMonitorSnapshots)
    .values({ orgId: m.orgId, monitorId: m.id, memberKey, state, observedAt: now })
    .onConflictDoUpdate({ target: [gtmMonitorSnapshots.monitorId, gtmMonitorSnapshots.memberKey], set: { state, observedAt: now } });
}

async function applyNewPeople(m: Monitor, checkId: string, member: Member, found: ProviderPerson[], now: Date): Promise<number> {
  const prev = await readSnapshot<NewPeopleState>(m.id, member.memberKey);
  const diff = diffNewPeople(prev?.state ?? null, found);
  const since = prev ? prev.observedAt.toISOString() : null;
  const accountName = member.name ?? member.domain ?? "an account";
  const rows: (typeof gtmSignals.$inferInsert)[] = diff.newPeople.map((p) => ({
    orgId: m.orgId,
    monitorId: m.id,
    listId: m.listId,
    checkId,
    type: "new_target_person",
    memberKey: member.memberKey,
    hubspotCompanyId: member.hubspotCompanyId,
    // providerId lets a user reveal this (storable) person's work email later.
    subject: { personName: p.name, title: p.title, accountName, accountDomain: member.domain, linkedinUrl: p.linkedinUrl, countryCode: p.countryCode, providerId: p.providerId },
    evidence: { provider: "apollo", operation: "people search (free)", observedAt: now.toISOString(), previousObservedAt: since, titlesWatched: (m.config as { titles?: string[] }).titles ?? [] },
  }));
  if (diff.hiddenIncrease > 0) {
    rows.push({
      orgId: m.orgId,
      monitorId: m.id,
      listId: m.listId,
      checkId,
      type: "new_target_people_count",
      memberKey: member.memberKey,
      hubspotCompanyId: member.hubspotCompanyId,
      subject: { count: diff.hiddenIncrease, accountName, accountDomain: member.domain },
      evidence: { provider: "apollo", operation: "people search (free)", observedAt: now.toISOString(), previousObservedAt: since, note: "Details are not stored for people in the UK, EEA, Switzerland or with no known country." },
    });
  }
  if (rows.length) await insertSignals(m.orgId, rows);
  await writeSnapshot(m, member.memberKey, diff.state, now);
  return rows.length;
}

async function applyJobChange(
  m: Monitor,
  checkId: string,
  member: Member,
  contact: { firstName: string | null; lastName: string | null },
  person: ProviderPerson,
  credits: number,
  now: Date,
  getIndex: () => Promise<CompanyIndex>
): Promise<number> {
  const prev = await readSnapshot<JobState>(m.id, member.memberKey);
  const diff = diffJob(prev?.state ?? null, jobStateOf(person));
  await writeSnapshot(m, member.memberKey, diff.state, now);
  if (!diff.change) return 0;
  // The HubSpot name, not Apollo's: this is our contact.
  const name =
    [contact.firstName, contact.lastName].filter(Boolean).join(" ") ||
    person.fullName ||
    [person.firstName, person.lastName].filter(Boolean).join(" ") ||
    "A contact";
  const subject: Record<string, unknown> = { personName: name, from: diff.change.from, to: diff.change.to };
  const evidence: Record<string, unknown> = {
    provider: "apollo",
    operation: "person match (paid)",
    observedAt: now.toISOString(),
    previousObservedAt: prev?.observedAt.toISOString() ?? null,
  };
  let hubspotCompanyId: string | null = null;
  if (diff.change.kind === "moved") {
    // Is the new employer already ours? Say how we know either way.
    const to = diff.change.to;
    const match = matchAccount(accountIdentity({ name: to.employerName ?? "", domain: to.employerDomain }), await getIndex());
    const matched = match.matchStatus === "matched" && match.hubspotCompanyId;
    hubspotCompanyId = matched ? match.hubspotCompanyId : null;
    const record = matched ? (await getIndex()).records.find((r) => r.hubspotId === match.hubspotCompanyId) : undefined;
    subject.prospect = matched
      ? {
          // "new prospect" unless the account is a customer or has an open deal.
          label: match.isCustomer || match.hasOpenDeal ? "existing_account" : "new_prospect",
          inHubSpot: true,
          accountName: record?.name ?? to.employerName,
          hubspotCompanyId: match.hubspotCompanyId,
          isCustomer: match.isCustomer,
          hasOpenDeal: match.hasOpenDeal,
        }
      : { label: "new_prospect", inHubSpot: false, accountName: to.employerName, hubspotCompanyId: null, isCustomer: false, hasOpenDeal: false };
    evidence.match = matched
      ? { found: true, method: match.matchMethod, comparedDomain: match.comparedDomain, comparedName: match.comparedName }
      : {
          found: false,
          method: null,
          note: match.matchStatus === "ambiguous"
            ? `${match.candidateIds.length} possible HubSpot companies; none counted as a match`
            : `No HubSpot company found for ${to.employerDomain ?? to.employerName ?? "the new employer"}`,
        };
  }
  await insertSignals(m.orgId, [{
    orgId: m.orgId,
    monitorId: m.id,
    listId: m.listId,
    checkId,
    type: diff.change.kind === "moved" ? "person_moved" : "title_changed",
    memberKey: member.memberKey,
    hubspotContactId: member.hubspotContactId,
    hubspotCompanyId,
    subject,
    evidence,
    credits: String(credits),
  }]);
  return 1;
}
