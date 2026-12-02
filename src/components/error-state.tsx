"use client";

import { AlertTriangle, RefreshCw } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";

interface ErrorStateProps {
  title?: string;
  /** The error text, e.g. the API's `error` or "HTTP 500". */
  message?: string | null;
  /** Shows a Retry button, e.g. wired to useCrmQuery's `refetch`. */
  onRetry?: () => void;
  /** A slim inline card for a widget or chart slot instead of the full-height block. */
  compact?: boolean;
  className?: string;
}

/**
 * A failed load. Distinct from EmptyState: the data may well exist, so there is no settings link and
 * no sync prompt, only the error and a way to try again.
 */
export function ErrorState({
  title = "Could not load data",
  message,
  onRetry,
  compact = false,
  className,
}: ErrorStateProps) {
  const retry = onRetry ? (
    <Button type="button" variant="outline" size="sm" className={compact ? "mt-2" : "mt-4"} onClick={onRetry}>
      <RefreshCw className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
      Retry
    </Button>
  ) : null;

  if (compact) {
    return (
      <Card role="alert" className={className}>
        <CardContent className="flex items-start gap-3 p-4">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden="true" />
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground">{title}</p>
            {message && <p className="mt-0.5 break-words text-xs text-foreground-secondary">{message}</p>}
            {retry}
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card role="alert" className={className}>
      <CardContent className="flex flex-col items-center justify-center py-16 text-center">
        <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-danger/10">
          <AlertTriangle className="h-7 w-7 text-danger" aria-hidden="true" />
        </div>
        <h3 className="text-sm font-semibold text-foreground">{title}</h3>
        {message && <p className="mt-1 max-w-sm break-words text-sm text-foreground-secondary">{message}</p>}
        {retry}
      </CardContent>
    </Card>
  );
}
