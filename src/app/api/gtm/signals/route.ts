import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { listSignals, signalCounts, signalFilterOptions } from "@/lib/gtm/signals/service";
import { ownerDirectory } from "@/lib/gtm/signals/assign";
import { signalErrorResponse } from "@/lib/gtm/signals/http";
import { withModule } from "@/lib/modules/guards";

// GET /api/gtm/signals?type=&monitorId=&ownerId=&assignedTo=&status=&offset= — the signals inbox (every role).
// assignedTo is a HubSpot owner id, "unassigned", or "me" (the viewer's own HubSpot owner).
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  const q = new URL(request.url).searchParams;
  const viewerOwnerId = ctx.ownerHubspotId ?? null;
  const assignedParam = q.get("assignedTo");
  const assignedTo = assignedParam === "me" ? viewerOwnerId ?? "__none__" : assignedParam;
  try {
    const [page, options, counts, directory] = await Promise.all([
      listSignals(ctx.orgId, {
        type: q.get("type"),
        monitorId: q.get("monitorId"),
        ownerId: q.get("ownerId"),
        assignedTo,
        status: q.get("status"),
        offset: Number(q.get("offset") ?? 0) || 0,
      }),
      signalFilterOptions(ctx.orgId),
      signalCounts(ctx.orgId, viewerOwnerId),
      ownerDirectory(ctx.orgId),
    ]);
    const assignees = [...directory.values()].map((o) => ({ id: o.id, name: o.name, hasEmail: Boolean(o.email) })).sort((a, b) => a.name.localeCompare(b.name));
    return NextResponse.json({ ...page, options: { ...options, assignees }, counts, viewerOwnerId });
  } catch (e) {
    return signalErrorResponse(e, "load signals", ctx.orgId);
  }
}
