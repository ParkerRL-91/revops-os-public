import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { deriveLookalikeProfile } from "@/lib/gtm/plays/seed";
import { withModule } from "@/lib/modules/guards";

// ---------------------------------------------------------------------------
// POST /api/gtm/plays/derive — a targeting profile derived from won deals.
//
// Reads only the HubSpot mirror. No provider is called, no credit is spent,
// nothing is saved: this is the preview a human edits before a play exists at
// all, which is why it is open to every role.
// ---------------------------------------------------------------------------

export const MAX_SEED_DEALS = 50;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

// audit-exempt: read-only computation — derives a lookalike profile from synced deals and writes nothing
export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Expected a JSON body" }, { status: 400 });
  }
  if (!isObject(body) || !Array.isArray(body.dealIds)) {
    return NextResponse.json({ error: "Expected dealIds to be an array" }, { status: 400 });
  }

  const dealIds = body.dealIds.filter((id): id is string => typeof id === "string" && id.trim() !== "");
  if (dealIds.length > MAX_SEED_DEALS) {
    // Not a correctness limit but an honesty one: a profile derived from hundreds of deals is
    // the average of a whole book, which is not a lookalike of anything in particular.
    return NextResponse.json(
      { error: `A profile is derived from at most ${MAX_SEED_DEALS} seed deals.` },
      { status: 400 }
    );
  }

  const threshold =
    typeof body.threshold === "number" && body.threshold > 0 && body.threshold <= 1
      ? body.threshold
      : undefined;

  try {
    return NextResponse.json(await deriveLookalikeProfile(ctx.orgId, dealIds, { threshold }));
  } catch (e) {
    console.error(`[gtm] Failed to derive a profile for org=${ctx.orgId}:`, e);
    return NextResponse.json({ error: "Failed to derive a profile from those deals" }, { status: 500 });
  }
}
