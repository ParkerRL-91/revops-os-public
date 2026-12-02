"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowLeftRight, BarChart3, Bell, Coins, ListChecks, Target, History } from "lucide-react";
import { cn } from "@/lib/utils";
import { ContextHelpLink } from "@/components/help/context-help-link";

/**
 * The GTM workspace's own navigation.
 *
 * Separate from the revenue sidebar on purpose. The two sides of this product answer different
 * questions — "what is happening to the pipeline we have" versus "who should be in it" — and
 * putting eighteen revenue links above four GTM ones would bury the second inside the first.
 *
 * The accent is emerald rather than the revenue side's indigo, so it is obvious at a glance
 * which half of the product you are looking at. That matters more than it sounds: the GTM side
 * is the half that can spend money and contact strangers.
 */
const navigation = [
  { name: "Plays", href: "/gtm/plays", icon: Target },
  { name: "Runs", href: "/gtm/runs", icon: History },
  { name: "Lists", href: "/gtm/lists", icon: ListChecks },
  { name: "Signals", href: "/gtm/signals", icon: Bell },
  { name: "Reports", href: "/gtm/reports", icon: BarChart3 },
  { name: "Sources & credits", href: "/gtm/sources", icon: Coins },
];

export function GtmSidebar() {
  const pathname = usePathname();

  return (
    <aside className="flex w-60 flex-col border-r border-emerald-900/20 bg-emerald-950 text-emerald-50">
      <div className="px-4 py-5">
        <p className="text-xs font-medium uppercase tracking-wider text-emerald-400">RevOps OS</p>
        <p className="mt-0.5 text-lg font-semibold">Go to market</p>
      </div>

      <nav className="flex-1 space-y-1 px-2">
        {navigation.map((item) => {
          const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors",
                active ? "bg-emerald-800 text-white" : "text-emerald-200 hover:bg-emerald-900 hover:text-white"
              )}
            >
              <item.icon className="h-4 w-4" />
              {item.name}
            </Link>
          );
        })}
      </nav>

      <div className="border-t border-emerald-900/40 p-2">
        <ContextHelpLink className="px-3 py-2 text-sm text-emerald-200 hover:text-white" />
        {/* The way back. A separate workspace that cannot be left is a trap, not a workspace. */}
        <Link
          href="/pipeline"
          className="flex items-center gap-3 rounded-md px-3 py-2 text-sm text-emerald-200 transition-colors hover:bg-emerald-900 hover:text-white"
        >
          <ArrowLeftRight className="h-4 w-4" />
          Revenue workspace
        </Link>
      </div>
    </aside>
  );
}
