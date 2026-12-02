import { NextResponse } from "next/server";
import { redirect } from "next/navigation";
import { withTenant } from "@/lib/auth/with-tenant";
import { hasRole } from "@/lib/auth/roles";
import { ErrorState } from "@/components/error-state";
import { ApprovalsQueue } from "@/components/quoting/approvals-queue";

export default async function ApprovalsQueuePage() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) redirect("/login");
  if (!hasRole(ctx.role, "manager")) {
    return <ErrorState title="Manager access is required" message="Only managers and admins can see the approval queue." />;
  }
  return <ApprovalsQueue />;
}
