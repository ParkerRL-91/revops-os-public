"use client";

import { useState, useRef, useEffect } from "react";
import { HelpCircle } from "lucide-react";
import { getHelpEntry } from "@/lib/onboarding/help-registry";
import { cn } from "@/lib/utils";

interface Props {
  helpId: string;
  className?: string;
  children?: React.ReactNode;
}

/**
 * Contextual help tooltip that shows information from the help registry.
 * Renders a small help icon that shows a popover on hover/click.
 */
export function MetricTooltip({ helpId, className, children }: Props) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const entry = getHelpEntry(helpId);

  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    if (open) document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [open]);

  if (!entry) return children ?? null;

  return (
    <div ref={ref} className={cn("relative inline-flex items-center gap-1", className)}>
      {children}
      <button
        onClick={() => setOpen(!open)}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        className="text-foreground-secondary hover:text-foreground transition-colors"
        aria-label={`Help: ${entry.title}`}
      >
        <HelpCircle className="h-3.5 w-3.5" />
      </button>

      {open && (
        <div className="absolute bottom-full left-1/2 z-50 mb-2 -translate-x-1/2 w-64 rounded-xl border border-border bg-background-elevated p-3 shadow-lg">
          <p className="text-sm font-medium text-foreground">{entry.title}</p>
          <p className="mt-1 text-xs text-foreground-secondary leading-relaxed">
            {entry.description}
          </p>
          {/* Arrow */}
          <div className="absolute top-full left-1/2 -translate-x-1/2 border-4 border-transparent border-t-border" />
        </div>
      )}
    </div>
  );
}
