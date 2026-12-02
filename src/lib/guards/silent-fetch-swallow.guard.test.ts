import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * Silent-fetch-swallow guard.
 *
 * The bug class: a client-side READ fetch whose `.catch(...)` sets its data
 * state to a literal empty collection (`[]`, `{}`, `null`) or does nothing.
 * That turns every HTTP error and network failure into the feature's
 * empty/"no data yet" state — a user cannot tell a broken server call apart
 * from an unconfigured feature, and may follow setup guidance to "fix" a 500.
 * Known original sites: use-crm-query.ts, reports/page.tsx, most forecast
 * subpages, activity, team, rev-rec, etc.
 *
 * The fix ('s fetchJson + a rendered error branch): on failure set a
 * dedicated error flag/message and render a distinct error card, not the empty
 * state. This scan inspects every `.catch(` callback per call site, with no
 * file-level exemption: an error setter elsewhere in the file does not clear a
 * swallow. Each hit must be fixed or listed in ALLOWLIST with a reason.
 *
 * Heuristic + allowlist. A line-based scan cannot fully parse React; it targets
 * the exact swallow shape (`.catch(() => setX([]))` / `set({})` / `set(null)` /
 * empty `.catch(() => {})`). Genuinely-acceptable swallows (fire-and-forget
 * writes, secondary UI enrichment) are listed in ALLOWLIST with a documented
 * reason.
 */

// Directories the sweep covers.
const SCAN_ROOTS = ["src/app/(dashboard)", "src/components", "src/hooks"];

// A `.catch(` whose callback sets state to a literal empty collection or does
// nothing. Matches the swallow shapes seen across the app:
//   .catch(() => setX([]))         .catch(() => setX({}))
//   .catch(() => setX(null))       .catch(() => {})
//   .catch(() => { setX([]); ... })
//   .catch(() => setX({ reps: [], total: 0 }))   ← structured-empty
// The inner `set...(` capture lets us confirm it is a state write, not a toast.
// The last alternation catches STRUCTURED empty objects — an object literal
// whose payload contains an empty array/object (e.g. `{ reps: [], periods: [] }`).
// Those render exactly like a valid empty API response, which is how the
// attainment swallow slipped the original bare-`[]`/`{}`/`null` shapes.
const CATCH_EMPTY_RE =
  /\.catch\(\s*\((?:[\w:.\s{}]*)\)\s*=>\s*(\{)?\s*((?:set|Set)[A-Za-z0-9_]*)?\s*\(?\s*(\[\s*\]|\{\s*\}|null|\{[^(){}]*(?:\[\s*\]|\{\s*\})[^(){}]*\})?/g;

// An error-state setter anywhere in the file is proof the file distinguishes
// error from empty. Covers setError, setFetchError, setLoadError, setXError,
// setSummaryError(true), setRisksError(true), etc.
const ERROR_SETTER_RE = /set[A-Za-z0-9_]*[Ee]rror\s*\(/;
// A fetchJson import (helper throws on !ok) or useCrmQuery `error`
// consumption are the other sanctioned error-aware paths.
const FETCHJSON_RE = /from\s+["']@\/lib\/fetch-json["']/;

// Files where a silent catch-to-empty (or no-op) is legitimate. Each entry
// documents WHY. `reason` is a substring that must appear on/near the flagged
// line for the exemption to apply, keeping the carve-out narrow.
const ALLOWLIST: { file: string; reason: string; note: string }[] = [
  {
    file: "src/components/help/get-started-dialog.tsx",
    reason: ".catch(() => {})",
    note: "Background check that decides whether to auto-open the getting-started dialog. On failure the dialog simply stays closed; there is no data view to show an error in.",
  },
  {
    file: "src/components/settings/segmentation-tab.tsx",
    reason: ".catch(() => setSchema(null))",
    note: "Secondary field-picker enrichment: the /api/schema read populates real per-object field options and intentionally falls back to COMMON_FIELDS on failure. The primary definitions load (fetchDefs) has its own toast error handling.",
  },
  {
    file: "src/app/(dashboard)/notifications/page.tsx",
    reason: '.catch(() => {})',
    note: "Alert-rule COUNT probe; null count intentionally falls back to the neutral no-matches copy. Main notifications fetch is res.ok-checked with its own error state.",
  },
  {
    file: "src/hooks/use-owner-map.ts",
    reason: "new Map<string, string>()",
    note: "Owner-name lookup map; failure yields an empty map so IDs render unresolved rather than blocking the page. Enrichment, not primary content.",
  },
  {
    file: "src/hooks/use-stage-map.ts",
    reason: "new Map<string, string>()",
    note: "Stage-label lookup map; same enrichment rationale as use-owner-map.",
  },
  {
    file: "src/hooks/use-org-settings.ts",
    reason: ".catch(() => {",
    note: "Org settings fall back to typed defaults on failure (fiscal year, currency); the app must render with defaults, not error out.",
  },
  {
    file: "src/hooks/use-pipeline-metrics.ts",
    reason: 'fetch("/api/org/metrics")\n      .then',
    note: "Best-effort metric-config read; a missing config is a valid state that degrades to DEFAULT_CARDS, not an error.",
  },
  {
    file: "src/hooks/use-pipeline-metrics.ts",
    reason: 'fetch("/api/org/metrics").then((r) => r.json()).catch(() => ({}))',
    note: "Merge-read inside saveCards (a WRITE): loads existing config to merge before POST; a failed read just means merging onto {}. Fire-and-forget write path.",
  },

  // --- Secondary UI enrichment: dropdown option lists, lookup metadata. A
  // failure leaves the enrichment empty (e.g. a filter dropdown with no
  // options) but never masks primary page content as "empty feature". ---
  {
    file: "src/app/(dashboard)/funnel/page.tsx",
    reason: 'fetch("/api/pipelines")',
    note: "Pipeline filter dropdown options; the funnel's PRIMARY data (useCrmQuery) already renders a distinct error branch. Empty dropdown on failure is acceptable.",
  },
  {
    file: "src/app/(dashboard)/team/page.tsx",
    reason: 'fetch("/api/pipelines")',
    note: "Pipeline filter dropdown options; team attainment (primary content) loads via fetchJson with a dedicated error state + Retry. Enrichment only.",
  },
  {
    file: "src/components/filters/global-filter-bar.tsx",
    reason: 'fetch("/api/pipelines")',
    note: "Global pipeline-filter dropdown options; enrichment for a cross-page filter bar, not primary content.",
  },
  {
    file: "src/components/dashboard/filter-bar.tsx",
    reason: "/api/crm/query?objectType=",
    note: "Category-filter option list for a dashboard filter chip; empty options on failure degrade the chip, not the dashboard's widgets.",
  },
  {
    file: "src/components/pipeline/metric-card-config.tsx",
    reason: "/api/schema/properties?objectType=deals",
    note: "Field-picker options inside a metric-card config dialog; failure leaves the picker empty, the dialog still functions.",
  },
  {
    file: "src/components/filters/filter-set-selector.tsx",
    reason: 'fetch("/api/filter-sets")',
    note: "Applies a saved filter set referenced by URL param; a failed load simply doesn't auto-apply the deep-linked filter. Non-blocking.",
  },

  // --- Settings/config reads that fall back to defaults. A missing/failed
  // config is a valid initial state; the tabs render editable defaults. ---
  {
    file: "src/components/settings/general-tab.tsx",
    reason: 'fetch("/api/settings/org")',
    note: "Org-settings read; falls back to DEFAULT_ORG_SETTINGS. The sibling arr-config read sets DEFAULT_ARR_CONFIG on its own catch. Config-with-defaults.",
  },
  {
    file: "src/components/settings/notifications-tab.tsx",
    reason: 'fetch("/api/settings/notifications")',
    note: "Notification channel config read; unset config is a valid state, the tab renders empty defaults the user then fills in.",
  },
  {
    file: "src/components/settings/notifications-tab.tsx",
    reason: 'fetch("/api/notifications/preferences")',
    note: "Per-event preference read; falls back to DEFAULT_CHANNELS. Config-with-defaults.",
  },
  {
    file: "src/components/settings/role-views-tab.tsx",
    reason: 'fetch("/api/settings/role-views")',
    note: "Role-visibility config read; empty config is the valid 'nothing hidden yet' state the admin edits.",
  },

  // --- Header/background widgets and non-blocking banners. ---
  {
    file: "src/components/anomaly-banner.tsx",
    reason: 'fetch("/api/analytics/anomalies")',
    note: "Optional anomaly banner that renders null when there are no anomalies; a failed fetch simply shows no banner. Non-blocking overlay.",
  },
  {
    file: "src/components/notifications/notification-bell.tsx",
    reason: 'fetch("/api/notifications?limit=20")',
    note: "Header bell dropdown list (best-effort, also polled); the full /notifications page is the error-aware primary surface. Enrichment widget.",
  },

  {
    file: "src/components/quoting/quote-builder.tsx",
    reason: "document.fonts.ready.then(() => recomputeGuides()).catch(() => {})",
    note: "Font-readiness promise, not a fetch: a rejected fonts.ready only skips one cosmetic guide recompute.",
  },
  {
    file: "src/components/settings/quoting/api.ts",
    reason: "await res.json().catch(() => ({}))",
    note: "Parses the response body of quotingFetch; the next line throws QuotingApiError when !res.ok, so a failed read is never rendered as empty.",
  },

  // --- Defensive body-parse inside a guarded write (not a read swallow). ---
  {
    file: "src/components/filters/save-filter-set-dialog.tsx",
    reason: "await res.json().catch(() => ({}))",
    note: "Parses the error body of a save (PUT/POST) response that already failed res.ok; the surrounding code throws and toasts. Body-parse, not a read swallow.",
  },

  // --- Pages with error states added; remaining sites below are enrichment or body-parses of already-failed responses. ---
  {
    file: "src/app/(dashboard)/analytics/page.tsx",
    reason: "fetch(\"/api/segments\")",
    note: "Segment-filter dropdown options; an empty dropdown on failure degrades the filter only, the page's primary metrics load via fetchJson with error handling.",
  },
  {
    file: "src/app/(dashboard)/data-quality/page.tsx",
    reason: "fetch(\"/api/schema\")",
    note: "Field-picker options for the custom-check form; failure leaves the picker empty, the checks list (primary content) has its own error banner.",
  },
  {
    file: "src/app/(dashboard)/data-quality/page.tsx",
    reason: "const data = await r.json().catch(() => ({}));",
    note: "Parses the error body of a /api/data-quality response that already failed !r.ok; setError follows on the next line. Body-parse, not a read swallow.",
  },
  {
    file: "src/app/(dashboard)/data-quality/page.tsx",
    reason: "fetch(\"/api/org\")",
    note: "HubSpot portal id used only to build deep links; without it the links are simply not rendered. Enrichment.",
  },
  {
    file: "src/app/(dashboard)/data-quality/page.tsx",
    reason: "fetch(\"/api/data-quality/history\")",
    note: "Score-trend sparkline, rendered only with 2+ points; the checks and score (primary content) have their own error banner. Secondary visual.",
  },
  {
    file: "src/app/(dashboard)/data-quality/page.tsx",
    reason: "const data = await res.json().catch(() => ({}));",
    note: "Parses the error body of a failed run POST; setError follows on the next line. Body-parse on an already-failed write.",
  },
  {
    file: "src/app/(dashboard)/datasets/page.tsx",
    reason: "/api/recipes/${recipeId}/run",
    note: "Parses the error body of a failed run POST that already failed !res.ok; setRunErrors follows. Body-parse on a failed write.",
  },
  {
    file: "src/app/(dashboard)/datasets/page.tsx",
    reason: "fetch(\"/api/recipes\", {",
    note: "Parses the response body of a recipe import POST; the next lines surface body errors or the HTTP status via setErrors when !res.ok.",
  },
  {
    file: "src/app/(dashboard)/pipeline/page.tsx",
    reason: "fetch(`/api/pipeline/slipping-deals?dealId=${expandedDeal}`)",
    note: "Push-history detail inside an expanded slipping-deal row; the slipping-deals list (primary) has its own error toast. Secondary enrichment.",
  },
  {
    file: "src/app/(dashboard)/reports/page.tsx",
    reason: "fetch(\"/api/recipes\")",
    note: "Recipe picker options in the create-report dialog; the saved reports list (primary content) renders an error state with Retry.",
  },
  {
    file: "src/app/(dashboard)/reports/page.tsx",
    reason: "fetch(\"/api/settings/org\")",
    note: "Home-currency read; falls back to DEFAULT_ORG_SETTINGS currency. Config-with-defaults.",
  },
  {
    file: "src/app/(dashboard)/recipes/page.tsx",
    reason: "apiErrorMessages(d, \"Failed to save recipe\")",
    note: "Parses the error body of a failed response (!res.ok) to save a recipe; the message is shown via toast or an error state right after. Body-parse, not a read swallow.",
  },
  {
    file: "src/app/(dashboard)/recipes/page.tsx",
    reason: "apiErrorMessages(d, \"Failed to update recipe\")",
    note: "Parses the error body of a failed response (!res.ok) to update a recipe; the message is shown via toast or an error state right after. Body-parse, not a read swallow.",
  },
  {
    file: "src/app/(dashboard)/recipes/page.tsx",
    reason: "apiErrorMessages(d, \"Failed to duplicate recipe\")",
    note: "Parses the error body of a failed response (!res.ok) to duplicate a recipe; the message is shown via toast or an error state right after. Body-parse, not a read swallow.",
  },
  {
    file: "src/app/(dashboard)/recipes/page.tsx",
    reason: "apiErrorMessages(d, \"Failed to delete recipe\")",
    note: "Parses the error body of a failed response (!res.ok) to delete a recipe; the message is shown via toast or an error state right after. Body-parse, not a read swallow.",
  },
  {
    file: "src/app/(dashboard)/recipes/page.tsx",
    reason: "apiErrorMessages(d, \"Failed to run recipe\")",
    note: "Parses the error body of a failed response (!res.ok) to run a recipe; the message is shown via toast or an error state right after. Body-parse, not a read swallow.",
  },
  {
    file: "src/app/(dashboard)/recipes/page.tsx",
    reason: "setLoadError(apiErrorMessages(d, \"Failed to load recipes\")",
    note: "Parses the error body of a failed response (!res.ok) to load recipes; the message is shown via toast or an error state right after. Body-parse, not a read swallow.",
  },
  {
    file: "src/app/(dashboard)/recipes/page.tsx",
    reason: "setDatasetsError(",
    note: "Parses the error body of a failed response (!res.ok) to load stored datasets; the message is shown via toast or an error state right after. Body-parse, not a read swallow.",
  },

  // --- (activity, alerts, attribution, automation, forecast, rev-rec,
  // revenue-intelligence, subscriptions, team rep detail). ---
  {
    file: "src/app/(dashboard)/activity/page.tsx",
    reason: "/api/activity/top-engaged",
    note: "Secondary Top Deals/Accounts panel, hidden when empty; the page's primary summary and cold-deals reads both set an error flag and render an error card with Retry.",
  },
  {
    file: "src/app/(dashboard)/alerts/page.tsx",
    reason: "Failed to create alert rule (",
    note: "Parses the error body of a failed create response (!res.ok) so its message can be shown; falls back to the status text. Body-parse, not a read swallow.",
  },
  {
    file: "src/app/(dashboard)/attribution/page.tsx",
    reason: 'fetch("/api/pipelines")',
    note: "Pipeline selector options; the attribution model and campaign reads (primary) have their own error handling. Empty dropdown on failure is acceptable.",
  },
  {
    file: "src/app/(dashboard)/automation/page.tsx",
    reason: "Retry failed (",
    note: "Parses the error body of a failed retry POST (!res.ok) so its message is thrown and toasted. Body-parse, not a read swallow.",
  },
  {
    file: "src/app/(dashboard)/forecast/cash/page.tsx",
    reason: 'fetch("/api/forecast/field-mappings")',
    note: "Drill-down field mappings; enrichment for deal deep links only. Primary cash outputs load with a distinct loadError state.",
  },
  {
    file: "src/app/(dashboard)/forecast/page.tsx",
    reason: 'fetch("/api/forecast/field-mappings")',
    note: "Drill-down field mappings; enrichment for deal deep links only. Primary forecast outputs have their own error handling.",
  },
  {
    file: "src/app/(dashboard)/forecast/layout.tsx",
    reason: "Failed to lock snapshot (",
    note: "Parses the error body of a failed snapshot-lock POST (!res.ok); the message is shown in an alert. Body-parse, not a read swallow.",
  },
  {
    file: "src/app/(dashboard)/forecast/layout.tsx",
    reason: "Compute failed (",
    note: "Parses the error body of a failed compute POST (!res.ok); the message is shown via setComputeError. Body-parse, not a read swallow.",
  },
  {
    file: "src/app/(dashboard)/rev-rec/page.tsx",
    reason: 'fetch("/api/subscriptions/arr")',
    note: "Current-ARR summary card; renders an em dash (no number) when unavailable, never a false zero. Primary schedules load has its own error state.",
  },
  {
    file: "src/app/(dashboard)/revenue-intelligence/page.tsx",
    reason: 'fetch("/api/pipelines")',
    note: "Pipeline filter dropdown options; enrichment, not primary content.",
  },
  {
    file: "src/app/(dashboard)/team/[ownerId]/page.tsx",
    reason: ".catch(() => setOpenPipelineAgg(null))",
    note: "Scalar open-pipeline SUM; on failure the headline falls back to summing the loaded deal rows, and the deals read has its own error card.",
  },
  {
    file: "src/app/(dashboard)/team/[ownerId]/page.tsx",
    reason: "/api/activity/top-engaged?owner=",
    note: "Secondary 'Most engaged deals' list, hidden when absent; the activity counts (primary) show an error with Retry.",
  },

  // --- (dashboards page, sidebar dashboard menu, sync freshness bar). ---
  {
    file: "src/app/(dashboard)/dashboards/page.tsx",
    reason: "Failed to create dashboard",
    note: "Parses the error body of a failed create POST (!res.ok) so its message can be toasted; falls back to a fixed message. Body-parse, not a read swallow.",
  },
  {
    file: "src/components/dashboard/sidebar-view.tsx",
    reason: "r.json().catch(() => null)",
    note: "Parses the error body of a /api/dashboards/menu response that already failed !r.ok; the thrown message feeds setError and the menu renders an error row. Body-parse, not a read swallow.",
  },
  {
    file: "src/components/settings/bookings-tab.tsx",
    reason: "Deal-property dropdown enrichment only",
    note: "The /api/schema read only seeds the rule builder's field suggestions; the primary bookingsConfig read uses fetchJson and renders ErrorState with Retry, and Save is unreachable while that load failed.",
  },
  {
    file: "src/components/settings/forecasting-tab.tsx",
    reason: "Pipeline-name enrichment only",
    note: "The pipeline-detect read only adds pipeline names; the primary forecast config read uses fetchJson and renders ErrorState with Retry, and Save is unreachable while that load failed.",
  },
  {
    file: "src/components/settings/metrics-tab.tsx",
    reason: "Object-type and field dropdown enrichment only",
    note: "The /api/schema read only seeds the create form's dropdowns (deals by default); the primary /api/metrics read uses fetchJson and renders ErrorState with Retry.",
  },
  {
    file: "src/components/settings/metrics-tab.tsx",
    reason: "const body = await res.json().catch(() => ({}));",
    note: "Parses the error body of a DELETE that already failed !res.ok; the message feeds setError, which renders. Body-parse, not a read swallow.",
  },
  {
    file: "src/components/sync-freshness-bar.tsx",
    reason: "Status read failure renders no banner and makes no freshness claim",
    note: "Ambient header chrome: a failed /api/sync status read renders no banner, so it never shows a false 'No sync yet' or 'fresh' claim, and there is no user action to retry. The manual sync POST path shows its own error.",
  },
  {
    file: "src/components/settings/integrations-tab.tsx",
    reason: "const data = await res.json().catch(() => ({}));",
    note: "Parses the error body of a sync POST (Sync All and per-object); a missing or non-JSON body falls back to 'Sync failed (status)' and feeds setSyncError, which renders. Body-parse on a write, not a read swallow.",
  },
  {
    file: "src/components/settings/quota-management-tab.tsx",
    reason: "const errData = await res.json().catch(() => ({}));",
    note: "Parses the error body of a quota PUT that already failed !res.ok; the message feeds setSaveError, which renders. Body-parse on a write, not a read swallow.",
  },
  {
    file: "src/components/settings/team-members-tab.tsx",
    reason: "const data = await res.json().catch(() => ({}));",
    note: "Parses the error body of the role, user-type and default-type writes after !res.ok; the UI rolls back the optimistic change and the message feeds setError, which renders. Body-parse on a write, not a read swallow.",
  },

  // --- (final batch: wizards, GTM, onboarding, recipes, CRM query hook). ---
  {
    file: "src/components/forecast/scenario-setup-wizard.tsx",
    reason: "Compute failed (",
    note: "Parses the error body of a response that already failed !res.ok (compute POST); the thrown message feeds setError, which renders. Body-parse on a write.",
  },
  {
    file: "src/components/gtm/run-play-button.tsx",
    reason: "/runs?maxAccounts=",
    note: "Parses the price-estimate body; a missing body or non-number ceiling throws on the next line and feeds setError, which renders. Never an empty estimate.",
  },
  {
    file: "src/components/gtm/run-play-button.tsx",
    reason: "confirmedSearchCredits",
    note: "Parses the run-start POST body; a missing body or runId throws on the next line and feeds setError, which renders. Body-parse on a write.",
  },
  {
    file: "src/components/onboarding/connect-hubspot-step.tsx",
    reason: "const data = await res.json().catch(() => null);",
    note: "Parses the sync POST body; a null body or an error status sets the error state on the next lines, never a success or empty state.",
  },
  {
    file: "src/components/recipe-builder/recipe-wizard.tsx",
    reason: "Failed to load schema (HTTP",
    note: "Parses the error body of a response that already failed !res.ok (schema load); the message is thrown and shown in the wizard's schema error state. Body-parse, not a read swallow.",
  },
  {
    file: "src/components/recipe-builder/recipe-wizard.tsx",
    reason: "Validation failed (HTTP",
    note: "Parses the error body of a response that already failed !res.ok (recipe validation); the message feeds setValidationErrors, which renders. Body-parse on a failed write.",
  },
  {
    file: "src/components/recipes/run-history.tsx",
    reason: "Could not load run history.",
    note: "Parses the run-history body; a failed status or a body that is not JSON sets the error state with Retry, never an empty list.",
  },
  {
    file: "src/hooks/use-crm-query.ts",
    reason: "const d = (await r.json().catch(() => null)) as QueryBody | null;",
    note: "Parses the query body; the next lines throw on !r.ok or a null body and the hooks expose that as `error`, never as empty data (unit-tested in use-crm-query.test.tsx).",
  },
];

interface Violation {
  file: string;
  line: number;
  context: string;
}

function walk(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function lineOf(src: string, idx: number): number {
  return src.slice(0, idx).split("\n").length;
}

const EMPTY_LITERAL =
  String.raw`(?:\[\s*\]|\{\s*\}|null|undefined|\{[^(){}]*(?:\[\s*\]|\{\s*\})[^(){}]*\})`;
const EMPTY_SETTER_RE = new RegExp(String.raw`\bset[A-Za-z0-9_]*\(\s*${EMPTY_LITERAL}\s*\)`);
const BARE_EMPTY_RE = new RegExp(String.raw`^\(?\s*(?:${EMPTY_LITERAL}|new\s+(?:Map|Set)\b[^()]*\(\s*\))\s*\)?;?$`);
const ERROR_SIGNAL_RE = /\bset[A-Za-z0-9_]*Err[A-Za-z0-9_]*\s*\(|\btoast\b|\bthrow\b|\bnotify\b|\breportError\b/;

function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function catchArgument(src: string, openIdx: number): string {
  let depth = 0;
  for (let i = openIdx; i < src.length; i++) {
    if (src[i] === "(") depth++;
    else if (src[i] === ")") {
      depth--;
      if (depth === 0) return src.slice(openIdx + 1, i);
    }
  }
  return src.slice(openIdx + 1);
}

// Flags the callback of a `.catch(` when it hands the user an empty default
// (no-op body, setX([]/{}/null), bare empty literal or empty Map/Set) without
// any error signal in the same callback. Decided per call site: other error
// setters elsewhere in the file never clear it.
function isEmptyDefaultCatch(arg: string): boolean {
  const code = stripComments(arg).trim();
  const arrow = /^(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>\s*([\s\S]*)$/.exec(code);
  const fn = /^(?:async\s+)?function\s*[\w$]*\s*\([^)]*\)\s*\{([\s\S]*)\}$/.exec(code);
  let body = (arrow ? arrow[1] : fn ? fn[1] : "").trim();
  if (!arrow && !fn) return false;
  if (body.startsWith("{") && body.endsWith("}") && !/^\{[^()]*(?:\[\s*\]|\{\s*\})[^()]*\}$/.test(body)) {
    body = body.slice(1, -1).trim();
  }
  if (ERROR_SIGNAL_RE.test(body)) return false;
  if (body === "") return true;
  if (BARE_EMPTY_RE.test(body)) return true;
  return EMPTY_SETTER_RE.test(body);
}

function scan(): Violation[] {
  const violations: Violation[] = [];

  for (const root of SCAN_ROOTS) {
    const files = walk(path.join(process.cwd(), root));
    for (const file of files) {
      const src = fs.readFileSync(file, "utf8");
      const rel = path.relative(process.cwd(), file).split(path.sep).join("/");

      const catchRe = /\.catch\(/g;
      let m: RegExpExecArray | null;
      while ((m = catchRe.exec(src)) !== null) {
        const idx = m.index;
        const arg = catchArgument(src, idx + ".catch".length);
        if (!isEmptyDefaultCatch(arg)) continue;

        const line = lineOf(src, idx);
        const context = src
          .slice(Math.max(0, idx - 10), idx + arg.length + 20)
          .replace(/\s+/g, " ")
          .trim();

        // Allowlisted swallow: documented, reason substring present in the
        // enclosing fetch chain (chains span lines, so look back to the
        // fetch(/fetchJson(that owns this catch).
        const fetchStart = Math.max(
          src.lastIndexOf("fetch(", idx),
          src.lastIndexOf("fetchJson", idx)
        );
        const nearby = src.slice(
          fetchStart >= 0 ? fetchStart : Math.max(0, idx - 80),
          idx + 120
        );
        const exempt = ALLOWLIST.some(
          (a) => a.file === rel && nearby.includes(a.reason)
        );
        if (exempt) continue;

        violations.push({ file: rel, line, context });
      }
    }
  }

  return violations;
}

describe("Silent-fetch-swallow guard", () => {
  const all = scan();
  const violations = all;

  it("no read-path fetch catch swallows HTTP/network errors into an empty state", () => {
    const report = violations
      .map((v) => `${v.file}:${v.line}\n    ...${v.context}...`)
      .join("\n");
    expect(
      violations,
      `Found fetch .catch() sites that set data to a literal empty value (or no-op) ` +
        `(checked per call site, whatever else the file does) — the ` +
        `error-≠-empty bug class. An HTTP 500 or network ` +
        `failure renders identically to an unconfigured feature, so users chase setup ` +
        `guidance to fix a server error. Fix: load via fetchJson (@/lib/fetch-json, throws ` +
        `on !res.ok), set a dedicated error state on catch, and render a distinct error ` +
        `branch with a Retry. If the swallow is legitimate (fire-and-forget write, ` +
        `secondary UI enrichment), add it to ALLOWLIST with a documented reason.\n${report}`
    ).toEqual([]);
  });

  it("allowlist entries still exist on disk and still contain their reason substring", () => {
    const stale = ALLOWLIST.filter((a) => {
      const full = path.join(process.cwd(), a.file);
      if (!fs.existsSync(full)) return true;
      return !fs.readFileSync(full, "utf8").includes(a.reason);
    });
    expect(
      stale.map((a) => `${a.file} (reason: ${a.reason})`),
      `ALLOWLIST entries are stale — the file or its swallow line no longer exists. ` +
        `Remove them so the carve-out list stays honest.`
    ).toEqual([]);
  });
});

// Literal-fallback variant. The scan above only knows
// empty collections; `.catch(() => setValue(0))` turns a failed metric read into
// a believable zero, and `.then((r) => r.json())` with no `r.ok` check lets a
// 500 error body flow into state. Scoped to the files swept; other
// files are not yet covered.
const LITERAL_SWEEP_FILES = [
  "src/app/(dashboard)/dashboards/page.tsx",
  "src/components/dashboard/sidebar-view.tsx",
  "src/components/sync-freshness-bar.tsx",
];
const LITERAL_FALLBACK_SETTER_RE =
  /\bset[A-Za-z0-9_]*\(\s*(?:0|-?\d+(?:\.\d+)?|""|''|null|undefined|\[\s*\]|\{\s*\})\s*\)/;

export function findLiteralFallbackSites(src: string, rel: string): Violation[] {
  const out: Violation[] = [];
  const allowed = (idx: number) => {
    const fetchStart = Math.max(src.lastIndexOf("fetch(", idx), src.lastIndexOf("fetchJson", idx));
    const nearby = src.slice(fetchStart >= 0 ? fetchStart : Math.max(0, idx - 80), idx + 160);
    return ALLOWLIST.some((a) => a.file === rel && nearby.includes(a.reason));
  };
  const catchRe = /\.catch\(/g;
  let m: RegExpExecArray | null;
  while ((m = catchRe.exec(src)) !== null) {
    const arg = catchArgument(src, m.index + ".catch".length);
    const body = stripComments(arg);
    if (ERROR_SIGNAL_RE.test(body) || !LITERAL_FALLBACK_SETTER_RE.test(body)) continue;
    if (allowed(m.index)) continue;
    out.push({ file: rel, line: lineOf(src, m.index), context: "catch sets a literal fallback with no error state" });
  }
  const jsonRe = /\.then\(\s*\(?\s*(\w+)\s*\)?\s*=>\s*\1\.json\(\)\s*\)/g;
  while ((m = jsonRe.exec(src)) !== null) {
    const fetchStart = src.lastIndexOf("fetch(", m.index);
    const chain = fetchStart >= 0 ? src.slice(fetchStart, m.index) : "";
    if (/\.ok\b/.test(chain) || allowed(m.index)) continue;
    out.push({ file: rel, line: lineOf(src, m.index), context: ".then(r => r.json()) with no r.ok check" });
  }
  return out;
}

describe("Literal-fallback swallow guard", () => {
  it("flags a catch that sets a literal fallback and a json() read with no ok check", () => {
    const bad = [
      'fetch("/x").then((r) => r.json()).then((d) => setValue(d.v)).catch(() => { if (!c) setValue(0); })',
    ].join("\n");
    const hits = findLiteralFallbackSites(bad, "x.tsx");
    expect(hits.map((h) => h.context)).toEqual([
      "catch sets a literal fallback with no error state",
      ".then(r => r.json()) with no r.ok check",
    ]);
  });

  it("accepts an error-state catch and an ok-checked json read", () => {
    const good = 'fetch("/x").then((r) => { if (!r.ok) throw new Error("e"); return r.json(); }).catch((e) => setError(e.message))';
    expect(findLiteralFallbackSites(good, "x.tsx")).toEqual([]);
  });

  it("finds none in the files", () => {
    const hits = LITERAL_SWEEP_FILES.flatMap((rel) =>
      findLiteralFallbackSites(fs.readFileSync(path.join(process.cwd(), rel), "utf8"), rel)
    );
    expect(hits.map((h) => `${h.file}:${h.line} ${h.context}`)).toEqual([]);
  });
});
