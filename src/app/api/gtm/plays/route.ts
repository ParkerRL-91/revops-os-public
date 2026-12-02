import { NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import { withTenant } from "@/lib/auth/with-tenant";
import { db } from "@/lib/db";
import { AUDIT_ACTIONS, logAuditEvent } from "@/lib/audit";
import { gtmPlays } from "@/lib/db/gtm-schema";
import { parsePlayConfig } from "@/lib/gtm/plays/config";
import { withModule } from "@/lib/modules/guards";

// ---------------------------------------------------------------------------
// GET  /api/gtm/plays — the caller org's plays (every role).
// POST /api/gtm/plays — create one. Admin and manager only: a play decides who
//                       gets contacted and what gets spent, which is not a
//                       viewer's call to make.
//
// Creating a play costs nothing and contacts nobody. It is a saved intention;
// everything billable happens later, behind a human confirmation on a run.
// ---------------------------------------------------------------------------

export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;

  try {
    const plays = await db
      .select({
        id: gtmPlays.id,
        name: gtmPlays.name,
        description: gtmPlays.description,
        provider: gtmPlays.provider,
        config: gtmPlays.config,
        lawfulBasisNote: gtmPlays.lawfulBasisNote,
        scheduleEnabled: gtmPlays.scheduleEnabled,
        lastRunAt: gtmPlays.lastRunAt,
        lastRunStatus: gtmPlays.lastRunStatus,
        createdAt: gtmPlays.createdAt,
      })
      .from(gtmPlays)
      .where(eq(gtmPlays.orgId, ctx.orgId))
      .orderBy(desc(gtmPlays.createdAt));
    return NextResponse.json({ plays });
  } catch (e) {
    console.error(`[gtm] Failed to list plays for org=${ctx.orgId}:`, e);
    return NextResponse.json({ error: "Failed to load plays" }, { status: 500 });
  }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  if (ctx.role === "viewer") {
    return NextResponse.json({ error: "Only an admin or manager can create a play" }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Expected a JSON body" }, { status: 400 });
  }
  if (!isObject(body)) return NextResponse.json({ error: "Expected a JSON object" }, { status: 400 });

  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name) return NextResponse.json({ error: "A play needs a name" }, { status: 400 });
  if (!isObject(body.config)) {
    return NextResponse.json({ error: "A play needs a config object" }, { status: 400 });
  }

  try {
    const [play] = await db
      .insert(gtmPlays)
      .values({
        orgId: ctx.orgId,
        name: name.slice(0, 255),
        description: typeof body.description === "string" ? body.description : null,
        provider: typeof body.provider === "string" && body.provider.trim() ? body.provider.trim() : "apollo",
        // Normalized on the way in, so the column holds one shape rather than whatever the
        // caller happened to send. A run that misreads a play's suppression policy prospects a
        // customer, and the parser's defaults are the ones that do not.
        config: parsePlayConfig(body.config),
        lawfulBasisNote: typeof body.lawfulBasisNote === "string" ? body.lawfulBasisNote : null,
        createdBy: ctx.userId,
      })
      .returning({ id: gtmPlays.id, name: gtmPlays.name });
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.GTM_PLAY_CREATE,
      entityType: "gtm_play",
      entityId: play.id,
      changes: { play: { before: null, after: { name: play.name } } },
      request,
    });
    return NextResponse.json({ play }, { status: 201 });
  } catch (e) {
    console.error(`[gtm] Failed to create a play for org=${ctx.orgId}:`, e);
    return NextResponse.json({ error: "Failed to create the play" }, { status: 500 });
  }
}
