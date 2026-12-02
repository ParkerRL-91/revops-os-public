/**
 * Board-Ready Export Engine
 *
 * Generates exportable data packages for board meetings.
 * V1: CSV/JSON data for each "slide" type.
 * Future: PDF/PPTX rendering with server-side chart images.
 */

import { client } from "@/lib/db";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";

export type SlideType =
  | "arr-bridge"
  | "pipeline-coverage"
  | "nrr-trend"
  | "win-rate"
  | "forecast-accuracy"
  | "team-performance"
  | "cohort-retention";

export interface SlideData {
  title: string;
  type: SlideType;
  headers: string[];
  rows: (string | number)[][];
  generatedAt: string;
}

export interface BoardPackage {
  companyName: string;
  generatedAt: string;
  slides: SlideData[];
}

async function generateArrBridge(orgId: string): Promise<SlideData> {
  const rows = await client.unsafe<Array<{
    stage: string;
    total: string;
  }>>(
    `SELECT
      CASE
        WHEN properties->>'hs_is_closed_won' = 'true' THEN 'Closed Won'
        WHEN properties->>'hs_is_closed' = 'true' THEN 'Closed Lost'
        ELSE 'Open Pipeline'
      END AS stage,
      COALESCE(SUM(${dealAmountHomeCurrencySql()}), 0) AS total
    FROM crm_objects
    WHERE org_id = $1 AND object_type = 'deals'
    GROUP BY stage`,
    [orgId]
  );

  return {
    title: "ARR Bridge",
    type: "arr-bridge",
    headers: ["Category", "Amount"],
    rows: rows.map((r) => [r.stage, Number(r.total) || 0]),
    generatedAt: new Date().toISOString(),
  };
}

async function generatePipelineCoverage(orgId: string): Promise<SlideData> {
  const rows = await client.unsafe<Array<{
    pipeline_id: string;
    deal_count: string;
    total_amount: string;
  }>>(
    `SELECT
      COALESCE(properties->>'pipeline', 'default') AS pipeline_id,
      COUNT(*) AS deal_count,
      COALESCE(SUM(${dealAmountHomeCurrencySql()}), 0) AS total_amount
    FROM crm_objects
    WHERE org_id = $1
      AND object_type = 'deals'
      AND (properties->>'hs_is_closed' IS NULL OR properties->>'hs_is_closed' != 'true')
    GROUP BY pipeline_id`,
    [orgId]
  );

  return {
    title: "Pipeline Coverage",
    type: "pipeline-coverage",
    headers: ["Pipeline", "Deal Count", "Total Amount"],
    rows: rows.map((r) => [r.pipeline_id, Number(r.deal_count), Number(r.total_amount)]),
    generatedAt: new Date().toISOString(),
  };
}

async function generateWinRate(orgId: string): Promise<SlideData> {
  const rows = await client.unsafe<Array<{
    quarter: string;
    won: string;
    total: string;
  }>>(
    `SELECT
      TO_CHAR((properties->>'closedate')::timestamp, 'YYYY-"Q"Q') AS quarter,
      COUNT(*) FILTER (WHERE properties->>'hs_is_closed_won' = 'true') AS won,
      COUNT(*) AS total
    FROM crm_objects
    WHERE org_id = $1
      AND object_type = 'deals'
      AND properties->>'hs_is_closed' = 'true'
      AND properties->>'closedate' IS NOT NULL
      AND (properties->>'closedate')::timestamp >= NOW() - INTERVAL '12 months'
    GROUP BY quarter
    ORDER BY quarter`,
    [orgId]
  );

  return {
    title: "Win Rate by Quarter",
    type: "win-rate",
    headers: ["Quarter", "Won", "Total Closed", "Win Rate %"],
    rows: rows.map((r) => {
      const won = Number(r.won);
      const total = Number(r.total);
      return [r.quarter, won, total, total > 0 ? Math.round((won / total) * 100) : 0];
    }),
    generatedAt: new Date().toISOString(),
  };
}

async function generateTeamPerformance(orgId: string): Promise<SlideData> {
  const rows = await client.unsafe<Array<{
    owner_id: string;
    deal_count: string;
    total_amount: string;
  }>>(
    `SELECT
      properties->>'hubspot_owner_id' AS owner_id,
      COUNT(*) AS deal_count,
      COALESCE(SUM(${dealAmountHomeCurrencySql()}), 0) AS total_amount
    FROM crm_objects
    WHERE org_id = $1
      AND object_type = 'deals'
      AND properties->>'hs_is_closed_won' = 'true'
      AND (properties->>'closedate')::timestamp >= NOW() - INTERVAL '12 months'
    GROUP BY owner_id
    ORDER BY total_amount DESC
    LIMIT 10`,
    [orgId]
  );

  return {
    title: "Team Performance (Top 10)",
    type: "team-performance",
    headers: ["Owner ID", "Deals Won", "Revenue"],
    rows: rows.map((r) => [r.owner_id ?? "Unknown", Number(r.deal_count), Number(r.total_amount)]),
    generatedAt: new Date().toISOString(),
  };
}

const GENERATORS: Record<string, (orgId: string) => Promise<SlideData>> = {
  "arr-bridge": generateArrBridge,
  "pipeline-coverage": generatePipelineCoverage,
  "win-rate": generateWinRate,
  "team-performance": generateTeamPerformance,
};

export async function generateBoardPackage(
  orgId: string,
  slideTypes: SlideType[],
  companyName?: string
): Promise<BoardPackage> {
  const slides: SlideData[] = [];

  for (const type of slideTypes) {
    const gen = GENERATORS[type];
    if (gen) {
      slides.push(await gen(orgId));
    } else {
      // Placeholder for types without generators yet
      slides.push({
        title: type.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
        type,
        headers: ["Note"],
        rows: [["Data generation for this slide type is coming soon."]],
        generatedAt: new Date().toISOString(),
      });
    }
  }

  return {
    companyName: companyName || "RevOps OS",
    generatedAt: new Date().toISOString(),
    slides,
  };
}
