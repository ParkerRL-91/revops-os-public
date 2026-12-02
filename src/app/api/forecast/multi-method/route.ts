import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { getOrgConfigSection } from "@/lib/config/registry";
import { runMultiMethodForecast } from "@/lib/forecast/methods";

// GET /api/forecast/multi-method — return forecast from multiple methods
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const forecastConfig = await getOrgConfigSection(ctx.orgId, "forecast");
  const result = await runMultiMethodForecast(ctx.orgId, forecastConfig.multiMethod);

  return NextResponse.json(result);
}
