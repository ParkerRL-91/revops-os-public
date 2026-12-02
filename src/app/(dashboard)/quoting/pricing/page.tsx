import { NextResponse } from "next/server";
import { redirect } from "next/navigation";
import { withTenant } from "@/lib/auth/with-tenant";
import { hasRole } from "@/lib/auth/roles";
import { ErrorState } from "@/components/error-state";
import { PricingSetup } from "@/components/quoting/pricing-setup";

// Quoting, Products & pricing: the price book and pricing rules for the users the API lets
// change pricing (admins). The nav registry blocks the path for other roles too.
export default async function QuotingPricingPage() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) redirect("/login");
  if (!hasRole(ctx.role, "admin")) {
    return <ErrorState title="Admin access is required" message="Only admins can change product prices and pricing rules." />;
  }
  return <PricingSetup />;
}
