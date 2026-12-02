import { NextRequest, NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { executeNaturalLanguageQuery } from "@/lib/ai/query-translator";
import { readJson } from "@/lib/api/read-json";

/**
 * POST /api/ai/query
 *
 * Natural language data query. Translates user question into CRM query,
 * executes it, and returns a formatted answer.
 *
 * Body: { question: string }
 */
// audit-exempt: read-only NLQ — executes a validated SELECT-only query, mutates nothing
export async function POST(request: NextRequest) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const question = body.question?.trim();

  if (!question) {
    return NextResponse.json({ error: "Question is required" }, { status: 400 });
  }

  if (question.length > 500) {
    return NextResponse.json({ error: "Question too long (max 500 chars)" }, { status: 400 });
  }

  try {
    const result = await executeNaturalLanguageQuery(ctx.orgId, question);
    return NextResponse.json(result);
  } catch (e) {
    console.error("AI query failed:", e);
    return NextResponse.json({
      answer: "Something went wrong processing your question. Please try again.",
      data: [],
      query: "",
      aiGenerated: false,
    });
  }
}
