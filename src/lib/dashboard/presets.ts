/**
 * Dashboard view presets for meeting-centric workflows.
 *
 * Each preset defines which API endpoints to fetch and how to lay out
 * the results. The dashboard page can switch between presets to show
 * purpose-built views for different meeting types.
 */

export interface DashboardPreset {
  id: string;
  name: string;
  description: string;
  sections: {
    title: string;
    endpoint: string;
    type: "stat_cards" | "table" | "chart" | "feed";
  }[];
}

export const DASHBOARD_PRESETS: DashboardPreset[] = [
  {
    id: "one-on-one",
    name: "1:1 Prep",
    description: "Pipeline by rep, at-risk deals, recent activity",
    sections: [
      { title: "Pipeline Summary", endpoint: "/api/dashboard/revenue-bridge", type: "stat_cards" },
      { title: "At-Risk Deals", endpoint: "/api/pipeline/risks", type: "table" },
      { title: "Recent Changes", endpoint: "/api/dashboard/changes", type: "feed" },
    ],
  },
  {
    id: "forecast-call",
    name: "Forecast Call",
    description: "Forecast triangulation, pipeline coverage, movement",
    sections: [
      { title: "Forecast Methods", endpoint: "/api/forecast/multi-method", type: "stat_cards" },
      { title: "Quarter Progression", endpoint: "/api/dashboard/quarter-progression", type: "chart" },
      { title: "Pipeline Movement", endpoint: "/api/pipeline/movement", type: "table" },
    ],
  },
  {
    id: "board-pack",
    name: "Board Pack",
    description: "Quarterly revenue, ARR trends, forecast accuracy",
    sections: [
      { title: "Revenue Summary", endpoint: "/api/dashboard/revenue-bridge", type: "stat_cards" },
      { title: "Quarter Progression", endpoint: "/api/dashboard/quarter-progression", type: "chart" },
      { title: "ARR Movement", endpoint: "/api/analytics/arr-movement", type: "table" },
    ],
  },
];
