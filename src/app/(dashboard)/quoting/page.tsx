import { NextResponse } from "next/server";
import { redirect } from "next/navigation";
import { withTenant } from "@/lib/auth/with-tenant";
import { viewsForRole } from "@/lib/quoting/board";
import { toBoardRole } from "@/lib/quoting/service";
import { QuoteBoard } from "@/components/quoting/quote-board";

export default async function QuoteBoardPage() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) redirect("/login");
  const { default: initialView } = viewsForRole(toBoardRole(ctx.role));
  return <QuoteBoard initialView={initialView} isAdmin={ctx.role === "admin"} />;
}
