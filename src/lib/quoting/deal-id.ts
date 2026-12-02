import { NextResponse } from "next/server";

// HubSpot deal ids are numeric. Letters, "_" and "-" are also allowed because the route suites and
// synced fixtures use ids like "d1"; none of them can leave a URL path segment.
const DEAL_ID = /^[A-Za-z0-9_-]{1,20}$/;

export function isValidDealId(id: unknown): id is string {
  return typeof id === "string" && DEAL_ID.test(id);
}

export function invalidDealId(): NextResponse {
  return NextResponse.json({ error: "dealId must be a HubSpot deal id" }, { status: 400 });
}
