import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { logAuditEvent } from "@/lib/audit";
import { getSettings, updateSettings } from "@/lib/quoting/content";
import { listEligibleApprovers, settingsConfigured, toSettingsResponse, validateSettingsInput } from "@/lib/quoting/settings";
import { errorResponse, loadQuotingCaller, readJsonObject, validationFailed } from "@/lib/quoting/route-support";

// GET|PUT /api/quoting/settings : approval thresholds, triggers and the approval chain (admins).
// The chain may only name this org's managers and admins. An absent accessMode leaves the mode alone.

export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "manage quoting settings");
  if (denied) return denied;
  try {
    const [settings, configured, approvers] = await Promise.all([
      getSettings(ctx.orgId),
      settingsConfigured(ctx.orgId),
      listEligibleApprovers(ctx.orgId),
    ]);
    return NextResponse.json({ settings: toSettingsResponse(settings, configured), approvers });
  } catch (err) {
    return errorResponse(err, "load the quoting settings");
  }
}

export async function PUT(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "manage quoting settings");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  const body = await readJsonObject(request);
  if (body instanceof NextResponse) return body;
  try {
    const approvers = await listEligibleApprovers(ctx.orgId);
    const result = validateSettingsInput(body, new Set(approvers.map((a) => a.id)));
    if (Object.keys(result.errors).length) return validationFailed(result.errors);
    const input = result.value!;
    const saved = await updateSettings(ctx.orgId, {
      approvalThresholdAmount: input.approvalThresholdAmount === null ? null : String(input.approvalThresholdAmount),
      requireApprovalOnOverride: input.requireApprovalOnOverride,
      requireApprovalAlways: input.requireApprovalAlways,
      staleApprovalHours: input.staleApprovalHours,
      styleLocked: input.styleLocked,
      approvalChain: input.chain,
      ...(input.accessMode !== undefined ? { accessMode: input.accessMode } : {}),
    });
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: caller.userId,
      action: "quoting.settings.update",
      entityType: "quoting_settings",
      entityId: ctx.orgId,
      changes: {
        requireApprovalAlways: { after: input.requireApprovalAlways },
        requireApprovalOnOverride: { after: input.requireApprovalOnOverride },
        hasThreshold: { after: input.approvalThresholdAmount !== null },
        chainSteps: { after: input.chain.length },
      },
      request,
    });
    return NextResponse.json({ settings: toSettingsResponse(saved, true), approvers });
  } catch (err) {
    return errorResponse(err, "save the quoting settings");
  }
}
