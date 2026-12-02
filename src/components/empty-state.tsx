"use client";

import Link from "next/link";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Database } from "lucide-react";

interface EmptyStateProps {
  title?: string;
  description?: string;
  icon?: React.ReactNode;
  /**
   * CTA label. Defaults to "Go to Settings" so existing callers that pass no
   * action keep their prior behavior (a link to /settings).
   */
  actionLabel?: string;
  /**
   * CTA destination. Defaults to "/settings". Pass a prerequisite-specific deep
   * link (e.g. "/settings#integrations", "/recipes") to point users at the
   * exact setup step this view needs.
   */
  actionHref?: string;
  /** CTA click handler, used when no href is given (e.g. to open an in-page wizard). */
  onAction?: () => void;
  /**
   * compact — renders without a Card wrapper for use inside existing CardContent sections.
   * The CTA is shown as a link-style button rather than dropped.
   */
  compact?: boolean;
}

export function EmptyState({
  title = "No data yet",
  description = "Connect HubSpot and sync your CRM data to see this view.",
  icon,
  actionLabel = "Go to Settings",
  actionHref = "/settings",
  onAction,
  compact = false,
}: EmptyStateProps) {
  const cta = onAction ? (
    <button
      onClick={onAction}
      className={
        compact
          ? "mt-3 text-sm font-medium text-accent hover:underline"
          : undefined
      }
    >
      {compact ? actionLabel : <Button variant="outline" size="sm" className="mt-4">{actionLabel}</Button>}
    </button>
  ) : compact ? (
    <Link href={actionHref} className="mt-3 text-sm font-medium text-accent hover:underline">
      {actionLabel}
    </Link>
  ) : (
    <Link href={actionHref}>
      <Button variant="outline" size="sm" className="mt-4">
        {actionLabel}
      </Button>
    </Link>
  );

  const inner = (
    <div className={`flex flex-col items-center justify-center text-center ${compact ? "py-8" : "py-16"}`}>
      <div className="flex h-12 w-12 items-center justify-center rounded-full bg-background-tertiary mb-3">
        {icon || <Database className="h-6 w-6 text-foreground-muted" />}
      </div>
      <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      <p className="mt-1 text-xs text-foreground-secondary max-w-xs">{description}</p>
      {actionLabel && cta}
    </div>
  );

  if (compact) return inner;

  return (
    <Card>
      <CardContent>{inner}</CardContent>
    </Card>
  );
}
