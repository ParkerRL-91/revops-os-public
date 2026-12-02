"use client";

import { Fragment, useCallback, useEffect, useState } from "react";
import { BarChart3, Download } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { fetchJson } from "@/lib/fetch-json";
import { formatCount } from "@/lib/format";

interface Row { weekStart: string; type: string; signals: number; actioned: number; dismissed: number }
interface Week { weekStart: string; signals: number; actioned: number; dismissed: number; credits: number; creditsPerActioned: number | null }
interface OwnerRow { ownerId: string; ownerName: string; received: number; actionedInTime: number; overdue: number; medianHoursToAction: number | null }
interface Report { weeks: Week[]; rows: Row[]; totals: Omit<Week, "weekStart">; owners: { timezone: string; sinceWeek: string; rows: OwnerRow[] } }
interface DrillSignal { id: string; type: string; status: string; title: string; createdAt: string; credits?: number; dueAt?: string | null }
interface DrillCredit { createdAt: string; scope: string; credits: number }
interface Drill { label: string; week?: string; kind: "signals" | "credits" | "owner"; type?: string; status?: string; owner?: string; metric?: string }

const TYPE_LABELS: Record<string, string> = {
  person_moved: "Buyer moved",
  title_changed: "Title changed",
  new_target_person: "New person at a target account",
  new_target_people_count: "New people at a target account (count only)",
};
const credits = (n: number | null) => (n === null ? "—" : formatCount(n));

export default function GtmReportsPage() {
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [drill, setDrill] = useState<Drill | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchJson<Report>("/api/gtm/reports")
      .then((b) => !cancelled && (setReport(b), setError(null)))
      .catch((e: unknown) => !cancelled && (setReport(null), setError(e instanceof Error ? e.message : "Failed to load the report")));
    return () => {
      cancelled = true;
    };
  }, [reload]);
  const retry = useCallback(() => setReload((k) => k + 1), []);

  if (error) return <ErrorState title="Could not load the monitoring report" message={error} onRetry={retry} />;
  if (!report) return <p className="text-sm text-foreground-secondary">Loading the report…</p>;

  const count = (n: number, d: Drill) =>
    n === 0 ? (
      <span className="text-foreground-secondary">0</span>
    ) : (
      <button type="button" className="font-medium text-accent hover:underline" onClick={() => setDrill(d)} aria-label={`Show the ${formatCount(n)} ${d.label}`}>
        {formatCount(n)}
      </button>
    );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-foreground">Monitoring report</h1>
          <p className="mt-1 max-w-3xl text-sm text-foreground-secondary">
            This report shows what monitors found each week over the last 12 weeks, how many signals someone acted on, and what the monitoring cost. Credits are the settled Apollo spend of monitor checks and email reveals that week; credits per actioned signal divides that spend by the signals marked actioned. Click any number to see the records behind it.
          </p>
        </div>
        {report.weeks.length > 0 && (
          <Button asChild variant="outline" size="sm">
            <a href="/api/gtm/reports/export" download>
              <Download className="mr-1.5 h-4 w-4" /> Download the report as CSV
            </a>
          </Button>
        )}
      </div>

      {report.weeks.length === 0 ? (
        <EmptyState
          icon={<BarChart3 className="h-8 w-8" />}
          title="No monitoring activity in the last 12 weeks"
          description="The report fills in once a monitor has checked a list and found changes or spent credits."
          actionLabel="Set up a monitor on a list"
          actionHref="/gtm/lists"
        />
      ) : (
        <>
          <Card>
            <CardContent className="grid grid-cols-2 gap-4 pt-4 text-sm sm:grid-cols-4">
              <div><p className="text-foreground-secondary">Signals found</p><p className="text-xl font-semibold">{formatCount(report.totals.signals)}</p></div>
              <div><p className="text-foreground-secondary">Signals actioned</p><p className="text-xl font-semibold">{formatCount(report.totals.actioned)}</p></div>
              <div><p className="text-foreground-secondary">Credits spent</p><p className="text-xl font-semibold">{formatCount(report.totals.credits)}</p></div>
              <div><p className="text-foreground-secondary">Credits per actioned signal</p><p className="text-xl font-semibold">{credits(report.totals.creditsPerActioned)}</p></div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle className="text-base">Signals and spend by week</CardTitle></CardHeader>
            <CardContent className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-xs text-foreground-secondary">
                    <th className="py-2 pr-3 font-medium">Week starting</th>
                    <th className="py-2 pr-3 font-medium">Signal type</th>
                    <th className="py-2 pr-3 text-right font-medium">Signals</th>
                    <th className="py-2 pr-3 text-right font-medium">Actioned</th>
                    <th className="py-2 pr-3 text-right font-medium">Dismissed</th>
                    <th className="py-2 pr-3 text-right font-medium">Credits</th>
                    <th className="py-2 text-right font-medium">Credits per actioned</th>
                  </tr>
                </thead>
                <tbody>
                  {report.weeks.map((w) => (
                    <Fragment key={w.weekStart}>
                      {report.rows
                        .filter((r) => r.weekStart === w.weekStart)
                        .map((r) => (
                          <tr key={`${r.weekStart}-${r.type}`} className="border-b border-border/50">
                            <td className="py-1.5 pr-3 text-foreground-secondary">{r.weekStart}</td>
                            <td className="py-1.5 pr-3">{TYPE_LABELS[r.type] ?? r.type}</td>
                            <td className="py-1.5 pr-3 text-right">{count(r.signals, { label: `${TYPE_LABELS[r.type] ?? r.type} signals in the week of ${r.weekStart}`, week: r.weekStart, kind: "signals", type: r.type })}</td>
                            <td className="py-1.5 pr-3 text-right">{count(r.actioned, { label: `actioned ${TYPE_LABELS[r.type] ?? r.type} signals in the week of ${r.weekStart}`, week: r.weekStart, kind: "signals", type: r.type, status: "actioned" })}</td>
                            <td className="py-1.5 pr-3 text-right">{count(r.dismissed, { label: `dismissed ${TYPE_LABELS[r.type] ?? r.type} signals in the week of ${r.weekStart}`, week: r.weekStart, kind: "signals", type: r.type, status: "dismissed" })}</td>
                            <td className="py-1.5 pr-3" />
                            <td className="py-1.5" />
                          </tr>
                        ))}
                      <tr className="border-b border-border bg-surface-hover font-medium">
                        <td className="py-1.5 pr-3">{w.weekStart}</td>
                        <td className="py-1.5 pr-3">Week total</td>
                        <td className="py-1.5 pr-3 text-right">{count(w.signals, { label: `signals in the week of ${w.weekStart}`, week: w.weekStart, kind: "signals" })}</td>
                        <td className="py-1.5 pr-3 text-right">{count(w.actioned, { label: `actioned signals in the week of ${w.weekStart}`, week: w.weekStart, kind: "signals", status: "actioned" })}</td>
                        <td className="py-1.5 pr-3 text-right">{count(w.dismissed, { label: `dismissed signals in the week of ${w.weekStart}`, week: w.weekStart, kind: "signals", status: "dismissed" })}</td>
                        <td className="py-1.5 pr-3 text-right">{count(w.credits, { label: `credit settlements in the week of ${w.weekStart}`, week: w.weekStart, kind: "credits" })}</td>
                        <td className="py-1.5 text-right">{credits(w.creditsPerActioned)}</td>
                      </tr>
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>

        </>
      )}

      {report.owners.rows.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Response by owner over the same weeks</CardTitle>
            <p className="text-sm text-foreground-secondary">
              Each signal is assigned to a HubSpot owner with a deadline in business days. Actioned within deadline counts signals marked actioned before they were due; overdue counts signals still needing action after their due time. Median time to act leaves out Saturdays and Sundays ({report.owners.timezone}). Click any number to see the signals behind it.
            </p>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-left text-xs text-foreground-secondary">
                  <th className="py-2 pr-3 font-medium">Owner</th>
                  <th className="py-2 pr-3 text-right font-medium">Received</th>
                  <th className="py-2 pr-3 text-right font-medium">Actioned within deadline</th>
                  <th className="py-2 pr-3 text-right font-medium">Overdue now</th>
                  <th className="py-2 text-right font-medium">Median business hours to act</th>
                </tr>
              </thead>
              <tbody>
                {report.owners.rows.map((o) => (
                  <tr key={o.ownerId} className="border-b border-border/50">
                    <td className="py-1.5 pr-3">{o.ownerName}</td>
                    <td className="py-1.5 pr-3 text-right">{count(o.received, { label: `signals assigned to ${o.ownerName}`, kind: "owner", owner: o.ownerId, metric: "received" })}</td>
                    <td className="py-1.5 pr-3 text-right">{count(o.actionedInTime, { label: `signals ${o.ownerName} actioned within the deadline`, kind: "owner", owner: o.ownerId, metric: "actioned_in_time" })}</td>
                    <td className="py-1.5 pr-3 text-right">{count(o.overdue, { label: `overdue signals assigned to ${o.ownerName}`, kind: "owner", owner: o.ownerId, metric: "overdue" })}</td>
                    <td className="py-1.5 text-right">{o.medianHoursToAction === null ? "—" : o.medianHoursToAction.toFixed(1)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      {drill && <DrillDown key={JSON.stringify(drill)} drill={drill} onClose={() => setDrill(null)} />}
    </div>
  );
}

function DrillDown({ drill, onClose }: { drill: Drill; onClose: () => void }) {
  const [data, setData] = useState<{ signals?: DrillSignal[]; credits?: DrillCredit[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const q = new URLSearchParams({ kind: drill.kind });
    if (drill.week) q.set("week", drill.week);
    if (drill.type) q.set("type", drill.type);
    if (drill.status) q.set("status", drill.status);
    if (drill.owner) q.set("owner", drill.owner);
    if (drill.metric) q.set("metric", drill.metric);
    fetchJson<{ signals?: DrillSignal[]; credits?: DrillCredit[] }>(`/api/gtm/reports/drill?${q}`)
      .then((b) => !cancelled && setData(b))
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : "Failed to load the rows"));
    return () => {
      cancelled = true;
    };
  }, [drill, reload]);

  return (
    <Card data-testid="drill-down">
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle className="text-base">The {drill.label}</CardTitle>
        <Button variant="ghost" size="sm" onClick={onClose}>Close the list</Button>
      </CardHeader>
      <CardContent>
        {error ? (
          <ErrorState compact title="Could not load these rows" message={error} onRetry={() => { setError(null); setReload((k) => k + 1); }} />
        ) : !data ? (
          <p className="text-sm text-foreground-secondary">Loading…</p>
        ) : data.credits ? (
          <table className="w-full text-sm">
            <tbody>
              {data.credits.map((c, i) => (
                <tr key={i} className="border-b border-border/50">
                  <td className="py-1.5 pr-3 text-foreground-secondary">{c.createdAt.slice(0, 16).replace("T", " ")} UTC</td>
                  <td className="py-1.5 pr-3">{c.scope}</td>
                  <td className="py-1.5 text-right">{formatCount(c.credits)} credits</td>
                </tr>
              ))}
              <tr className="font-medium">
                <td className="py-1.5 pr-3" colSpan={2}>Total of these settlements</td>
                <td className="py-1.5 text-right">{formatCount(data.credits.reduce((n, c) => n + c.credits, 0))} credits</td>
              </tr>
            </tbody>
          </table>
        ) : (
          <ul className="space-y-1.5 text-sm">
            {(data.signals ?? []).map((s) => (
              <li key={s.id} className="flex flex-wrap justify-between gap-2 border-b border-border/50 pb-1.5">
                <span>{s.title}</span>
                <span className="text-xs text-foreground-secondary">
                  {s.createdAt.slice(0, 10)} · {s.status === "new" ? "needs action" : s.status}
                  {s.dueAt ? ` · due ${s.dueAt.slice(0, 10)}` : ""}
                  {s.credits === undefined ? "" : ` · ${s.credits > 0 ? `${formatCount(s.credits)} credits` : "no credits"}`}
                </span>
              </li>
            ))}
            <li className="pt-1 text-xs text-foreground-secondary">{formatCount(data.signals?.length ?? 0)} signals listed. Act on them on the Signals page.</li>
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
