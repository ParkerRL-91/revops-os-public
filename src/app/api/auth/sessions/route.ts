import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { readJson } from "@/lib/api/read-json";

/**
 * GET /api/auth/sessions — List active sessions for current user
 * In production, this would query a sessions table.
 * For now, returns current session info from the JWT.
 */
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  // Current session (from JWT — full session management requires a sessions table)
  const sessions = [
    {
      id: "current",
      userId: ctx.userId,
      current: true,
      lastActive: new Date().toISOString(),
      createdAt: new Date().toISOString(),
    },
  ];

  return NextResponse.json({ sessions });
}

/**
 * DELETE /api/auth/sessions — Terminate a session
 * Body: { sessionId: string }
 */
// audit-exempt: DELETE is a stub — no server-side session store exists yet, nothing is mutated
export async function DELETE(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  if (!body.sessionId) {
    return NextResponse.json({ error: "sessionId is required" }, { status: 400 });
  }

  // In production, this would invalidate the session token
  // For now, acknowledge the termination request
  return NextResponse.json({ success: true, message: "Session termination requires server-side session store" });
}
