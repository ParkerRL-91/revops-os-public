import { NextResponse } from "next/server";

/**
 * GET /api/health/ready
 *
 * Lightweight readiness probe. Returns 200 if the process is up.
 * No dependency checks — this is for Kubernetes/container readiness probes.
 */
export async function GET() {
  return NextResponse.json({ status: "ready" });
}
