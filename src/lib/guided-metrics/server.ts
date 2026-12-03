/**
 * Server side of guided metrics: readiness for an org, previews,
 * and saving a guided metric as a recipe (the dataset dashboards bind to) plus,
 * optionally, a report with sourceType "guided_metric".
 *
 * The config is always rebuilt here from the template id and the answers: a
 * client never sends SQL or a recipe config. Every query runs through
 * parseRecipeConfig and executeRecipeQuery, like every other recipe path.
 */
import { and, eq } from "drizzle-orm";
import { client, db, schema } from "@/lib/db";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import { buildRecipeQuery, describeRecipeSqlError } from "@/lib/recipes/engine";
import { executeRecipeQuery } from "@/lib/recipes/execute";
import { parseRecipeConfig } from "@/lib/recipes/config-schema";
import { deriveRecipeRowLimit, upsertRecipeResult } from "@/lib/recipes/results-store";
import { startRecipeRun } from "@/lib/recipes/run-lifecycle";
import { getScopedFieldVisibility, hiddenFieldsForRole } from "@/lib/auth/apply-field-visibility";
import type { RecipeConfig, UserRole } from "@/types";
import { CATALOG_VERSION, getTemplate } from "./catalog";
import { buildGuidedMetric, type BuiltMetric } from "./build";
import { checkReadiness } from "./readiness";
import { loadReadinessContext } from "./load-context";
import type { Answers, MetricReadiness, ReadinessContext } from "./types";

export const PREVIEW_ROW_LIMIT = 200;

export class GuidedMetricError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly details: Record<string, unknown> = {}
  ) {
    super(message);
  }
}

/** The org's readiness context with fields hidden from this role removed (field-level RBAC). */
export async function loadContextForRole(orgId: string, role: UserRole | string): Promise<ReadinessContext> {
  const ctx = await loadReadinessContext(client, orgId);
  for (const object of ["deals", "contacts", "companies"]) {
    const visibility = await getScopedFieldVisibility(orgId, object);
    const hidden = hiddenFieldsForRole(visibility, role as UserRole);
    if (hidden.size === 0) continue;
    for (const field of hidden) {
      if (ctx.populated[object]) delete ctx.populated[object]![field];
      delete ctx.values[`${object}.${field}`];
    }
    ctx.properties[object] = (ctx.properties[object] ?? []).filter((p) => !hidden.has(p.name));
  }
  return ctx;
}

/** Only the answer keys the guide uses, as trimmed text. */
export function sanitizeAnswers(input: unknown): Answers {
  const out: Answers = {};
  if (!input || typeof input !== "object" || Array.isArray(input)) return out;
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (!/^[a-zA-Z]{1,40}$/.test(k)) continue;
    if (v === null || v === undefined) continue;
    const text = String(v).trim();
    if (text.length > 2000) continue;
    (out as Record<string, string>)[k] = text;
  }
  return out;
}

/** Build a metric that is ready to run, or throw a GuidedMetricError the route turns into a 4xx. */
export function buildReadyMetric(
  templateId: string,
  answers: Answers,
  ctx: ReadinessContext
): { metric: BuiltMetric; readiness: MetricReadiness; config: RecipeConfig } {
  const template = getTemplate(templateId);
  if (!template) throw new GuidedMetricError(`Unknown metric "${templateId}"`, 404);
  const readiness = checkReadiness(template, ctx, answers);
  if (readiness.status === "unavailable") {
    throw new GuidedMetricError(readiness.reasons[0] ?? "This metric cannot run on your data yet.", 422, {
      code: "unavailable",
      reasons: readiness.reasons,
      fix: readiness.fix,
    });
  }
  if (readiness.status === "needs_answer") {
    throw new GuidedMetricError("Answer the remaining questions first.", 422, { code: "needs_answer", pending: readiness.pendingParams });
  }
  const breakdown = readiness.suggested.breakdown;
  const breakdownState = breakdown ? readiness.breakdowns[breakdown as keyof typeof readiness.breakdowns] : undefined;
  if (breakdownState && !breakdownState.available) {
    throw new GuidedMetricError(breakdownState.reason ?? "This breakdown is not available.", 422, {
      code: breakdownState.needs ? "needs_answer" : "unavailable",
      pending: breakdownState.needs ? [breakdownState.needs] : [],
    });
  }
  let metric: BuiltMetric;
  try {
    metric = buildGuidedMetric(template, answers, ctx);
  } catch (e) {
    throw new GuidedMetricError(e instanceof Error ? e.message : "Could not build this metric.", 422, { code: "build_failed" });
  }
  const parsed = parseRecipeConfig(metric.config);
  if (!parsed.ok) {
    throw new GuidedMetricError("This metric produced an invalid query.", 500, { code: "invalid_config", errors: parsed.errors });
  }
  return { metric, readiness, config: parsed.config };
}

async function runConfig(config: RecipeConfig, orgId: string): Promise<Record<string, unknown>[]> {
  const built = buildRecipeQuery(config, orgId);
  try {
    return await executeRecipeQuery(client, built, orgId);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    throw new GuidedMetricError(describeRecipeSqlError(msg, { sqlMode: false, baseObject: config.baseObject }), 500, { code: "query_failed" });
  }
}

export async function previewGuidedMetric(orgId: string, role: string, templateId: string, answers: Answers) {
  const ctx = await loadContextForRole(orgId, role);
  const { metric, readiness, config } = buildReadyMetric(templateId, answers, ctx);
  const rows = await runConfig({ ...config, limit: PREVIEW_ROW_LIMIT }, orgId);
  return {
    title: metric.title,
    description: metric.description,
    definition: metric.definition,
    columns: metric.columns,
    primary: metric.primary,
    visualization: metric.visualization,
    additive: metric.additive,
    answers: metric.answers,
    warnings: readiness.warnings,
    rows,
    truncated: rows.length >= PREVIEW_ROW_LIMIT,
  };
}

/** What a saved guided report keeps in reports.chart_config.guided. */
export interface GuidedReportState {
  templateId: string;
  catalogVersion: number;
  answers: Answers;
  columns: BuiltMetric["columns"];
  primary: string;
  visualization: BuiltMetric["visualization"];
  widget: BuiltMetric["widget"];
  definition: string[];
  additive: boolean;
}

export interface SaveGuidedMetricInput {
  orgId: string;
  userId: string;
  role: string;
  templateId: string;
  answers: Answers;
  name?: string;
  createReport: boolean;
  /** Update this guided report (and its recipe) instead of creating new ones. */
  reportId?: string;
  request?: Request;
}

export interface SaveGuidedMetricResult {
  recipeId: string;
  reportId: string | null;
  datasetId: string | null;
  title: string;
  widget: BuiltMetric["widget"];
  rowCount: number | null;
  runError: string | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function saveGuidedMetric(input: SaveGuidedMetricInput): Promise<SaveGuidedMetricResult> {
  const ctx = await loadContextForRole(input.orgId, input.role);
  const { metric, config } = buildReadyMetric(input.templateId, input.answers, ctx);
  const name = (input.name?.trim() || metric.title).slice(0, 255);
  const state: GuidedReportState = {
    templateId: metric.templateId,
    catalogVersion: CATALOG_VERSION,
    answers: metric.answers,
    columns: metric.columns,
    primary: metric.primary,
    visualization: metric.visualization,
    widget: metric.widget,
    definition: metric.definition,
    additive: metric.additive,
  };
  const displayMode = metric.visualization === "table" || metric.visualization === "number" ? "table" : "both";

  let recipeId: string;
  let reportId: string | null = null;

  if (input.reportId) {
    if (!UUID_RE.test(input.reportId)) throw new GuidedMetricError("Report not found", 404);
    const [report] = await db
      .select()
      .from(schema.reports)
      .where(and(eq(schema.reports.id, input.reportId), eq(schema.reports.orgId, input.orgId)))
      .limit(1);
    if (!report || report.sourceType !== "guided_metric" || !report.recipeId) {
      throw new GuidedMetricError("Guided report not found", 404);
    }
    const before = (report.chartConfig as { guided?: GuidedReportState } | null)?.guided ?? null;
    const [recipe] = await db
      .update(schema.recipes)
      .set({ name, description: metric.description, config, updatedAt: new Date() })
      .where(and(eq(schema.recipes.id, report.recipeId), eq(schema.recipes.orgId, input.orgId)))
      .returning({ id: schema.recipes.id });
    if (!recipe) throw new GuidedMetricError("The report's recipe was not found in this organization", 404);
    recipeId = recipe.id;
    await db
      .update(schema.reports)
      .set({
        name,
        description: metric.description,
        columns: metric.columns,
        chartConfig: { guided: state },
        displayMode,
        updatedAt: new Date(),
      })
      .where(and(eq(schema.reports.id, report.id), eq(schema.reports.orgId, input.orgId)));
    reportId = report.id;
    await logAuditEvent({
      orgId: input.orgId,
      userId: input.userId,
      action: AUDIT_ACTIONS.REPORT_UPDATE,
      entityType: "report",
      entityId: report.id,
      changes: { guided: { before: before ? { templateId: before.templateId, answers: before.answers } : null, after: { templateId: state.templateId, answers: state.answers } }, name: { before: report.name, after: name } },
      request: input.request,
    });
    await logAuditEvent({
      orgId: input.orgId,
      userId: input.userId,
      action: AUDIT_ACTIONS.RECIPE_UPDATE,
      entityType: "recipe",
      entityId: recipeId,
      changes: { config: { before: undefined, after: { source: "guided_metric", templateId: state.templateId } } },
      request: input.request,
    });
  } else {
    const [recipe] = await db
      .insert(schema.recipes)
      .values({
        orgId: input.orgId,
        name,
        description: metric.description,
        config,
        tags: ["guided-metric"],
        createdBy: input.userId,
      })
      .returning({ id: schema.recipes.id });
    recipeId = recipe.id;
    await logAuditEvent({
      orgId: input.orgId,
      userId: input.userId,
      action: AUDIT_ACTIONS.RECIPE_CREATE,
      entityType: "recipe",
      entityId: recipeId,
      changes: { recipe: { before: null, after: { name, source: "guided_metric", templateId: state.templateId } } },
      request: input.request,
    });
    if (input.createReport) {
      const [report] = await db
        .insert(schema.reports)
        .values({
          orgId: input.orgId,
          name,
          description: metric.description,
          sourceType: "guided_metric",
          recipeId,
          columns: metric.columns,
          chartConfig: { guided: state },
          displayMode,
          createdBy: input.userId,
        })
        .returning({ id: schema.reports.id });
      reportId = report.id;
      await logAuditEvent({
        orgId: input.orgId,
        userId: input.userId,
        action: AUDIT_ACTIONS.REPORT_CREATE,
        entityType: "report",
        entityId: reportId,
        changes: { report: { before: null, after: { name, sourceType: "guided_metric", templateId: state.templateId, answers: state.answers } } },
        request: input.request,
      });
    }
  }

  // Run once so the dataset exists for dashboard widgets.
  const { datasetId, rowCount, runError } = await runAndStore(recipeId, input.orgId, config);
  return { recipeId, reportId, datasetId, title: name, widget: metric.widget, rowCount, runError };
}

/** One recipe run through the standard lifecycle: startRecipeRun, executeRecipeQuery, upsertRecipeResult. */
async function runAndStore(
  recipeId: string,
  orgId: string,
  config: RecipeConfig
): Promise<{ datasetId: string | null; rowCount: number | null; runError: string | null }> {
  const started = await startRecipeRun({ recipeId, orgId });
  if ("conflict" in started) return { datasetId: null, rowCount: null, runError: "This recipe is already running." };
  const { run } = started;
  const t0 = Date.now();
  try {
    const parsed = parseRecipeConfig(config);
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const rows = await executeRecipeQuery(client, buildRecipeQuery(parsed.config, orgId), orgId);
    const truncated = rows.length >= deriveRecipeRowLimit(parsed.config);
    const durationMs = Date.now() - t0;
    await db
      .update(schema.recipeRuns)
      .set({ status: "success", rowCount: rows.length, truncated, durationMs, completedAt: new Date() })
      .where(eq(schema.recipeRuns.id, run.id));
    const result = await upsertRecipeResult({ recipeId, orgId, data: rows, rowCount: rows.length, truncated, executedAt: run.startedAt });
    await db
      .update(schema.recipes)
      .set({ lastRunAt: new Date(), lastRunStatus: "success", lastRunDurationMs: durationMs, lastRunError: null, updatedAt: new Date() })
      .where(eq(schema.recipes.id, recipeId));
    return { datasetId: result.id, rowCount: rows.length, runError: null };
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    const message = describeRecipeSqlError(raw, { sqlMode: false, baseObject: config.baseObject });
    await db
      .update(schema.recipeRuns)
      .set({ status: "error", error: message, durationMs: Date.now() - t0, completedAt: new Date() })
      .where(eq(schema.recipeRuns.id, run.id));
    await db
      .update(schema.recipes)
      .set({ lastRunAt: new Date(), lastRunStatus: "error", lastRunError: message, updatedAt: new Date() })
      .where(eq(schema.recipes.id, recipeId));
    return { datasetId: null, rowCount: null, runError: message };
  }
}
