import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { AUDIT_ACTIONS, logAuditEvent } from "@/lib/audit";
import { getRoutingSettings, ownerDirectory, saveRoutingSettings } from "@/lib/gtm/signals/assign";
import { DEADLINE_KEYS, deadlineDaysFor } from "@/lib/gtm/signals/routing";
import { signalErrorResponse } from "@/lib/gtm/signals/http";
import { withModule } from "@/lib/modules/guards";

async function view(orgId: string) {
  const [s, directory] = await Promise.all([getRoutingSettings(orgId), ownerDirectory(orgId)]);
  return {
    timezone: s.timezone,
    poolOwnerIds: s.poolOwnerIds,
    emailOffOwnerIds: s.emailOffOwnerIds,
    deadlineDays: s.deadlineDays,
    /** Effective deadline per signal type, defaults included, so the form shows real values. */
    effectiveDeadlines: Object.fromEntries(DEADLINE_KEYS.map((k) => [k, deadlineDaysFor(k, s)])),
    owners: [...directory.values()].map((o) => ({ id: o.id, name: o.name, hasEmail: Boolean(o.email) })).sort((a, b) => a.name.localeCompare(b.name)),
  };
}

// GET /api/gtm/routing — signal routing settings (every role may read).
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  try {
    return NextResponse.json(await view(ctx.orgId));
  } catch (e) {
    return signalErrorResponse(e, "load routing settings", ctx.orgId);
  }
}

// PUT /api/gtm/routing { timezone, deadlineDays, poolOwnerIds, emailOffOwnerIds } — admin only, audited.
export async function PUT(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  if (ctx.role !== "admin") return NextResponse.json({ error: "Only an admin can change signal routing" }, { status: 403 });
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return NextResponse.json({ error: "Send the routing settings as JSON" }, { status: 400 });
  try {
    const before = await getRoutingSettings(ctx.orgId);
    const after = await saveRoutingSettings(ctx.orgId, ctx.userId, body);
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.GTM_ROUTING_UPDATE,
      entityType: "gtm_routing",
      entityId: ctx.orgId,
      changes: {
        timezone: { before: before.timezone, after: after.timezone },
        deadlineDays: { before: before.deadlineDays, after: after.deadlineDays },
        poolOwnerIds: { before: before.poolOwnerIds, after: after.poolOwnerIds },
        emailOffOwnerIds: { before: before.emailOffOwnerIds, after: after.emailOffOwnerIds },
      },
      request,
    });
    return NextResponse.json(await view(ctx.orgId));
  } catch (e) {
    return signalErrorResponse(e, "save routing settings", ctx.orgId);
  }
}
