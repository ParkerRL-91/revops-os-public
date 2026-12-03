/**
 * Browser-side helpers for the guided metrics guide: saving an
 * inline mapping answer through the existing settings and field-mapping
 * routes, and adding a saved metric to a dashboard through the existing
 * dashboards route. The pure parts are exported for tests.
 */
import { PARAMS, type PersistTarget } from "./params";
import type { GuidedWidgetSpec } from "./build";
import type { ParamId } from "./types";

export interface FieldMappingRow {
  modelField: string;
  crmObjectType: string;
  crmPropertyName: string;
  transformExpression?: string | null;
}

/** The explicit mapping list with one model field set (the PUT replaces the whole list, so every other row is kept). */
export function upsertFieldMapping(existing: FieldMappingRow[], modelField: string, objectType: string, property: string): FieldMappingRow[] {
  const kept = existing
    .filter((m) => m.modelField !== modelField)
    .map((m) => ({ modelField: m.modelField, crmObjectType: m.crmObjectType, crmPropertyName: m.crmPropertyName, transformExpression: m.transformExpression ?? undefined }));
  return [...kept, { modelField, crmObjectType: objectType, crmPropertyName: property }];
}

export type PersistPlan =
  | { save: false; reason: string }
  | { save: true; target: PersistTarget; label: string };

/** Whether this role can save an answer to the org's settings, and where it would go. */
export function persistPlan(param: ParamId, role: string | null | undefined): PersistPlan {
  const target = PARAMS[param].persist;
  if (!target) return { save: false, reason: "This answer is saved with the report." };
  if (target.kind === "field_mapping") {
    if (role === "admin" || role === "manager") return { save: true, target, label: "We will save this in Forecast field mapping so other reports use it." };
    return { save: false, reason: "Only managers and admins can change field mappings, so this answer is used for this report only." };
  }
  if (role === "admin") {
    return {
      save: true,
      target,
      label: target.kind === "default_pipeline" ? "We will save this as your default pipeline in Settings." : "We will save the first value as your renewal deal type in Settings.",
    };
  }
  return { save: false, reason: "Only admins can change this setting, so this answer is used for this report only." };
}

/** Save one inline answer through the route that owns that setting. Throws with a readable message on failure. */
export async function persistAnswer(param: ParamId, value: string, role: string | null | undefined): Promise<PersistPlan> {
  const plan = persistPlan(param, role);
  if (!plan.save || !value || value === "all") return plan;
  const target = plan.target;
  if (target.kind === "field_mapping") {
    const current = await jsonOrThrow<{ mappings?: FieldMappingRow[] }>(await fetch("/api/forecast/field-mappings"), "Could not read your field mappings");
    const mappings = upsertFieldMapping(current.mappings ?? [], target.modelField, "deals", value);
    await jsonOrThrow(
      await fetch("/api/forecast/field-mappings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mappings }) }),
      "Could not save the field mapping"
    );
  } else if (target.kind === "default_pipeline") {
    await jsonOrThrow(
      await fetch("/api/settings/section/orgSettings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ defaultPipeline: value }) }),
      "Could not save the default pipeline"
    );
  } else {
    const first = value.split(",").map((v) => v.trim()).filter(Boolean)[0];
    if (first) {
      await jsonOrThrow(
        await fetch("/api/settings/section/bookingsConfig", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ renewalDealTypeValue: first }) }),
        "Could not save the renewal deal type"
      );
    }
  }
  return plan;
}

/** The JSON body of a response, or an Error carrying the route's message (never an empty success on a failed call). */
export async function jsonOrThrow<T = unknown>(res: Response, fallback: string): Promise<T> {
  const text = await res.text();
  let body: Record<string, unknown> | null = null;
  try {
    body = text ? (JSON.parse(text) as Record<string, unknown>) : null;
  } catch {
    body = null;
  }
  if (!res.ok) throw new Error(String(body?.error ?? body?.message ?? `${fallback} (${res.status})`));
  if (body === null) throw new Error(`${fallback}: the server sent no data`);
  return body as T;
}

export interface DashboardWidgetLike {
  id: string;
  type: string;
  title: string;
  row?: number;
  height?: number;
  [key: string]: unknown;
}

/** A dataset widget for a saved guided metric, placed below the dashboard's existing widgets. */
export function dashboardWidgetFor(spec: GuidedWidgetSpec, datasetId: string, title: string, existing: DashboardWidgetLike[], id: string): DashboardWidgetLike {
  const bottom = existing.reduce((max, w) => {
    const row = typeof w.row === "number" && Number.isFinite(w.row) ? w.row : 0;
    const height = typeof w.height === "number" && Number.isFinite(w.height) ? w.height : 4;
    return Math.max(max, row + height);
  }, 0);
  const small = spec.type === "metric_card";
  return {
    id,
    type: spec.type,
    title,
    dataSource: "dataset",
    datasetId,
    ...(spec.xField ? { xField: spec.xField } : {}),
    ...(spec.yField ? { yField: spec.yField } : {}),
    dataAggregation: "sum",
    ...(spec.dateGranularity ? { dateGranularity: spec.dateGranularity } : {}),
    ...(spec.formatting && Object.keys(spec.formatting).length > 0 ? { formatting: spec.formatting } : {}),
    col: 0,
    row: bottom,
    width: small ? 3 : 6,
    height: small ? 2 : 4,
  };
}

/** Append the widget to a dashboard (an existing one, or a new one created first) through /api/dashboards. */
export async function addWidgetToDashboard(opts: {
  dashboardId: string | null;
  newDashboardName?: string;
  spec: GuidedWidgetSpec;
  datasetId: string;
  title: string;
}): Promise<{ dashboardId: string }> {
  let dashboard: { id: string; config?: { widgets?: DashboardWidgetLike[] } };
  if (opts.dashboardId) {
    const got = await jsonOrThrow<{ dashboard: typeof dashboard }>(await fetch(`/api/dashboards/${opts.dashboardId}`), "Could not open the dashboard");
    dashboard = got.dashboard;
  } else {
    const created = await jsonOrThrow<{ dashboard: typeof dashboard }>(
      await fetch("/api/dashboards", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: opts.newDashboardName?.trim() || "My guided metrics", description: "Created from Guided metrics.", config: { widgets: [] } }),
      }),
      "Could not create the dashboard"
    );
    dashboard = created.dashboard;
  }
  const config = dashboard.config ?? {};
  const widgets = config.widgets ?? [];
  const widget = dashboardWidgetFor(opts.spec, opts.datasetId, opts.title, widgets, crypto.randomUUID());
  await jsonOrThrow(
    await fetch(`/api/dashboards/${dashboard.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config: { ...config, widgets: [...widgets, widget] } }),
    }),
    "Could not add the widget"
  );
  return { dashboardId: dashboard.id };
}
