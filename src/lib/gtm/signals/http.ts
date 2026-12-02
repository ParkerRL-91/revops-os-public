import { NextResponse } from "next/server";
import { SignalError } from "./service";
import { RoutingError } from "./assign";
import { RoutingSettingsError } from "./routing";

export function signalErrorResponse(e: unknown, what: string, orgId: string): NextResponse {
  if (e instanceof SignalError || e instanceof RoutingError) return NextResponse.json({ error: e.message }, { status: e.status });
  if (e instanceof RoutingSettingsError) return NextResponse.json({ error: e.message }, { status: 400 });
  console.error(`[gtm] ${what} failed for org=${orgId}:`, e instanceof Error ? e.message : e);
  return NextResponse.json({ error: `Failed to ${what}` }, { status: 500 });
}
