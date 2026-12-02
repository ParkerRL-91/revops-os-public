import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { listEngagementProviders } from "@/lib/integrations/engagement";

/**
 * GET /api/integrations/engagement
 *
 * Lists available engagement tool integrations and their status.
 */
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const providers = listEngagementProviders();

  // All providers are currently in "coming soon" state
  const integrations = providers.map((p) => ({
    type: p.type,
    displayName: p.displayName,
    description: p.description,
    status: "coming_soon" as const,
    connected: false,
  }));

  return NextResponse.json({ integrations });
}
