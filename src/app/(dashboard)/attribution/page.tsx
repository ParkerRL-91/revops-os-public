"use client";

import { useState, useEffect, useCallback } from "react";
import { toast } from "sonner";
import { BarChart } from "@/components/charts/bar-chart";
import { EChartsWrapper } from "@/components/charts/echarts-wrapper";
import { useOwnerMap } from "@/hooks/use-owner-map";
import {
  Megaphone,
  DollarSign,
  RefreshCw,
  Info,
} from "lucide-react";

// ─── Types ────────────────────────────────────────────────────────

interface ChannelRow {
  source: string;
  label: string;
  dealCount: number;
  totalAcv: number;
  wonCount: number;
  wonAcv: number;
  lostCount: number;
  openCount: number;
  winRate: number | null;
  // Merged from velocity API
  avgDealSize?: number | null;
  avgDaysToClose?: number | null;
}

interface VelocityRow {
  source: string;
  dealCount: number;
  wonCount: number;
  avgDealSize: number | null;
  avgDaysToClose: number | null;
}

interface TrendSeries {
  source: string;
  label: string;
  data: number[];
  dealCounts: number[];
}

interface TrendData {
  months: string[];
  series: TrendSeries[];
}

interface CampaignRow {
  campaign: string;
  dealCount: number;
  totalAcv: number;
  wonCount: number;
  wonAcv: number;
  openCount: number;
  winRate: number | null;
}

interface RepSourceRow {
  ownerId: string;
  ownerName: string;
  source: string;
  dealCount: number;
  wonCount: number;
  wonAcv: number;
}

interface AttributionRow {
  source: string;
  dealCount: number;
  acvCredit: number;
  wonAcvCredit: number;
}

interface CampaignApiRow {
  id: string;
  name: string;
  status: string;
  startDate: string | null;
  endDate: string | null;
  spend: number | null;
  roi: number | null;
  sessions: number | null;
  influencedContacts: number | null;
  newContactsFirstTouch: number | null;
  dealCount: number;
  totalAcv: number;
  wonAcv: number;
}

interface Pipeline {
  id: string;
  label: string;
}

type AttributionTab = "channels" | "campaigns" | "model";
type AttributionModel = "first_touch" | "last_touch" | "linear" | "w_shaped";

/** Multi-touch models — used in the new multi-touch sub-tab */
type MultiTouchModel = "first-touch" | "last-touch" | "linear" | "time-decay";

const MODEL_LABELS: Record<AttributionModel, string> = {
  first_touch: "First Touch",
  last_touch: "Last Touch",
  linear: "Linear",
  w_shaped: "W-Shaped",
};

const MODEL_DESCRIPTIONS: Record<AttributionModel, string> = {
  first_touch: "100% credit to the first marketing interaction that created the contact.",
  last_touch: "100% credit to the last interaction before conversion.",
  linear: "Equal credit distributed across all unique source channels per deal.",
  w_shaped: "30% first touch / 30% MQL / 30% deal create / 10% middle touches. Mid-market B2B standard.",
};

const MT_MODEL_LABELS: Record<MultiTouchModel, string> = {
  "first-touch": "First Touch",
  "last-touch": "Last Touch",
  linear: "Linear",
  "time-decay": "Time Decay",
};

const MT_MODEL_DESCRIPTIONS: Record<MultiTouchModel, string> = {
  "first-touch": "100% credit to the first known marketing source (hs_analytics_source).",
  "last-touch": "100% credit to the last known source before close.",
  linear: "Equal credit distributed across all known touch sources per deal.",
  "time-decay": "Exponential weighting toward close date. Touches closer to close get more credit (14-day half-life).",
};

interface MultiTouchChannelRow {
  channel: string;
  pipeline: number;
  revenue: number;
  dealCount: number;
  avgDealSize: number;
}

const CHART_COLORS = [
  "#6366f1", "#8b5cf6", "#ec4899", "#f59e0b",
  "#10b981", "#3b82f6", "#ef4444", "#14b8a6",
];

function fmt(n: number) {
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(0)}K`;
  return `$${n.toFixed(0)}`;
}

function fmtDays(days: number | null | undefined): string {
  if (days == null) return "—";
  return `${Math.round(days)}d`;
}

// ─── Main Page ────────────────────────────────────────────────────

export default function AttributionPage() {
  const [activeTab, setActiveTab] = useState<AttributionTab>("channels");
  const [model, setModel] = useState<AttributionModel>("w_shaped");
  const [closeDateFrom, setCloseDateFrom] = useState("");
  const [closeDateTo, setCloseDateTo] = useState("");
  const [pipelineFilter, setPipelineFilter] = useState("");
  const [pipelines, setPipelines] = useState<Pipeline[]>([]);

  // Channel data
  const [channels, setChannels] = useState<ChannelRow[]>([]);
  const [campaigns, setCampaigns] = useState<CampaignRow[]>([]);
  const [matrix, setMatrix] = useState<RepSourceRow[]>([]);
  const [channelsLoading, setChannelsLoading] = useState(false);

  // Velocity + trend data
  const [trendData, setTrendData] = useState<TrendData | null>(null);
  const [trendMode, setTrendMode] = useState<"acv" | "deals">("acv");

  // Campaign API data
  const [apiCampaigns, setApiCampaigns] = useState<CampaignApiRow[]>([]);
  const [hasCampaignSync, setHasCampaignSync] = useState(false);
  const [campaignsLoading, setCampaignsLoading] = useState(false);

  // Attribution model data
  const [attribution, setAttribution] = useState<AttributionRow[]>([]);
  const [modelDealCount, setModelDealCount] = useState(0);
  const [hasContactData, setHasContactData] = useState(false);
  const [modelLoading, setModelLoading] = useState(false);

  // Multi-touch attribution
  const [mtModel, setMtModel] = useState<MultiTouchModel>("linear");
  const [mtChannels, setMtChannels] = useState<MultiTouchChannelRow[]>([]);
  const [mtTotalDeals, setMtTotalDeals] = useState(0);
  const [mtTotalRevenue, setMtTotalRevenue] = useState(0);
  const [mtLoading, setMtLoading] = useState(false);

  // Load pipelines once on mount for the pipeline selector
  useEffect(() => {
    fetch("/api/pipelines")
      .then((r) => r.ok ? r.json() : null)
      .then((d: { pipelines?: Pipeline[] } | null) => {
        if (d?.pipelines) setPipelines(d.pipelines);
      })
      .catch(() => {/* non-fatal */});
  }, []);

  const buildQueryString = useCallback(() => {
    const p = new URLSearchParams();
    if (closeDateFrom) p.set("closeDateFrom", closeDateFrom);
    if (closeDateTo) p.set("closeDateTo", closeDateTo);
    if (pipelineFilter) p.set("pipeline", pipelineFilter);
    return p.toString() ? `?${p}` : "";
  }, [closeDateFrom, closeDateTo, pipelineFilter]);

  const loadChannelData = useCallback(async () => {
    setChannelsLoading(true);
    const qs = buildQueryString();
    try {
      const [sourceRes, campaignRes, repRes, velocityRes, trendRes] = await Promise.all([
        fetch(`/api/attribution/source${qs}`),
        fetch(`/api/attribution/campaign${qs}`),
        fetch(`/api/attribution/rep-source${qs}`),
        fetch(`/api/attribution/velocity${qs}`),
        fetch(`/api/attribution/trend${qs}`),
      ]);

      if (sourceRes.ok) {
        const sourceData = await sourceRes.json() as { channels: ChannelRow[] };
        let rawChannels: ChannelRow[] = sourceData.channels ?? [];

        // Merge velocity data into channels
        if (velocityRes.ok) {
          const velocityData = await velocityRes.json() as { velocity: VelocityRow[] };
          const velocityMap: Record<string, VelocityRow> = {};
          for (const v of velocityData.velocity ?? []) {
            velocityMap[v.source] = v;
          }
          rawChannels = rawChannels.map((ch) => ({
            ...ch,
            avgDealSize: velocityMap[ch.source]?.avgDealSize ?? null,
            avgDaysToClose: velocityMap[ch.source]?.avgDaysToClose ?? null,
          }));
        }

        setChannels(rawChannels);
      }

      if (campaignRes.ok) {
        const d = await campaignRes.json() as { byCampaign: CampaignRow[] };
        setCampaigns(d.byCampaign ?? []);
      }
      if (repRes.ok) {
        const d = await repRes.json() as { matrix: RepSourceRow[] };
        setMatrix(d.matrix ?? []);
      }
      if (trendRes.ok) {
        const d = await trendRes.json() as TrendData;
        setTrendData(d.months?.length > 0 ? d : null);
      }
    } catch {
      toast.error("Failed to load channel attribution data");
    } finally {
      setChannelsLoading(false);
    }
  }, [buildQueryString]);

  const loadCampaigns = useCallback(async () => {
    setCampaignsLoading(true);
    const qs = buildQueryString();
    try {
      const res = await fetch(`/api/attribution/campaigns${qs}`);
      if (res.ok) {
        const d = await res.json() as { campaigns: CampaignApiRow[]; hasCampaignSync: boolean };
        setApiCampaigns(d.campaigns ?? []);
        setHasCampaignSync(d.hasCampaignSync ?? false);
      } else {
        toast.error("Failed to load campaign data");
      }
    } catch {
      toast.error("Failed to load campaign data");
    } finally {
      setCampaignsLoading(false);
    }
  }, [buildQueryString]);

  const loadModel = useCallback(async () => {
    setModelLoading(true);
    const p = new URLSearchParams({ model });
    if (closeDateFrom) p.set("closeDateFrom", closeDateFrom);
    if (closeDateTo) p.set("closeDateTo", closeDateTo);
    if (pipelineFilter) p.set("pipeline", pipelineFilter);
    try {
      const res = await fetch(`/api/attribution/model?${p}`);
      if (res.ok) {
        const d = await res.json() as {
          attribution: AttributionRow[];
          dealCount: number;
          hasContactData: boolean;
        };
        setAttribution(d.attribution ?? []);
        setModelDealCount(d.dealCount ?? 0);
        setHasContactData(d.hasContactData ?? false);
      } else {
        toast.error("Failed to load attribution model data");
      }
    } catch {
      toast.error("Failed to load attribution model data");
    } finally {
      setModelLoading(false);
    }
  }, [model, closeDateFrom, closeDateTo, pipelineFilter]);

  const loadMultiTouch = useCallback(async () => {
    setMtLoading(true);
    const p = new URLSearchParams({ model: mtModel });
    if (closeDateFrom) p.set("startDate", closeDateFrom);
    if (closeDateTo) p.set("endDate", closeDateTo);
    if (pipelineFilter) p.set("pipeline", pipelineFilter);
    try {
      const res = await fetch(`/api/attribution/multi-touch?${p}`);
      if (res.ok) {
        const d = await res.json() as {
          channels: MultiTouchChannelRow[];
          totalDeals: number;
          totalRevenue: number;
        };
        setMtChannels(d.channels ?? []);
        setMtTotalDeals(d.totalDeals ?? 0);
        setMtTotalRevenue(d.totalRevenue ?? 0);
      } else {
        toast.error("Failed to load multi-touch attribution data");
      }
    } catch {
      toast.error("Failed to load multi-touch attribution data");
    } finally {
      setMtLoading(false);
    }
  }, [mtModel, closeDateFrom, closeDateTo, pipelineFilter]);

  useEffect(() => {
    if (activeTab === "channels") loadChannelData();
    else if (activeTab === "campaigns") loadCampaigns();
    else if (activeTab === "model") loadModel();
  }, [activeTab, loadChannelData, loadCampaigns, loadModel]);

  // Multi-touch re-fetches when model changes (always loaded on model tab)
  useEffect(() => {
    if (activeTab === "model") loadMultiTouch();
  }, [activeTab, mtModel, loadMultiTouch]);

  // Resolve owner IDs to display names via the shared owner map hook
  const { resolveOwner } = useOwnerMap();

  // Derive unique owners and sources for rep×source matrix
  // The API may return raw owner IDs as ownerName when server-side resolution fails,
  // so we apply the client-side resolveOwner as a fallback.
  const resolvedMatrix = matrix.map((r) => ({
    ...r,
    ownerName: resolveOwner(r.ownerId) !== r.ownerId
      ? resolveOwner(r.ownerId)
      : r.ownerName,
  }));
  const matrixOwners = [...new Set(resolvedMatrix.map((r) => r.ownerName))].sort();
  const matrixSources = [...new Set(resolvedMatrix.map((r) => r.source))];
  const matrixLookup: Record<string, number> = {};
  for (const row of resolvedMatrix) {
    matrixLookup[`${row.ownerName}::${row.source}`] = row.wonAcv;
  }
  const matrixMax = Math.max(...Object.values(matrixLookup), 1);

  // Build trend chart option (ECharts stacked bar)
  const trendChartOption = trendData && trendData.series.length > 0 ? {
    tooltip: {
      trigger: "axis" as const,
      axisPointer: { type: "shadow" as const },
    },
    legend: {
      data: trendData.series.map((s) => s.label),
      bottom: 0,
      textStyle: { fontSize: 11 },
    },
    grid: { left: 60, right: 20, top: 20, bottom: 60 },
    xAxis: {
      type: "category" as const,
      data: trendData.months,
      axisLabel: { fontSize: 11, rotate: 30 },
    },
    yAxis: {
      type: "value" as const,
      axisLabel: {
        fontSize: 11,
        formatter: (v: number) =>
          trendMode === "acv" ? fmt(v) : String(v),
      },
    },
    series: trendData.series.map((s, i) => ({
      name: s.label,
      type: "bar" as const,
      stack: "total",
      data: trendMode === "acv" ? s.data : s.dealCounts,
      itemStyle: { color: CHART_COLORS[i % CHART_COLORS.length] },
    })),
  } : null;

  return (
    <div className="flex flex-col h-full bg-background">
      {/* Header */}
      <div className="flex items-center justify-between px-6 py-4 border-b border-border flex-wrap gap-3">
        <div className="flex items-center gap-3">
          <Megaphone className="h-5 w-5 text-accent" />
          <h1 className="text-lg font-semibold text-foreground">Attribution</h1>
        </div>

        {/* Filters */}
        <div className="flex items-center gap-3 flex-wrap">
          {/* Pipeline selector */}
          {pipelines.length > 0 && (
            <select
              value={pipelineFilter}
              onChange={(e) => setPipelineFilter(e.target.value)}
              className="text-xs border border-border rounded-md px-2 py-1.5 bg-surface text-foreground"
            >
              <option value="">All Pipelines</option>
              {pipelines.map((p) => (
                <option key={p.id} value={p.id}>{p.label}</option>
              ))}
            </select>
          )}

          {/* Date range */}
          <div className="flex items-center gap-2">
            <label className="text-xs text-foreground-muted">From</label>
            <input
              type="date"
              value={closeDateFrom}
              onChange={(e) => setCloseDateFrom(e.target.value)}
              className="text-xs border border-border rounded-md px-2 py-1.5 bg-surface text-foreground"
            />
          </div>
          <div className="flex items-center gap-2">
            <label className="text-xs text-foreground-muted">To</label>
            <input
              type="date"
              value={closeDateTo}
              onChange={(e) => setCloseDateTo(e.target.value)}
              className="text-xs border border-border rounded-md px-2 py-1.5 bg-surface text-foreground"
            />
          </div>
          <button
            onClick={() => {
              if (activeTab === "channels") void loadChannelData();
              else if (activeTab === "campaigns") void loadCampaigns();
              else {
                void loadModel();
                void loadMultiTouch();
              }
            }}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-accent text-white rounded-lg hover:bg-accent/90 transition-colors"
          >
            <RefreshCw className="h-3 w-3" />
            Apply
          </button>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-1 px-6 pt-4 border-b border-border">
        {(["channels", "campaigns", "model"] as AttributionTab[]).map((tab) => (
          <button
            key={tab}
            onClick={() => setActiveTab(tab)}
            className={`px-4 py-2 text-sm font-medium rounded-t-lg transition-colors ${
              activeTab === tab
                ? "bg-accent-light text-accent border-b-2 border-accent"
                : "text-foreground-muted hover:text-foreground"
            }`}
          >
            {tab === "model"
              ? "Attribution Model"
              : tab.charAt(0).toUpperCase() + tab.slice(1)}
          </button>
        ))}
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-6">

        {/* ── Channels Tab ── */}
        {activeTab === "channels" && (
          <div className="space-y-6">
            {channelsLoading ? (
              <LoadingState />
            ) : channels.length === 0 ? (
              <EmptyState
                message="Channel attribution needs deals that carry a source property, populated during a HubSpot sync. Connect HubSpot and run a sync so deals and their source data are available."
                actionLabel="Go to integrations"
                actionHref="/settings#integrations"
              />
            ) : (
              <>
                {/* Pipeline by Source chart */}
                <div className="bg-surface border border-border rounded-xl p-5">
                  <h2 className="text-sm font-semibold text-foreground mb-4">Pipeline by Source Channel</h2>
                  <BarChart
                    data={channels.map((c, i) => ({
                      name: c.label,
                      value: c.totalAcv,
                      itemStyle: { color: CHART_COLORS[i % CHART_COLORS.length] },
                    }))}
                    height={260}
                    valueFormatter={fmt}
                  />
                </div>

                {/* Win Rate + Velocity table */}
                <div className="bg-surface border border-border rounded-xl overflow-hidden">
                  <div className="px-5 py-3 border-b border-border">
                    <h2 className="text-sm font-semibold text-foreground">Source Channel Performance</h2>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-border bg-surface-hover">
                          <th className="text-left px-5 py-2.5 text-xs font-medium text-foreground-muted">Source</th>
                          <th className="text-right px-4 py-2.5 text-xs font-medium text-foreground-muted">Deals</th>
                          <th className="text-right px-4 py-2.5 text-xs font-medium text-foreground-muted">Pipeline ACV</th>
                          <th className="text-right px-4 py-2.5 text-xs font-medium text-foreground-muted">Won ACV</th>
                          <th className="text-right px-4 py-2.5 text-xs font-medium text-foreground-muted">Win Rate</th>
                          <th className="text-right px-4 py-2.5 text-xs font-medium text-foreground-muted">Avg Deal</th>
                          <th className="text-right px-4 py-2.5 text-xs font-medium text-foreground-muted">Avg Days</th>
                        </tr>
                      </thead>
                      <tbody>
                        {channels.map((row, i) => (
                          <tr key={row.source} className="border-b border-border hover:bg-surface-hover transition-colors">
                            <td className="px-5 py-2.5 font-medium text-foreground">
                              <span className="flex items-center gap-2">
                                <span
                                  className="inline-block w-2 h-2 rounded-full flex-shrink-0"
                                  style={{ background: CHART_COLORS[i % CHART_COLORS.length] }}
                                />
                                {row.label}
                              </span>
                            </td>
                            <td className="text-right px-4 py-2.5 text-foreground-secondary">{row.dealCount}</td>
                            <td className="text-right px-4 py-2.5 text-foreground-secondary">{fmt(row.totalAcv)}</td>
                            <td className="text-right px-4 py-2.5 text-foreground-secondary">{fmt(row.wonAcv)}</td>
                            <td className="text-right px-4 py-2.5">
                              {row.winRate !== null ? (
                                <span
                                  className={`font-medium ${
                                    row.winRate >= 50
                                      ? "text-green-600 dark:text-green-400"
                                      : row.winRate >= 25
                                      ? "text-yellow-600 dark:text-yellow-400"
                                      : "text-red-600 dark:text-red-400"
                                  }`}
                                >
                                  {row.winRate}%
                                </span>
                              ) : (
                                <span className="text-foreground-muted">—</span>
                              )}
                            </td>
                            <td className="text-right px-4 py-2.5 text-foreground-secondary">
                              {row.avgDealSize != null ? fmt(row.avgDealSize) : "—"}
                            </td>
                            <td className="text-right px-4 py-2.5 text-foreground-secondary">
                              {fmtDays(row.avgDaysToClose)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Month-over-Month Trend Chart */}
                {trendData && trendData.series.length > 0 && trendChartOption && (
                  <div className="bg-surface border border-border rounded-xl p-5">
                    <div className="flex items-center justify-between mb-4">
                      <h2 className="text-sm font-semibold text-foreground">
                        Source Trend — Last 12 Months
                      </h2>
                      <div className="flex gap-1">
                        <button
                          onClick={() => setTrendMode("acv")}
                          className={`px-2.5 py-1 text-xs font-medium rounded transition-colors ${
                            trendMode === "acv"
                              ? "bg-accent text-white"
                              : "bg-surface-hover text-foreground-secondary border border-border"
                          }`}
                        >
                          $ ACV
                        </button>
                        <button
                          onClick={() => setTrendMode("deals")}
                          className={`px-2.5 py-1 text-xs font-medium rounded transition-colors ${
                            trendMode === "deals"
                              ? "bg-accent text-white"
                              : "bg-surface-hover text-foreground-secondary border border-border"
                          }`}
                        >
                          # Deals
                        </button>
                      </div>
                    </div>
                    <EChartsWrapper
                      option={trendChartOption}
                      height={300}
                    />
                  </div>
                )}

                {/* ACV by Campaign Name */}
                {campaigns.filter((c) => c.campaign !== "(no campaign)").length > 0 && (
                  <div className="bg-surface border border-border rounded-xl overflow-hidden">
                    <div className="px-5 py-3 border-b border-border">
                      <h2 className="text-sm font-semibold text-foreground">ACV by Campaign</h2>
                      <p className="text-xs text-foreground-muted mt-0.5">Based on hs_campaign field on deals</p>
                    </div>
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-border bg-surface-hover">
                          <th className="text-left px-5 py-2.5 text-xs font-medium text-foreground-muted">Campaign</th>
                          <th className="text-right px-5 py-2.5 text-xs font-medium text-foreground-muted">Deals</th>
                          <th className="text-right px-5 py-2.5 text-xs font-medium text-foreground-muted">Total ACV</th>
                          <th className="text-right px-5 py-2.5 text-xs font-medium text-foreground-muted">Won ACV</th>
                          <th className="text-right px-5 py-2.5 text-xs font-medium text-foreground-muted">Win Rate</th>
                        </tr>
                      </thead>
                      <tbody>
                        {campaigns
                          .filter((c) => c.campaign !== "(no campaign)")
                          .slice(0, 25)
                          .map((row) => (
                            <tr key={row.campaign} className="border-b border-border hover:bg-surface-hover transition-colors">
                              <td className="px-5 py-2.5 font-medium text-foreground max-w-xs truncate">{row.campaign}</td>
                              <td className="text-right px-5 py-2.5 text-foreground-secondary">{row.dealCount}</td>
                              <td className="text-right px-5 py-2.5 text-foreground-secondary">{fmt(row.totalAcv)}</td>
                              <td className="text-right px-5 py-2.5 text-foreground-secondary">{fmt(row.wonAcv)}</td>
                              <td className="text-right px-5 py-2.5">
                                {row.winRate !== null ? (
                                  <span
                                    className={`font-medium ${
                                      row.winRate >= 50
                                        ? "text-green-600 dark:text-green-400"
                                        : "text-foreground-secondary"
                                    }`}
                                  >
                                    {row.winRate}%
                                  </span>
                                ) : (
                                  <span className="text-foreground-muted">—</span>
                                )}
                              </td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {/* Rep × Source Matrix */}
                {matrixOwners.length > 0 && matrixSources.length > 0 && (
                  <div className="bg-surface border border-border rounded-xl overflow-hidden">
                    <div className="px-5 py-3 border-b border-border">
                      <h2 className="text-sm font-semibold text-foreground">Rep × Source — Won ACV</h2>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="border-b border-border bg-surface-hover">
                            <th className="text-left px-5 py-2.5 text-xs font-medium text-foreground-muted sticky left-0 bg-surface-hover">
                              Rep
                            </th>
                            {matrixSources.map((s) => (
                              <th
                                key={s}
                                className="text-right px-4 py-2.5 text-xs font-medium text-foreground-muted whitespace-nowrap"
                              >
                                {s.replace(/_/g, " ")}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {matrixOwners.map((owner) => (
                            <tr key={owner} className="border-b border-border hover:bg-surface-hover">
                              <td className="px-5 py-2.5 font-medium text-foreground sticky left-0 bg-surface">
                                {owner}
                              </td>
                              {matrixSources.map((source) => {
                                const v = matrixLookup[`${owner}::${source}`] ?? 0;
                                const intensity = v > 0 ? Math.max(0.08, v / matrixMax) : 0;
                                return (
                                  <td key={source} className="text-right px-4 py-2.5">
                                    {v > 0 ? (
                                      <span
                                        className="inline-block px-2 py-0.5 rounded text-xs font-medium"
                                        style={{
                                          backgroundColor: `rgba(99, 102, 241, ${intensity})`,
                                          color:
                                            intensity > 0.5
                                              ? "white"
                                              : "var(--color-foreground)",
                                        }}
                                      >
                                        {fmt(v)}
                                      </span>
                                    ) : (
                                      <span className="text-foreground-muted">—</span>
                                    )}
                                  </td>
                                );
                              })}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* ── Campaigns Tab ── */}
        {activeTab === "campaigns" && (
          <div className="space-y-6">
            {campaignsLoading ? (
              <LoadingState />
            ) : !hasCampaignSync ? (
              <div className="bg-surface border border-border rounded-xl p-8 text-center">
                <Megaphone className="h-10 w-10 text-foreground-muted mx-auto mb-3" />
                <p className="text-sm font-medium text-foreground mb-1">
                  Campaign data not synced yet
                </p>
                <p className="text-xs text-foreground-muted max-w-sm mx-auto">
                  Campaign metadata requires HubSpot Marketing Hub Professional or higher. Trigger a sync from{" "}
                  <a href="/settings" className="text-accent hover:underline">
                    Settings
                  </a>{" "}
                  to fetch campaign data.
                </p>
              </div>
            ) : apiCampaigns.length === 0 ? (
              <EmptyState message="No campaigns found. Make sure campaigns are active in HubSpot." />
            ) : (
              <div className="bg-surface border border-border rounded-xl overflow-hidden">
                <div className="px-5 py-3 border-b border-border flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-foreground">Campaign Performance</h2>
                  <span className="text-xs text-foreground-muted">{apiCampaigns.length} campaigns</span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-border bg-surface-hover">
                        <th className="text-left px-5 py-2.5 text-xs font-medium text-foreground-muted">Campaign</th>
                        <th className="text-left px-4 py-2.5 text-xs font-medium text-foreground-muted">Status</th>
                        <th className="text-right px-4 py-2.5 text-xs font-medium text-foreground-muted">Sessions</th>
                        <th className="text-right px-4 py-2.5 text-xs font-medium text-foreground-muted">Contacts</th>
                        <th className="text-right px-4 py-2.5 text-xs font-medium text-foreground-muted">Deals</th>
                        <th className="text-right px-4 py-2.5 text-xs font-medium text-foreground-muted">Won ACV</th>
                        <th className="text-right px-4 py-2.5 text-xs font-medium text-foreground-muted">Spend</th>
                        <th className="text-right px-4 py-2.5 text-xs font-medium text-foreground-muted">ROI</th>
                      </tr>
                    </thead>
                    <tbody>
                      {apiCampaigns.map((c) => (
                        <tr
                          key={c.id}
                          className="border-b border-border hover:bg-surface-hover transition-colors"
                        >
                          <td className="px-5 py-2.5 font-medium text-foreground max-w-xs truncate">
                            {c.name}
                          </td>
                          <td className="px-4 py-2.5">
                            <StatusBadge status={c.status} />
                          </td>
                          <td className="text-right px-4 py-2.5 text-foreground-secondary">
                            {c.sessions != null ? c.sessions.toLocaleString() : "—"}
                          </td>
                          <td className="text-right px-4 py-2.5 text-foreground-secondary">
                            {c.influencedContacts != null
                              ? c.influencedContacts.toLocaleString()
                              : "—"}
                          </td>
                          <td className="text-right px-4 py-2.5 text-foreground-secondary">
                            {c.dealCount}
                          </td>
                          <td className="text-right px-4 py-2.5 text-foreground-secondary">
                            {fmt(c.wonAcv)}
                          </td>
                          <td className="text-right px-4 py-2.5 text-foreground-secondary">
                            {c.spend != null ? fmt(c.spend) : "—"}
                          </td>
                          <td className="text-right px-4 py-2.5">
                            {c.roi != null ? (
                              <span
                                className={`font-medium ${
                                  c.roi > 0
                                    ? "text-green-600 dark:text-green-400"
                                    : "text-red-600 dark:text-red-400"
                                }`}
                              >
                                {c.roi > 0 ? "+" : ""}
                                {c.roi}%
                              </span>
                            ) : (
                              "—"
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ── Attribution Model Tab ── */}
        {activeTab === "model" && (
          <div className="space-y-6">
            {/* Model selector */}
            <div className="flex items-start gap-4 flex-wrap">
              <span className="text-sm font-medium text-foreground pt-1">Model:</span>
              <div className="flex gap-2 flex-wrap">
                {(Object.keys(MODEL_LABELS) as AttributionModel[]).map((m) => (
                  <button
                    key={m}
                    onClick={() => setModel(m)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors ${
                      model === m
                        ? "bg-accent text-white"
                        : "bg-surface-hover text-foreground-secondary hover:text-foreground border border-border"
                    }`}
                  >
                    {MODEL_LABELS[m]}
                  </button>
                ))}
              </div>
              <span className="text-xs text-foreground-muted italic pt-1">
                {MODEL_DESCRIPTIONS[model]}
              </span>
            </div>

            {modelLoading ? (
              <LoadingState />
            ) : attribution.length === 0 ? (
              <EmptyState
                message="Attribution models compare how each channel is credited, which requires deals with source properties set. Connect HubSpot and run a sync so those deals are available."
                actionLabel="Go to integrations"
                actionHref="/settings#integrations"
              />
            ) : (
              <>
                {!hasContactData && (
                  <div className="flex items-start gap-2 text-xs text-yellow-700 dark:text-yellow-400 bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-lg p-3">
                    <Info className="h-4 w-4 mt-0.5 flex-shrink-0" />
                    <span>
                      Contact-deal associations not found. Attribution is using deal-level source
                      data only. Sync contact associations for richer multi-touch analysis.
                    </span>
                  </div>
                )}

                <div className="text-xs text-foreground-muted">
                  {modelDealCount} deals · {MODEL_LABELS[model]} model
                </div>

                {/* Attribution bar chart */}
                <div className="bg-surface border border-border rounded-xl p-5">
                  <h2 className="text-sm font-semibold text-foreground mb-4">
                    ACV Credit by Source Channel
                  </h2>
                  <BarChart
                    data={attribution.map((r, i) => ({
                      name: r.source.replace(/_/g, " "),
                      value: r.acvCredit,
                      itemStyle: { color: CHART_COLORS[i % CHART_COLORS.length] },
                    }))}
                    height={260}
                    valueFormatter={fmt}
                  />
                </div>

                {/* Attribution table */}
                <div className="bg-surface border border-border rounded-xl overflow-hidden">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-border bg-surface-hover">
                        <th className="text-left px-5 py-2.5 text-xs font-medium text-foreground-muted">
                          Source
                        </th>
                        <th className="text-right px-5 py-2.5 text-xs font-medium text-foreground-muted">
                          Deal Credit
                        </th>
                        <th className="text-right px-5 py-2.5 text-xs font-medium text-foreground-muted">
                          ACV Credit
                        </th>
                        <th className="text-right px-5 py-2.5 text-xs font-medium text-foreground-muted">
                          Won ACV Credit
                        </th>
                        <th className="text-right px-5 py-2.5 text-xs font-medium text-foreground-muted">
                          % of Total
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {(() => {
                        const totalCredit = attribution.reduce(
                          (s, r) => s + r.acvCredit,
                          0
                        );
                        return attribution.map((row, i) => {
                          const pct =
                            totalCredit > 0
                              ? Math.round((row.acvCredit / totalCredit) * 1000) / 10
                              : 0;
                          return (
                            <tr
                              key={row.source}
                              className="border-b border-border hover:bg-surface-hover"
                            >
                              <td className="px-5 py-2.5 font-medium text-foreground">
                                <span className="flex items-center gap-2">
                                  <span
                                    className="inline-block w-2 h-2 rounded-full flex-shrink-0"
                                    style={{
                                      background: CHART_COLORS[i % CHART_COLORS.length],
                                    }}
                                  />
                                  {row.source.replace(/_/g, " ")}
                                </span>
                              </td>
                              <td className="text-right px-5 py-2.5 text-foreground-secondary">
                                {row.dealCount.toFixed(1)}
                              </td>
                              <td className="text-right px-5 py-2.5 text-foreground-secondary">
                                {fmt(row.acvCredit)}
                              </td>
                              <td className="text-right px-5 py-2.5 text-foreground-secondary">
                                {fmt(row.wonAcvCredit)}
                              </td>
                              <td className="text-right px-5 py-2.5">
                                <div className="flex items-center justify-end gap-2">
                                  <div className="w-16 bg-surface-hover rounded-full h-1.5">
                                    <div
                                      className="h-1.5 rounded-full bg-accent"
                                      style={{ width: `${Math.min(100, pct)}%` }}
                                    />
                                  </div>
                                  <span className="text-xs text-foreground-secondary w-10 text-right">
                                    {pct}%
                                  </span>
                                </div>
                              </td>
                            </tr>
                          );
                        });
                      })()}
                    </tbody>
                  </table>
                </div>
              </>
            )}

            {/* ── Multi-Touch Attribution ── */}
            <div className="border-t border-border pt-6 mt-6">
              <div className="flex items-center gap-3 mb-4">
                <h2 className="text-sm font-semibold text-foreground">Multi-Touch Attribution (Closed-Won)</h2>
              </div>

              {/* Model toggle buttons */}
              <div className="flex items-start gap-4 flex-wrap mb-4">
                <span className="text-sm font-medium text-foreground pt-1">Model:</span>
                <div className="flex gap-2 flex-wrap">
                  {(Object.keys(MT_MODEL_LABELS) as MultiTouchModel[]).map((m) => (
                    <button
                      key={m}
                      onClick={() => setMtModel(m)}
                      className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors ${
                        mtModel === m
                          ? "bg-accent text-white"
                          : "bg-surface-hover text-foreground-secondary hover:text-foreground border border-border"
                      }`}
                    >
                      {MT_MODEL_LABELS[m]}
                    </button>
                  ))}
                </div>
                <span className="text-xs text-foreground-muted italic pt-1">
                  {MT_MODEL_DESCRIPTIONS[mtModel]}
                </span>
              </div>

              {/* Disclaimer */}
              <div className="flex items-start gap-2 text-xs text-foreground-muted bg-surface-hover border border-border rounded-lg p-3 mb-4">
                <Info className="h-4 w-4 mt-0.5 flex-shrink-0" />
                <span>
                  Touch data sourced from HubSpot&apos;s <code className="bg-background px-1 rounded text-xs">hs_analytics_source</code> field.
                  Multi-touch models use deal activity history when available.
                  For deals with only a single source, all models produce the same result.
                </span>
              </div>

              {mtLoading ? (
                <LoadingState />
              ) : mtChannels.length === 0 ? (
                <EmptyState
                  message="Multi-touch attribution needs closed-won deals with source data in this period. Adjust the period, or connect HubSpot and run a sync so those deals are available."
                  actionLabel="Go to integrations"
                  actionHref="/settings#integrations"
                />
              ) : (
                <>
                  <div className="text-xs text-foreground-muted mb-4">
                    {mtTotalDeals} closed-won deals &middot; {fmt(mtTotalRevenue)} total revenue &middot; {MT_MODEL_LABELS[mtModel]} model
                  </div>

                  {/* Revenue by Channel chart */}
                  <div className="bg-surface border border-border rounded-xl p-5 mb-6">
                    <h3 className="text-sm font-semibold text-foreground mb-4">Revenue Attribution by Channel</h3>
                    <BarChart
                      data={mtChannels.map((r, i) => ({
                        name: r.channel.replace(/_/g, " "),
                        value: r.revenue,
                        itemStyle: { color: CHART_COLORS[i % CHART_COLORS.length] },
                      }))}
                      height={260}
                      valueFormatter={fmt}
                    />
                  </div>

                  {/* Pipeline vs Revenue table */}
                  <div className="bg-surface border border-border rounded-xl overflow-hidden">
                    <div className="px-5 py-3 border-b border-border">
                      <h3 className="text-sm font-semibold text-foreground">Channel Performance — Pipeline vs Revenue</h3>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="border-b border-border bg-surface-hover">
                            <th className="text-left px-5 py-2.5 text-xs font-medium text-foreground-muted">Channel</th>
                            <th className="text-right px-4 py-2.5 text-xs font-medium text-foreground-muted">Pipeline</th>
                            <th className="text-right px-4 py-2.5 text-xs font-medium text-foreground-muted">Revenue</th>
                            <th className="text-right px-4 py-2.5 text-xs font-medium text-foreground-muted">Deal Credit</th>
                            <th className="text-right px-4 py-2.5 text-xs font-medium text-foreground-muted">Avg Deal Size</th>
                            <th className="text-right px-4 py-2.5 text-xs font-medium text-foreground-muted">% of Revenue</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(() => {
                            const totalRev = mtChannels.reduce((s, c) => s + c.revenue, 0);
                            return mtChannels.map((row, i) => {
                              const pct = totalRev > 0
                                ? Math.round((row.revenue / totalRev) * 1000) / 10
                                : 0;
                              return (
                                <tr key={row.channel} className="border-b border-border hover:bg-surface-hover transition-colors">
                                  <td className="px-5 py-2.5 font-medium text-foreground">
                                    <span className="flex items-center gap-2">
                                      <span
                                        className="inline-block w-2 h-2 rounded-full flex-shrink-0"
                                        style={{ background: CHART_COLORS[i % CHART_COLORS.length] }}
                                      />
                                      {row.channel.replace(/_/g, " ")}
                                    </span>
                                  </td>
                                  <td className="text-right px-4 py-2.5 text-foreground-secondary">{fmt(row.pipeline)}</td>
                                  <td className="text-right px-4 py-2.5 text-foreground-secondary">{fmt(row.revenue)}</td>
                                  <td className="text-right px-4 py-2.5 text-foreground-secondary">{row.dealCount.toFixed(1)}</td>
                                  <td className="text-right px-4 py-2.5 text-foreground-secondary">{fmt(row.avgDealSize)}</td>
                                  <td className="text-right px-4 py-2.5">
                                    <div className="flex items-center justify-end gap-2">
                                      <div className="w-16 bg-surface-hover rounded-full h-1.5">
                                        <div
                                          className="h-1.5 rounded-full bg-accent"
                                          style={{ width: `${Math.min(100, pct)}%` }}
                                        />
                                      </div>
                                      <span className="text-xs text-foreground-secondary w-10 text-right">
                                        {pct}%
                                      </span>
                                    </div>
                                  </td>
                                </tr>
                              );
                            });
                          })()}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Helper Components ────────────────────────────────────────────

function LoadingState() {
  return (
    <div className="flex items-center justify-center h-40 text-foreground-muted text-sm">
      Loading…
    </div>
  );
}

function EmptyState({
  message,
  actionLabel,
  actionHref,
}: {
  message: string;
  actionLabel?: string;
  actionHref?: string;
}) {
  return (
    <div className="flex flex-col items-center justify-center h-40 text-center">
      <DollarSign className="h-8 w-8 text-foreground-muted mb-2" />
      <p className="text-sm text-foreground-muted max-w-sm">{message}</p>
      {actionLabel && actionHref && (
        <a href={actionHref} className="mt-3 text-sm font-medium text-accent hover:underline">
          {actionLabel}
        </a>
      )}
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const colors: Record<string, string> = {
    active: "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400",
    in_progress: "bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400",
    completed: "bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-400",
    planned: "bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-400",
    paused: "bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400",
  };
  const cls =
    colors[status?.toLowerCase()] ??
    "bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-400";
  return (
    <span
      className={`inline-block px-2 py-0.5 rounded text-xs font-medium capitalize ${cls}`}
    >
      {(status ?? "unknown").replace(/_/g, " ")}
    </span>
  );
}
