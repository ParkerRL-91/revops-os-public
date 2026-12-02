import { NextResponse } from "next/server";
import { notFound, redirect } from "next/navigation";
import { withTenant } from "@/lib/auth/with-tenant";
import { hasRole } from "@/lib/auth/roles";
import { loadQuotingCaller } from "@/lib/quoting/route-support";
import { loadApprovalReview } from "@/lib/quoting/ui-support";
import { ErrorState } from "@/components/error-state";
import { ApprovalReview } from "@/components/quoting/approval-review";

export default async function ApprovalReviewPage({ params }: { params: Promise<{ buildId: string }> }) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) redirect("/login");
  if (!hasRole(ctx.role, "manager")) {
    return <ErrorState title="Manager access is required" message="Only managers and admins can review a quote for approval." />;
  }
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) {
    return <ErrorState title="Quoting needs a signed-in user account" message="API keys cannot review approvals." />;
  }

  // Either key: the row id the board links with, or the builder's build key, which a notification carries.
  const { buildId } = await params;
  let result: Awaited<ReturnType<typeof loadApprovalReview>>;
  try {
    result = await loadApprovalReview(ctx.orgId, caller, buildId);
  } catch (err) {
    return <ErrorState title="The approval could not be loaded" message={err instanceof Error ? err.message : "Unexpected error."} />;
  }
  if (!result.ok) {
    if (result.status === 404) notFound();
    return <ErrorState title="The approval could not be loaded" message={result.error} />;
  }
  return <ApprovalReview initial={result.value} currentUserId={caller.userId} />;
}
