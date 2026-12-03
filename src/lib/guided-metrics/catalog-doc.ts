/**
 * Generates the catalog reference page:
 * docs/guided-metrics-catalog.md. `narrowing.test.ts` fails
 * when the committed file is out of date; regenerate with
 *   npx tsx scripts/write-guided-metrics-catalog.ts
 */
import { LINKED_METRICS, METRIC_TEMPLATES } from "./catalog";
import { AREA_LABELS, BREAKDOWNS, GOALS } from "./vocabulary";
import type { MetricArea } from "./types";

export function catalogStats() {
  const byArea: Record<string, number> = {};
  const byGoal: Record<string, number> = {};
  let total = 0;
  for (const t of METRIC_TEMPLATES) {
    byArea[t.area] = (byArea[t.area] ?? 0) + t.breakdowns.length;
    for (const g of t.goals) byGoal[g] = (byGoal[g] ?? 0) + t.breakdowns.length;
    total += t.breakdowns.length;
  }
  return { templates: METRIC_TEMPLATES.length, reportTypes: total, byArea, byGoal };
}

export function renderCatalogMarkdown(): string {
  const stats = catalogStats();
  const lines: string[] = [
    "# Guided metrics catalog",
    "",
    "Generated from `src/lib/guided-metrics/catalog/` by `scripts/write-guided-metrics-catalog.ts`; `narrowing.test.ts` fails when this file is stale.",
    "",
    `**${stats.templates} metric templates, ${stats.reportTypes} report types** (a report type is one template with one breakdown; time windows and definitions are parameters).`,
    "",
    "## Report types by area",
    "",
    "| Area | Report types |",
    "|------|--------------|",
    ...(Object.keys(AREA_LABELS) as MetricArea[]).map((a) => `| ${AREA_LABELS[a]} | ${stats.byArea[a] ?? 0} |`),
    "",
    "## Report types by goal",
    "",
    "A report type counts under every goal its template is tagged with.",
    "",
    "| Goal | Report types |",
    "|------|--------------|",
    ...GOALS.map((g) => `| ${g.label} | ${stats.byGoal[g.id] ?? 0} |`),
    "",
  ];
  for (const area of Object.keys(AREA_LABELS) as MetricArea[]) {
    lines.push(`## ${AREA_LABELS[area]}`, "", "| Id | Metric | Object | Breakdowns | Window | Questions | Needs |", "|----|--------|--------|------------|--------|-----------|-------|");
    for (const t of METRIC_TEMPLATES.filter((x) => x.area === area)) {
      const needs = t.requirements
        .flatMap((r) => (r.properties ?? []).map((p) => `${r.object}.${(Array.isArray(p) ? p : [p]).map((x) => (typeof x === "string" ? x : `{${x.param}}`)).join("|")}`))
        .join(", ");
      lines.push(
        `| ${t.id} | ${t.name} | ${t.object} | ${t.breakdowns.map((b) => (b === "none" ? "overall" : BREAKDOWNS[b].column.toLowerCase())).join(", ")} | ${t.windowKind} | ${t.params.join(", ") || "-"} | ${needs || "-"} |`
      );
    }
    lines.push("");
  }
  lines.push("## Linked metrics (existing pages, not report types)", "", "| Id | Metric | Page |", "|----|--------|------|");
  for (const l of LINKED_METRICS) lines.push(`| ${l.id} | ${l.name} | ${l.pageLabel} (${l.href}) |`);
  lines.push("");
  return lines.join("\n");
}
