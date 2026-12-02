import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { getOrgConfigSection } from "@/lib/config/registry";
import { writeValidatedConfigSection } from "@/lib/config/write-section";
import { getEffectiveContractedNrr } from "@/lib/forecast/policy";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import type { TenantContext } from "@/types";

/**
 * GET /api/forecast/contracted-nrr
 *
 * Returns the org's effective default contracted NRR multiplier (e.g. 1.05 =
 * 105%) — org-scoped (see
 * src/lib/forecast/policy.ts's getEffectiveContractedNrr), falling back to
 * the legacy global `app_config.contracted_nrr` row when no org default is
 * set, then to 1.0. Does not resolve a per-scenario override — that lives on
 * `forecast_scenarios.contractedNrr` and is applied by the orchestrator.
 */
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const nrr = await getEffectiveContractedNrr(ctx.orgId, null);
  return NextResponse.json({ nrr });
}

/**
 * PUT /api/forecast/contracted-nrr
 * Body: { nrr: number }  (e.g. 1.05 for 105%)
 *
 * Writes the org's default to `orgConfig.forecast.contractedNrr` (org-scoped)
 * via the shared validated-write path — validation,
 * revision history, and audit all come from `writeValidatedConfigSection`.
 * The legacy global `app_config.contracted_nrr` row is left untouched (it
 * remains in the read fallback for orgs that never set an org-scoped value).
 */
export async function PUT(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const nrr = parseFloat((body as { nrr?: unknown })?.nrr as string);
  if (isNaN(nrr) || nrr < 0 || nrr > 5) {
    return NextResponse.json(
      { error: "NRR must be a number between 0 and 5" },
      { status: 400 }
    );
  }

  const before = await getOrgConfigSection(ctx.orgId, "forecast");

  const result = await writeValidatedConfigSection({
    ctx: ctx as TenantContext,
    key: "forecast",
    partial: { contractedNrr: nrr },
    request,
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: "Validation failed", fieldErrors: result.fieldErrors },
      { status: 400 }
    );
  }

  // Preserves the pre-existing FORECAST_CONTRACTED_NRR_UPDATE audit action
  // (dashboards/queries may already filter on it) alongside the generic
  // settings.update audit row that writeValidatedConfigSection already wrote.
  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS.FORECAST_CONTRACTED_NRR_UPDATE,
    entityType: "forecast_config",
    entityId: "contracted_nrr",
    changes: { nrr: { before: before.contractedNrr ?? 1.0, after: nrr } },
    request,
  });

  return NextResponse.json({ nrr });
}
