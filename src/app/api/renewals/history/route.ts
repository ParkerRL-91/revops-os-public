import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db } from "@/lib/db";
import { dealRenewals } from "@/lib/db/schema";
import { desc, eq } from "drizzle-orm";
import { getScopedFieldVisibility, hiddenFieldsForRole } from "@/lib/auth/apply-field-visibility";

/**
 * GET /api/renewals/history
 *
 * Returns all renewal records for the current org, ordered by most recent first.
 * Used for audit trail and to determine if a deal already has a created renewal.
 */
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  try {
    const renewals = await db
      .select()
      .from(dealRenewals)
      .where(eq(dealRenewals.orgId, ctx.orgId))
      .orderBy(desc(dealRenewals.createdAt));

    // Field-level RBAC: proposalSnapshot stores the full pre-redaction
    // proposal (deal name, amount, line items). Drop it whenever any deal
    // field is hidden for this role — same rule as /api/renewals/preview.
    const dealVisibility = await getScopedFieldVisibility(ctx.orgId, "deals");
    const hiddenFields = hiddenFieldsForRole(dealVisibility, ctx.role);
    const redactedRenewals =
      hiddenFields.size > 0
        ? renewals.map(({ proposalSnapshot: _proposalSnapshot, ...rest }) => rest)
        : renewals;

    return NextResponse.json({ renewals: redactedRenewals });
  } catch (err) {
    console.error("[renewals/history] Error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Unknown error" },
      { status: 500 }
    );
  }
}
