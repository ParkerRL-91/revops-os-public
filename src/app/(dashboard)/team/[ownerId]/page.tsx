"use client";

import { useState, useEffect, useMemo, useCallback } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useOwnerMap } from "@/hooks/use-owner-map";
import { fetchHubId, hubspotDealUrl } from "@/lib/hubspot-links";
import { fetchJson } from "@/lib/fetch-json";
import { useStageMap } from "@/hooks/use-stage-map";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/empty-state";
import { ArrowLeft, ExternalLink, Phone, Users, FileText, CheckSquare, AlertTriangle } from "lucide-react";

interface DealRow {
  id: string;
  hubspot_id: string;
  dealname?: string;
  amount?: string;
  dealstage?: string;
  pipeline?: string;
  closedate?: string;
  hs_is_closed_won?: string;
  hs_is_closed?: string;
}

interface ActivitySummary {
  counts: { calls: number; meetings: number; notes: number; tasks: number };
}

interface TopEngagedResponse {
  topDeals: { hubspotId: string; dealname: string; amount: number; calls: number; meetings: number; notes: number; tasks: number; total: number }[];
}

interface QuarterAttainment {
  period: string;
  effectiveQuota: number;
  actual: number;
  attainment: number;
  isRamp: boolean;
}

interface RepAttainmentData {
  ownerId: string;
  quarters: QuarterAttainment[];
  avgAttainment: number;
  calibratedExpected: number | null;
  isCurrentlyRamping: boolean;
}

interface AttainmentResponse {
  reps: RepAttainmentData[];
  periods: string[];
}

function formatCurrency(n: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);
}

function formatPct(n: number) {
  return `${Math.round(n * 100)}%`;
}

export default function RepDetailPage() {
  const params = useParams<{ ownerId: string }>();
  const router = useRouter();
  const ownerId = decodeURIComponent(params.ownerId);
  const { resolveOwner, loading: ownerMapLoading } = useOwnerMap();
  const { resolveStage } = useStageMap();

  const [deals, setDeals] = useState<DealRow[]>([]);
  const [dealsLoading, setDealsLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [openPipelineAgg, setOpenPipelineAgg] = useState<{ value: number; count: number } | null>(null);
  const [hubId, setHubId] = useState<string | null>(null);
  const [activity, setActivity] = useState<ActivitySummary | null>(null);
  const [topEngaged, setTopEngaged] = useState<TopEngagedResponse | null>(null);
  const [activityError, setActivityError] = useState(false);
  const [attainment, setAttainment] = useState<AttainmentResponse | null>(null);
  const [attainmentLoading, setAttainmentLoading] = useState(true);
  const [attainmentError, setAttainmentError] = useState(false);

  const loadDeals = useCallback(() => {
    if (!ownerId) return;
    setLoadError(false);
    setDealsLoading(true);
    const params = new URLSearchParams({
      objectType: "deals",
      fields: "dealname,amount,dealstage,pipeline,closedate,hs_is_closed_won,hs_is_closed",
      filter_hubspot_owner_id: ownerId,
      limit: "200",
    });
    fetchJson<{ data?: DealRow[] }>(`/api/crm/query?${params.toString()}`)
      .then((d) => setDeals(d.data ?? []))
      .catch(() => {
        setDeals([]);
        setLoadError(true);
      })
      .finally(() => setDealsLoading(false));

    // HubSpot portal ID for deal deep links; links hidden until it resolves.
    fetchHubId().then(setHubId);

    // Headline stat uses a scalar SUM (never truncated) rather than summing
    // the 200-row page above — reps with more than 200 deals would otherwise
    // show an understated pipeline total.
    const aggParams = new URLSearchParams({
      objectType: "deals",
      aggregation: "sum:amount",
      filters: JSON.stringify([
        { field: "hubspot_owner_id", op: "eq", value: ownerId },
        { field: "hs_is_closed", op: "neq", value: "true" },
        { field: "hs_is_closed_won", op: "neq", value: "true" },
      ]),
    });
    fetchJson<{ data?: { value?: number | string | null; count?: number | string | null }[] }>(
      `/api/crm/query?${aggParams.toString()}`,
    )
      .then((d) => {
        const row = d.data?.[0];
        if (row && row.value != null) {
          setOpenPipelineAgg({ value: Number(row.value) || 0, count: Number(row.count) || 0 });
        }
      })
      .catch(() => setOpenPipelineAgg(null));
  }, [ownerId]);

  useEffect(() => {
    // loadDeals sets loading/error state synchronously on entry; this mirrors
    // the accepted fetch-on-mount pattern in use-crm-query.ts.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadDeals();
  }, [loadDeals]);

  const loadActivity = useCallback(() => {
    if (!ownerId) return;
    setActivityError(false);
    fetchJson<ActivitySummary>(`/api/activity/summary?owner=${encodeURIComponent(ownerId)}`)
      .then((d) => setActivity(d))
      .catch(() => {
        setActivity(null);
        setActivityError(true);
      });
    fetchJson<TopEngagedResponse>(`/api/activity/top-engaged?owner=${encodeURIComponent(ownerId)}&limit=10`)
      .then((d) => setTopEngaged(d))
      .catch(() => setTopEngaged(null));
  }, [ownerId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadActivity();
  }, [loadActivity]);

  const loadAttainment = useCallback(() => {
    setAttainmentLoading(true);
    setAttainmentError(false);
    fetchJson<AttainmentResponse>("/api/team/attainment")
      .then((d) => setAttainment(d))
      .catch(() => {
        // Error ≠ empty: a failed load must not render as the
        // "no quota configured" state, which sends users to quota setup.
        setAttainment(null);
        setAttainmentError(true);
      })
      .finally(() => setAttainmentLoading(false));
  }, []);

  useEffect(() => {
    loadAttainment();
  }, [loadAttainment]);

  const repAttainment = useMemo(
    () => attainment?.reps.find((r) => r.ownerId === ownerId) ?? null,
    [attainment, ownerId]
  );

  const openDeals = useMemo(
    () => deals.filter((d) => d.hs_is_closed_won !== "true" && d.hs_is_closed !== "true"),
    [deals]
  );
  const closedWonDeals = useMemo(
    () => deals.filter((d) => d.hs_is_closed_won === "true"),
    [deals]
  );

  const openPipelineValue =
    openPipelineAgg?.value ?? openDeals.reduce((sum, d) => sum + Number(d.amount || 0), 0);
  const openDealCount = openPipelineAgg?.count ?? openDeals.length;

  const repName = ownerMapLoading ? "Loading..." : resolveOwner(ownerId);
  const isUnassigned = !ownerId;
  const counts = activity?.counts ?? { calls: 0, meetings: 0, notes: 0, tasks: 0 };

  return (
    <div className="space-y-6">
      <div>
        <Button variant="ghost" size="sm" onClick={() => router.push("/team")} className="gap-1.5 -ml-2 mb-2 text-foreground-secondary">
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Team Performance
        </Button>
        <div className="flex items-center gap-3">
          <h1 className="text-2xl font-bold text-foreground">{isUnassigned ? "Unassigned" : repName}</h1>
          {repAttainment?.isCurrentlyRamping && (
            <Badge variant="default">Ramping</Badge>
          )}
        </div>
        <p className="text-sm text-foreground-secondary">
          Open pipeline, activity, and quota attainment history for this rep.
        </p>
      </div>

      {loadError && !dealsLoading && (
        <Card>
          <CardContent className="flex flex-col items-center justify-center gap-3 py-10 text-center">
            <p className="text-sm text-danger max-w-md">We couldn&apos;t load this rep&apos;s deals. Retry, and if this keeps happening confirm HubSpot is connected and a sync has completed.</p>
            <Button variant="outline" size="sm" onClick={loadDeals}>Retry</Button>
          </CardContent>
        </Card>
      )}

      {/* Summary cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
        <Card>
          <CardContent className="pt-6">
            <div className="text-sm text-foreground-secondary">Open Pipeline</div>
            <div className="mt-1 text-2xl font-bold text-foreground">{formatCurrency(openPipelineValue)}</div>
            <div className="mt-1 text-xs text-foreground-muted">{openDealCount} open deal{openDealCount !== 1 ? "s" : ""}</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <div className="text-sm text-foreground-secondary">Closed Won</div>
            <div className="mt-1 text-2xl font-bold text-success">{closedWonDeals.length}</div>
            <div className="mt-1 text-xs text-foreground-muted">of {deals.length} deals loaded</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <div className="text-sm text-foreground-secondary">Avg Attainment</div>
            <div className="mt-1 text-2xl font-bold text-foreground">
              {repAttainment ? formatPct(repAttainment.avgAttainment) : "--"}
            </div>
            <div className="mt-1 text-xs text-foreground-muted">rolling 4-quarter average</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <div className="text-sm text-foreground-secondary">Activity (all-time)</div>
            <div className="mt-1 text-2xl font-bold text-foreground">
              {activityError ? "--" : counts.calls + counts.meetings + counts.notes + counts.tasks}
            </div>
            <div className="mt-1 text-xs text-foreground-muted">calls, meetings, notes &amp; tasks logged</div>
          </CardContent>
        </Card>
      </div>

      {/* Attainment history */}
      <Card>
        <CardHeader>
          <CardTitle>Attainment History</CardTitle>
        </CardHeader>
        <CardContent>
          {attainmentLoading ? (
            <div className="py-8 text-center text-sm text-foreground-muted">Loading attainment...</div>
          ) : attainmentError ? (
            <div className="flex flex-col items-center gap-3 py-8 text-center">
              <AlertTriangle className="h-8 w-8 text-danger" />
              <p className="text-sm text-danger max-w-md">
                We couldn&apos;t load attainment data. This is a load error, not a missing
                quota — retry, and if it keeps happening check the server logs.
              </p>
              <Button variant="outline" size="sm" onClick={loadAttainment}>
                Retry
              </Button>
            </div>
          ) : !repAttainment ? (
            <EmptyState
              compact
              title="No quota configured for this rep"
              description="Attainment history needs a quota to measure against. Set a quota for this rep on the Quota Management tab in Settings."
              actionLabel="Set up quotas"
              actionHref="/settings#quotas"
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border">
                    {repAttainment.quarters.map((q) => (
                      <th key={q.period} className="pb-3 px-3 text-left font-medium text-foreground-secondary">
                        {q.period}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    {repAttainment.quarters.map((q) => (
                      <td key={q.period} className="py-3 px-3">
                        {q.effectiveQuota === 0 ? (
                          <span className="text-xs text-foreground-muted">No quota</span>
                        ) : (
                          <div className="flex flex-col gap-0.5">
                            <span className={`text-sm font-semibold tabular-nums ${
                              q.attainment >= 1.0 ? "text-success" : q.attainment >= 0.8 ? "text-warning" : "text-destructive"
                            }`}>
                              {formatPct(q.attainment)}
                            </span>
                            <span className="text-xs text-foreground-muted tabular-nums">
                              {formatCurrency(q.actual)} / {formatCurrency(q.effectiveQuota)}
                            </span>
                            {q.isRamp && <Badge variant="default" className="w-fit">Ramp</Badge>}
                          </div>
                        )}
                      </td>
                    ))}
                  </tr>
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Open deals */}
      <Card>
        <CardHeader>
          <CardTitle>Open Deals</CardTitle>
        </CardHeader>
        <CardContent>
          {dealsLoading ? (
            <div className="py-8 text-center text-sm text-foreground-muted">Loading deals...</div>
          ) : openDeals.length === 0 ? (
            <EmptyState compact title="No open deals" description="This rep has no open deals right now." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border">
                    <th className="pb-3 pr-4 text-left font-medium text-foreground-secondary">Deal</th>
                    <th className="pb-3 px-3 text-left font-medium text-foreground-secondary">Stage</th>
                    <th className="pb-3 px-3 text-right font-medium text-foreground-secondary">Amount</th>
                    <th className="pb-3 pl-3 text-right font-medium text-foreground-secondary">Close Date</th>
                  </tr>
                </thead>
                <tbody>
                  {openDeals.map((d) => (
                    <tr key={d.id} className="border-b border-border/50">
                      <td className="py-3 pr-4">
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium text-foreground truncate max-w-[280px]">{d.dealname || "Untitled deal"}</span>
                          {hubId && (
                            <a
                              href={hubspotDealUrl(hubId, d.hubspot_id)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-foreground-muted hover:text-primary shrink-0"
                              title="Open in HubSpot"
                            >
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-3 text-foreground-secondary">{resolveStage(d.dealstage || "")}</td>
                      <td className="py-3 px-3 text-right tabular-nums text-foreground">{formatCurrency(Number(d.amount || 0))}</td>
                      <td className="py-3 pl-3 text-right text-foreground-secondary">{d.closedate ? new Date(d.closedate).toLocaleDateString() : "--"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Activity breakdown */}
      <Card>
        <CardHeader>
          <CardTitle>Activity Breakdown</CardTitle>
        </CardHeader>
        <CardContent>
          {activityError ? (
            <div className="flex flex-col items-center justify-center gap-3 py-6 text-center">
              <p className="text-sm text-danger max-w-md">We couldn&apos;t load this rep&apos;s activity counts. Retry, and if this keeps happening confirm HubSpot is connected and a sync has completed.</p>
              <Button variant="outline" size="sm" onClick={loadActivity}>Retry</Button>
            </div>
          ) : (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <div className="flex items-center gap-2">
              <Phone className="h-4 w-4 text-foreground-muted" />
              <div>
                <div className="text-lg font-semibold text-foreground">{counts.calls}</div>
                <div className="text-xs text-foreground-muted">Calls</div>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Users className="h-4 w-4 text-foreground-muted" />
              <div>
                <div className="text-lg font-semibold text-foreground">{counts.meetings}</div>
                <div className="text-xs text-foreground-muted">Meetings</div>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <FileText className="h-4 w-4 text-foreground-muted" />
              <div>
                <div className="text-lg font-semibold text-foreground">{counts.notes}</div>
                <div className="text-xs text-foreground-muted">Notes</div>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <CheckSquare className="h-4 w-4 text-foreground-muted" />
              <div>
                <div className="text-lg font-semibold text-foreground">{counts.tasks}</div>
                <div className="text-xs text-foreground-muted">Tasks</div>
              </div>
            </div>
          </div>
          )}
          {topEngaged?.topDeals && topEngaged.topDeals.length > 0 && (
            <div className="mt-6">
              <div className="mb-2 text-xs font-medium text-foreground-secondary">Most engaged deals</div>
              <ul className="space-y-1.5">
                {topEngaged.topDeals.slice(0, 5).map((d) => (
                  <li key={d.hubspotId} className="flex items-center justify-between text-sm">
                    <span className="truncate text-foreground">{d.dealname}</span>
                    <span className="text-foreground-muted tabular-nums">{d.total} activities</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="mt-6 border-t border-border pt-4">
            <Link href="/activity" className="text-xs font-medium text-accent hover:underline">
              View full activity history in Activity &amp; Engagement →
            </Link>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
