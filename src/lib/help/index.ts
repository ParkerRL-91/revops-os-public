import type { Guide } from "./types";
import { stripInline } from "./inline";
import { gettingStarted } from "./guides/getting-started";
import { pipeline } from "./guides/pipeline";
import { analyticsAndFunnel } from "./guides/analytics-and-funnel";
import { revenueIntelligence } from "./guides/revenue-intelligence";
import { teamAndGoals } from "./guides/team-and-goals";
import { dashboardsAndReports } from "./guides/dashboards-and-reports";
import { billingAndRevenue } from "./guides/billing-and-revenue";
import { dataAndDatasets } from "./guides/data-and-datasets";
import { automationAndAlerts } from "./guides/automation-and-alerts";
import { gtmPlays } from "./guides/gtm-plays";
import { quoting } from "./guides/quoting";
import { forecasting } from "./guides/forecasting";
import { scenarioPlanning } from "./guides/scenario-planning";
import { settings } from "./guides/settings";
import { adminAndUsers } from "./guides/admin-and-users";
import { dateContext } from "./guides/date-context";

export type { Guide, GuideBlock, GuideSection, GuideLink } from "./types";

export const HELP_PATH = "/help";

export const GUIDES: Guide[] = [
  gettingStarted,
  pipeline,
  analyticsAndFunnel,
  revenueIntelligence,
  teamAndGoals,
  forecasting,
  scenarioPlanning,
  dashboardsAndReports,
  billingAndRevenue,
  dataAndDatasets,
  automationAndAlerts,
  gtmPlays,
  quoting,
  settings,
  adminAndUsers,
  dateContext,
];

export const guidePath = (slug: string) => `${HELP_PATH}/${slug}`;

export function getGuide(slug: string): Guide | undefined {
  return GUIDES.find((g) => g.slug === slug);
}

const matchesPrefix = (pathname: string, prefix: string) => pathname === prefix || pathname.startsWith(`${prefix}/`);

/** The guide whose longest page prefix matches the path, so /forecast/cash opens scenarios and /forecast opens forecasting. */
export function guideForPath(pathname: string | null): Guide | undefined {
  if (!pathname) return undefined;
  let best: { guide: Guide; length: number } | undefined;
  for (const guide of GUIDES) {
    for (const prefix of guide.pages) {
      if (matchesPrefix(pathname, prefix) && (!best || prefix.length > best.length)) best = { guide, length: prefix.length };
    }
  }
  return best?.guide;
}

function guideText(guide: Guide): string {
  const parts: string[] = [guide.title, guide.summary, ...guide.keywords];
  for (const section of guide.sections) {
    parts.push(section.heading);
    for (const block of section.blocks) {
      if (block.type === "paragraph" || block.type === "note") parts.push(block.text);
      else if (block.type === "definitions") parts.push(...block.items.flatMap((i) => [i.term, i.text]));
      else parts.push(...block.items);
    }
  }
  return stripInline(parts.join(" ")).toLowerCase();
}

/** Every word of the query must appear somewhere in the guide, so "stage velocity" finds the pipeline guide. */
export function searchGuides(query: string, guides: Guide[] = GUIDES): Guide[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return guides;
  return guides.filter((g) => {
    const text = guideText(g);
    return words.every((w) => text.includes(w));
  });
}

/** Every internal link in a guide: inline links in text plus the "open" links. */
export function guideLinks(guide: Guide): string[] {
  const hrefs: string[] = guide.openLinks.map((l) => l.href);
  const texts: string[] = [];
  for (const section of guide.sections) {
    for (const block of section.blocks) {
      if (block.type === "paragraph" || block.type === "note") texts.push(block.text);
      else if (block.type === "definitions") texts.push(...block.items.map((i) => i.text));
      else texts.push(...block.items);
    }
  }
  for (const t of texts) for (const m of t.matchAll(/\]\((\/[^)\s]*)\)/g)) hrefs.push(m[1]);
  return hrefs;
}
