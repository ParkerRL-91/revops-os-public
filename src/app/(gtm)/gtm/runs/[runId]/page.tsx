"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { AlertTriangle, Check, CircleSlash, Eye, Minus } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { formatCount } from "@/lib/format";
import { REASON_LABELS, REASON_ORDER, type SuppressionReason } from "@/lib/gtm/suppression";
import { estimateApollo } from "@/lib/gtm/providers/apollo/costs";
import { CreditEstimate } from "@/components/gtm/credit-estimate";

interface RunAccount {
  id: string;
  accountId: string;
  decision: "included" | "suppressed" | "review";
  suppressionReason: SuppressionReason | null;
  suppressionEvidence: Record<string, unknown>;
  humanDecision: "accepted" | "rejected" | "held" | null;
  enrichedAt: string | null;
  name: string | null;
  domain: string | null;
  country: string | null;
  industry: string | null;
  employeeCount: number | null;
  matchStatus: string | null;
  hubspotCompanyId: string | null;
  hubspotCompanyName: string | null;
  hubspotCompanyStillSynced: boolean;
}

interface RunCredits {
  cap: number | null;
  remaining: number | null;
  runBudget: number | null;
}

interface AccountList {
  id: string;
  name: string;
  kind: string;
}

interface Run {
  id: string;
  status: string;
  counts: { discovered?: number; duplicates?: number; included?: number; suppressed?: number; review?: number; byReason?: Record<string, number> } | null;
  dataSyncedAt: string | null;
  estimatedCredits: string | null;
  confirmedCredits: string | null;
  actualCredits: string | null;
  errorMessage?: string | null;
}

interface Load {
  key: number;
  run: Run | null;
  accounts: RunAccount[];
  sourceReady: boolean;
  credits: RunCredits | null;
  hubId: string | null;
  error: string | null;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

async function loadRun(runId: string, key: number): Promise<Load> {
  const fail = (error: string): Load => ({ key, run: null, accounts: [], sourceReady: false, credits: null, hubId: null, error });
  try {
    const res = await fetch(`/api/gtm/runs/${encodeURIComponent(runId)}`);
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      body = undefined;
    }
    if (!res.ok) {
      const msg = isObject(body) && typeof body.error === "string" && body.error.trim() ? body.error : null;
      return fail(msg ?? `Could not load this run (HTTP ${res.status})`);
    }
    if (!isObject(body) || !isObject(body.run) || !Array.isArray(body.accounts)) {
      return fail("The run response was not understood");
    }
    return {
      key,
      run: body.run as unknown as Run,
      accounts: body.accounts as RunAccount[],
      sourceReady: body.sourceReady === true,
      credits: isObject(body.credits) ? (body.credits as unknown as RunCredits) : null,
      hubId: typeof body.hubId === "string" ? body.hubId : null,
      error: null,
    };
  } catch {
    return fail("Could not reach the server. Check your connection and try again.");
  }
}

const STATUS_LABEL: Record<string, string> = {
  discovering: "Discovering accounts (1 credit per search page)",
  awaiting_enrichment: "Waiting for you to choose",
  enriching: "Enriching the rows you accepted",
  ready_for_review: "Ready to review",
  complete: "Complete",
  failed: "Failed",
  cancelled: "Cancelled",
};

/** Who caused a suppression, read against the mirror today. */
function HubSpotRecord({ account, hubId }: { account: RunAccount; hubId: string | null }) {
  if (!account.hubspotCompanyId) return null;
  if (!account.hubspotCompanyStillSynced) {
    return <span className="text-xs text-warning">HubSpot record {account.hubspotCompanyId} no longer synced</span>;
  }
  const label = account.hubspotCompanyName ?? `HubSpot company ${account.hubspotCompanyId}`;
  return hubId ? (
    <a
      href={`https://app.hubspot.com/contacts/${hubId}/company/${account.hubspotCompanyId}`}
      target="_blank"
      rel="noreferrer"
      className="text-xs text-accent hover:underline"
    >
      {label}
    </a>
  ) : (
    <span className="text-xs text-foreground-secondary">{label}</span>
  );
}

const creditWord = (n: number) => `${formatCount(n)} credit${n === 1 ? "" : "s"}`;

function formatWhen(iso: string | null): string {
  if (!iso) return "unknown";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "unknown" : d.toISOString().replace("T", " ").slice(0, 16);
}

export default function GtmRunPage() {
  // useParams rather than unwrapping the server-supplied params promise with use(): this is a
  // client component, and the hook gives the same value without suspending.
  const routeParams = useParams<{ runId: string }>();
  const runId = typeof routeParams?.runId === "string" ? routeParams.runId : "";
  const [load, setLoad] = useState<Load | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [accepted, setAccepted] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [lists, setLists] = useState<AccountList[] | null>(null);
  const [listId, setListId] = useState("");
  const [listMessage, setListMessage] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    loadRun(runId, reloadKey).then((next) => {
      if (!cancelled) setLoad(next);
    });
    return () => {
      cancelled = true;
    };
  }, [runId, reloadKey]);

  const current = load?.key === reloadKey ? load : null;

  // Enrichment runs on a 5-minute sweep; keep the page current while it does.
  const liveStatus = load?.run?.status;
  useEffect(() => {
    if (liveStatus !== "enriching" && liveStatus !== "discovering") return;
    const t = setInterval(() => setReloadKey((k) => k + 1), 15_000);
    return () => clearInterval(t);
  }, [liveStatus]);

  const included = useMemo(
    () => (current?.accounts ?? []).filter((a) => a.decision === "included"),
    [current]
  );
  const review = useMemo(() => (current?.accounts ?? []).filter((a) => a.decision === "review"), [current]);
  const suppressed = useMemo(
    () => (current?.accounts ?? []).filter((a) => a.decision === "suppressed"),
    [current]
  );

  const toggle = useCallback((accountId: string) => {
    setAccepted((prev) => {
      const next = new Set(prev);
      if (next.has(accountId)) next.delete(accountId);
      else next.add(accountId);
      return next;
    });
  }, []);

  const confirm = useCallback(async () => {
    setConfirming(true);
    setConfirmError(null);
    try {
      const res = await fetch(`/api/gtm/runs/${encodeURIComponent(runId)}/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ acceptedAccountIds: [...accepted] }),
      });
      const body: unknown = await res.json().catch(() => undefined);
      if (!res.ok) {
        const msg = isObject(body) && typeof body.error === "string" ? body.error : `Confirmation failed (HTTP ${res.status})`;
        setConfirmError(msg);
        return;
      }
      setReloadKey((k) => k + 1);
      setAccepted(new Set());
    } catch {
      setConfirmError("Could not reach the server. Nothing was spent.");
    } finally {
      setConfirming(false);
    }
  }, [runId, accepted]);

  const cancel = async () => {
    if (!window.confirm("Cancel this run? Nothing more will be enriched, and every credit reserved but not spent goes back to the monthly balance.")) return;
    setCancelling(true);
    setConfirmError(null);
    try {
      const res = await fetch(`/api/gtm/runs/${encodeURIComponent(runId)}/cancel`, { method: "POST" });
      const body: unknown = await res.json().catch(() => undefined);
      if (!res.ok) {
        setConfirmError(isObject(body) && typeof body.error === "string" ? body.error : `Could not cancel the run (HTTP ${res.status})`);
        return;
      }
      setReloadKey((k) => k + 1);
    } catch {
      setConfirmError("Could not reach the server. The run was not cancelled.");
    } finally {
      setCancelling(false);
    }
  };

  const loadLists = async () => {
    setListMessage(null);
    try {
      const res = await fetch("/api/gtm/lists");
      const body = (await res.json().catch(() => undefined)) as { lists?: AccountList[]; error?: string } | undefined;
      if (!res.ok || !Array.isArray(body?.lists)) throw new Error(body?.error ?? `Could not load lists (HTTP ${res.status})`);
      const accountLists = body.lists.filter((l) => l.kind === "account");
      setLists(accountLists);
      setListId(accountLists[0]?.id ?? "");
    } catch (e) {
      setListMessage({ ok: false, text: e instanceof Error ? e.message : "Could not load lists" });
    }
  };

  const addToList = async () => {
    if (!listId) return;
    setListMessage(null);
    try {
      const res = await fetch(`/api/gtm/lists/${encodeURIComponent(listId)}/members`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: "run", runId }),
      });
      const body = (await res.json().catch(() => undefined)) as { added?: number; skipped?: number; error?: string } | undefined;
      if (!res.ok) throw new Error(body?.error ?? `Could not add to the list (HTTP ${res.status})`);
      const name = lists?.find((l) => l.id === listId)?.name ?? "the list";
      setListMessage({ ok: true, text: `Added ${formatCount(body?.added ?? 0)} to ${name}${body?.skipped ? `; ${formatCount(body.skipped)} were already on it` : ""}.` });
    } catch (e) {
      setListMessage({ ok: false, text: e instanceof Error ? e.message : "Could not add to the list" });
    }
  };

  if (current === null) return <div className="text-sm text-foreground-secondary">Loading the run…</div>;
  if (current.error) return <ErrorState message={current.error} onRetry={() => setReloadKey((k) => k + 1)} />;

  const run = current.run!;
  const counts = run.counts ?? {};
  const byReason = counts.byReason ?? {};
  const awaiting = run.status === "awaiting_enrichment";
  const waitingForApollo = run.status === "enriching" && !current.sourceReady;
  const cancellable = awaiting || run.status === "enriching";
  const credits = current.credits;
  const acceptedRows = current.accounts.filter((a) => a.humanDecision === "accepted").length;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-foreground">Run</h1>
        <p className="mt-1 text-sm text-foreground-secondary">
          {waitingForApollo ? "Waiting for Apollo" : STATUS_LABEL[run.status] ?? run.status} · {formatCount(counts.discovered ?? 0)} found
          {(counts.duplicates ?? 0) > 0 ? ` (${formatCount(counts.duplicates ?? 0)} returned twice, listed once)` : ""} ·{" "}
          {formatCount(counts.included ?? 0)} to consider
        </p>
        {/* How stale the mirror was when suppression ran. An honest caveat: a run matched against
            a day-old mirror can suppress on a day-old answer. */}
        <p className="mt-0.5 text-xs text-foreground-muted">
          Matched against HubSpot data from {formatWhen(run.dataSyncedAt)}
        </p>
        {waitingForApollo && (
          <p className="mt-2 text-sm text-warning">
            Apollo is not connected, so enrichment is paused and nothing is being spent. It resumes on its own once a
            verified source is connected on <Link href="/gtm/sources" className="underline">Sources and credits</Link>.
          </p>
        )}
        {cancellable && (
          <Button size="sm" variant="outline" className="mt-3" onClick={cancel} disabled={cancelling}>
            {cancelling ? "Cancelling…" : "Cancel this run"}
          </Button>
        )}
        {run.status === "enriching" && !waitingForApollo && (
          <p className="mt-2 text-sm text-foreground-secondary">
            {formatCount(Number(run.confirmedCredits ?? 0))} credits are reserved. Enrichment starts within five minutes and this page updates on its own.
          </p>
        )}
        {run.status === "ready_for_review" && run.confirmedCredits !== null && (
          <p className="mt-2 text-sm text-foreground-secondary">
            Enrichment spent {formatCount(Number(run.actualCredits ?? 0))} of the {formatCount(Number(run.confirmedCredits))} credits reserved; the rest went back to the monthly balance.
          </p>
        )}
      </div>

      {/* The panel that makes the rest believable. Seeing 97 vanish with reasons is persuasive;
          seeing 3 survive with no explanation is indistinguishable from a broken query. */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <CircleSlash className="h-4 w-4 text-foreground-muted" />
            Why {formatCount(counts.suppressed ?? 0)} were removed
          </CardTitle>
        </CardHeader>
        <CardContent>
          {(counts.suppressed ?? 0) === 0 ? (
            <p className="text-sm text-foreground-secondary">Nothing was removed. Every account found is new to you.</p>
          ) : (
            <ul className="space-y-1 text-sm">
              {REASON_ORDER.filter((reason) => (byReason[reason] ?? 0) > 0).map((reason) => (
                <li key={reason} className="flex items-center justify-between">
                  <span className="text-foreground">{REASON_LABELS[reason]}</span>
                  <span className="font-medium text-foreground">{formatCount(byReason[reason] ?? 0)}</span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {review.length > 0 && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base">
              <Eye className="h-4 w-4 text-warning" />
              {/* Counts the rows actually listed, not the run's tally: if the two ever disagree,
                  the heading should describe what is on screen. */}
              {formatCount(review.length)} {review.length === 1 ? "needs" : "need"} a human
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {/* These are neither suppressed nor included: guessing either way is how you
                silently hide pipeline or silently cold-mail a customer. */}
            {review.map((account) => (
              <div key={account.id} className="flex items-center justify-between gap-4">
                <span className="text-foreground">{account.name ?? account.domain ?? "Unnamed"}</span>
                <Badge variant="outline" className="bg-warning/10 text-warning border-warning/30">
                  {account.suppressionReason ? REASON_LABELS[account.suppressionReason] : "Needs review"}
                </Badge>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="flex flex-row items-center justify-between pb-3">
          <CardTitle className="text-base">{formatCount(included.length)} to consider</CardTitle>
          {awaiting && (
            <div className="flex items-center gap-3">
              <span className="text-sm text-foreground-secondary">{formatCount(accepted.size)} selected</span>
              <Button size="sm" onClick={confirm} disabled={confirming}>
                {confirming ? "Confirming…" : accepted.size === 0 ? "Finish without enriching" : `Enrich ${accepted.size}`}
              </Button>
            </div>
          )}
        </CardHeader>
        {/* The cost of the paid action, shown before it can be started. */}
        {awaiting && accepted.size > 0 && (
          <div className="border-b border-border px-4 pb-3">
            <CreditEstimate estimate={estimateApollo({ kind: "enrichCompany", count: accepted.size })} />
            {/* What the spend is measured against, next to the estimate. */}
            <p className="mt-1 text-xs text-foreground-secondary">
              {credits?.remaining === null || credits?.remaining === undefined
                ? "No monthly cap is set."
                : `${creditWord(credits.remaining)} left this month${credits.cap !== null ? ` of ${creditWord(credits.cap)}` : ""}.`}{" "}
              {credits?.runBudget !== null && credits?.runBudget !== undefined
                ? `This run's budget is ${creditWord(credits.runBudget)}.`
                : "This run has no budget of its own, so only the monthly cap applies."}
            </p>
          </div>
        )}
        <CardContent className="p-0">
          {confirmError && (
            <p className="border-border border-b bg-danger/10 px-4 py-2 text-sm text-danger" role="alert">
              {confirmError}
            </p>
          )}
          {included.length === 0 ? (
            <div className="p-4">
              <EmptyState
                icon={<Minus className="h-7 w-7 text-foreground-muted" />}
                title="Nothing new here"
                description="Every account this run found, you already know. That is a useful answer — it means the audience is already covered."
                actionLabel=""
              />
            </div>
          ) : (
            <table className="w-full text-sm">
              <thead className="border-border border-b bg-background-secondary text-left text-xs uppercase tracking-wide text-foreground-secondary">
                <tr>
                  <th className="w-10 px-4 py-2" />
                  <th className="px-4 py-2 font-medium">Account</th>
                  <th className="px-4 py-2 font-medium">Country</th>
                  <th className="px-4 py-2 font-medium">Industry</th>
                  <th className="px-4 py-2 font-medium">People</th>
                </tr>
              </thead>
              <tbody className="divide-border divide-y">
                {included.map((account) => {
                  const isAccepted = accepted.has(account.accountId);
                  return (
                    <tr key={account.id} className={isAccepted ? "bg-success/10" : "hover:bg-background-tertiary"}>
                      <td className="px-4 py-3">
                        {awaiting && (
                          <button
                            type="button"
                            onClick={() => toggle(account.accountId)}
                            aria-pressed={isAccepted}
                            aria-label={`${isAccepted ? "Remove" : "Enrich"} ${account.name ?? account.domain ?? "this account"}`}
                            className={
                              isAccepted
                                ? "flex h-5 w-5 items-center justify-center rounded border border-emerald-600 bg-emerald-600 text-white"
                                : "flex h-5 w-5 items-center justify-center rounded border border-border"
                            }
                          >
                            {isAccepted && <Check className="h-3 w-3" />}
                          </button>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-foreground">{account.name ?? "Unnamed"}</div>
                        {account.domain && <div className="text-xs text-foreground-secondary">{account.domain}</div>}
                      </td>
                      <td className="px-4 py-3 text-foreground">{account.country ?? "—"}</td>
                      <td className="px-4 py-3 text-foreground">{account.industry ?? "—"}</td>
                      <td className="px-4 py-3 text-foreground">
                        {account.employeeCount === null ? "—" : formatCount(account.employeeCount)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>

      {suppressed.length > 0 && (
        <details className="border-border rounded-lg border bg-surface">
          <summary className="cursor-pointer px-4 py-3 text-sm font-medium text-foreground">
            Show the {formatCount(suppressed.length)} removed accounts
          </summary>
          <div className="border-border divide-border divide-y border-t">
            {suppressed.map((account) => (
              <div key={account.id} className="flex items-center justify-between gap-4 px-4 py-2 text-sm">
                <span className="text-foreground">{account.name ?? account.domain ?? "Unnamed"}</span>
                <span className="flex flex-col items-end text-right">
                  <span className="text-xs text-foreground-secondary">
                    {account.suppressionReason ? REASON_LABELS[account.suppressionReason] : "Removed"}
                  </span>
                  <HubSpotRecord account={account} hubId={current.hubId} />
                </span>
              </div>
            ))}
          </div>
        </details>
      )}

      {(run.status === "ready_for_review" || run.status === "complete") && acceptedRows > 0 && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Add the {formatCount(acceptedRows)} accepted accounts to a list</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {lists === null ? (
              <Button size="sm" variant="outline" onClick={loadLists}>Choose a list</Button>
            ) : lists.length === 0 ? (
              <p className="text-foreground-secondary">
                You have no account lists yet. <Link href="/gtm/lists" className="text-accent hover:underline">Create one on Lists</Link>, then come back.
              </p>
            ) : (
              <div className="flex items-center gap-2">
                <select
                  aria-label="Account list"
                  value={listId}
                  onChange={(e) => setListId(e.target.value)}
                  className="h-8 rounded-md border border-border bg-surface px-2 text-sm"
                >
                  {lists.map((l) => (
                    <option key={l.id} value={l.id}>{l.name}</option>
                  ))}
                </select>
                <Button size="sm" onClick={addToList} disabled={!listId}>Add to list</Button>
              </div>
            )}
            {listMessage && <p role={listMessage.ok ? "status" : "alert"} className={listMessage.ok ? "text-success" : "text-danger"}>{listMessage.text}</p>}
          </CardContent>
        </Card>
      )}

      {run.status === "cancelled" && (
        <p className="text-sm text-foreground-secondary">
          {Number(run.actualCredits ?? 0) > 0
            ? `This run was cancelled after enrichment spent ${creditWord(Number(run.actualCredits))}; every credit reserved but not spent went back to the monthly balance.`
            : "This run was cancelled before anything was spent on enrichment."}
        </p>
      )}

      {run.status === "failed" && (
        <p className="flex items-center gap-2 text-sm text-danger">
          <AlertTriangle className="h-4 w-4" />
          {Number(run.actualCredits ?? 0) > 0
            ? `This run failed after spending ${formatCount(Number(run.actualCredits))} credits; the rest of the reservation was released.`
            : "This run failed. Nothing was spent on it."}
          {run.errorMessage ? ` ${run.errorMessage}` : ""}
        </p>
      )}
    </div>
  );
}
