import { NextResponse } from "next/server";
import { ListError } from "./service";

/** Maps list errors to their status; anything else is logged and returned as a generic 500. */
export function listErrorResponse(e: unknown, what: string, orgId: string): NextResponse {
  if (e instanceof ListError) return NextResponse.json({ error: e.message }, { status: e.status });
  console.error(`[gtm] ${what} failed for org=${orgId}:`, e instanceof Error ? e.message : e);
  return NextResponse.json({ error: `Failed to ${what}` }, { status: 500 });
}

export const canEditLists = (role: string) => role === "admin" || role === "manager";
