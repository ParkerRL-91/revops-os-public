import { NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import { withTenant } from "@/lib/auth/with-tenant";
import { db } from "@/lib/db";
import { gtmSources } from "@/lib/db/gtm-schema";
import { creditBalance } from "@/lib/gtm/credits";
import { unverifiedRates } from "@/lib/gtm/providers/apollo/costs";
import { connectApolloSource, disconnectApolloSource } from "@/lib/gtm/sources";
import { AUDIT_ACTIONS, logAuditEvent } from "@/lib/audit";
import { withModule } from "@/lib/modules/guards";

// ---------------------------------------------------------------------------
// GET /api/gtm/sources — configured providers, this period's credit position,
// and which of the cost rates are still our own reading rather than the
// provider's stated figure (every role).
//
// It returns NO credential, encrypted or otherwise. The page needs to know
// that a source exists and whether it verified; it never needs the key, and a
// key that is never sent cannot leak from a browser cache or a screenshot.
// ---------------------------------------------------------------------------

export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;

  try {
    const sources = await db
      .select({
        id: gtmSources.id,
        provider: gtmSources.provider,
        displayName: gtmSources.displayName,
        status: gtmSources.status,
        statusReason: gtmSources.statusReason,
        adapterVersion: gtmSources.adapterVersion,
        capabilitiesSnapshot: gtmSources.capabilitiesSnapshot,
        lastVerifiedAt: gtmSources.lastVerifiedAt,
        // credentials_encrypted is deliberately not selected.
      })
      .from(gtmSources)
      .where(eq(gtmSources.orgId, ctx.orgId))
      .orderBy(desc(gtmSources.createdAt));

    const balance = await creditBalance({ orgId: ctx.orgId, provider: "apollo" });

    return NextResponse.json({
      sources,
      balance,
      // Surfaced rather than buried: an estimate built on an assumed rate can be wrong by a
      // multiple, and the person deciding whether to trust it should be told which ones those are.
      assumedRates: unverifiedRates().map(({ key, rate }) => ({
        key,
        endpoint: rate.endpoint,
        min: rate.min,
        max: rate.max,
        note: rate.note,
      })),
    });
  } catch (e) {
    console.error(`[gtm] Failed to load sources for org=${ctx.orgId}:`, e);
    return NextResponse.json({ error: "Failed to load sources and credits" }, { status: 500 });
  }
}

// ---------------------------------------------------------------------------
// POST /api/gtm/sources — connect Apollo with { apiKey } (admin only).
// The key is verified against Apollo's free health endpoint, stored encrypted
// only if Apollo accepts it, and never echoed back, logged or audited.
// DELETE /api/gtm/sources — disconnect: removes the source and its stored key.
// ---------------------------------------------------------------------------

export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  if (ctx.role !== "admin") {
    return NextResponse.json({ error: "Only an admin can connect a data source" }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Expected a JSON body" }, { status: 400 });
  }
  const apiKey = typeof body === "object" && body !== null ? (body as { apiKey?: unknown }).apiKey : undefined;
  if (typeof apiKey !== "string" || !apiKey.trim()) {
    return NextResponse.json({ error: "Paste an Apollo API key" }, { status: 400 });
  }

  try {
    const result = await connectApolloSource(ctx.orgId, apiKey);
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.GTM_SOURCE_CONNECT,
      entityType: "gtm_source",
      entityId: "apollo",
      changes: { source: { before: null, after: { provider: "apollo", status: result.status } } },
      request,
    });
    return NextResponse.json(result);
  } catch (e) {
    console.error(`[gtm] Failed to connect Apollo for org=${ctx.orgId}:`, e instanceof Error ? e.message : "unknown error");
    return NextResponse.json({ error: "Failed to connect Apollo" }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  if (ctx.role !== "admin") {
    return NextResponse.json({ error: "Only an admin can disconnect a data source" }, { status: 403 });
  }
  try {
    const removed = await disconnectApolloSource(ctx.orgId);
    if (removed) {
      await logAuditEvent({
        orgId: ctx.orgId,
        userId: ctx.userId,
        action: AUDIT_ACTIONS.GTM_SOURCE_DISCONNECT,
        entityType: "gtm_source",
        entityId: "apollo",
        changes: { source: { before: { provider: "apollo" }, after: null } },
        request,
      });
    }
    return NextResponse.json({ removed });
  } catch (e) {
    console.error(`[gtm] Failed to disconnect Apollo for org=${ctx.orgId}:`, e instanceof Error ? e.message : "unknown error");
    return NextResponse.json({ error: "Failed to disconnect Apollo" }, { status: 500 });
  }
}
