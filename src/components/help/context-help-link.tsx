"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { CircleHelp } from "lucide-react";
import { guideForPath, guidePath } from "@/lib/help";
import { cn } from "@/lib/utils";

/** A small link back to the guide for the page you are on. Renders nothing on pages without a guide. */
export function ContextHelpLink({ className }: { className?: string }) {
  const guide = guideForPath(usePathname());
  if (!guide) return null;
  return (
    <Link
      href={guidePath(guide.slug)}
      title={`Read the guide: ${guide.title}`}
      className={cn("inline-flex items-center gap-1 text-xs text-foreground-muted transition-colors hover:text-foreground", className)}
    >
      <CircleHelp className="h-3.5 w-3.5" />
      Help
    </Link>
  );
}
