import { NextRequest, NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { processNLQuery } from "@/lib/nlq/engine";

/**
 * POST /api/nlq
 *
 * Natural Language Query endpoint
 * Accepts a plain-English question, translates it to SQL, validates,
 * executes, and returns structured results with interpretation.
 *
 * Body: { query: string, conversationHistory?: string[] }
 * Returns: { interpretation, filters, sql, results, rowCount, aiGenerated, error? }
 */
// audit-exempt: read-only NLQ — executes a validated SELECT-only query, mutates nothing
export async function POST(request: NextRequest) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  let body: { query?: string; conversationHistory?: string[] };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const query = body.query?.trim();
  if (!query) {
    return NextResponse.json({ error: "Query is required" }, { status: 400 });
  }

  if (query.length > 1000) {
    return NextResponse.json(
      { error: "Query too long (max 1000 characters)" },
      { status: 400 }
    );
  }

  // Validate conversation history
  const conversationHistory = Array.isArray(body.conversationHistory)
    ? body.conversationHistory.filter(
        (h): h is string => typeof h === "string"
      ).slice(0, 20) // max 20 history items
    : undefined;

  try {
    const result = await processNLQuery(
      ctx.orgId,
      query,
      conversationHistory
    );
    return NextResponse.json(result);
  } catch (e) {
    console.error("NLQ query failed:", e);
    return NextResponse.json({
      interpretation: "",
      filters: [],
      sql: "",
      results: [],
      rowCount: 0,
      aiGenerated: false,
      error: "Something went wrong processing your question. Please try again.",
    });
  }
}
