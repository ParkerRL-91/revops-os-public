"use client";

import { ArrowRight } from "lucide-react";
import Link from "next/link";

interface SetupGateAction {
  label: string;
  /** Internal deep link (e.g. "/settings#integrations", "/recipes"). Takes precedence over onClick. */
  href?: string;
  onClick?: () => void;
}

interface Props {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  description: string;
  /** Primary CTA label. */
  actionLabel?: string;
  /** Primary CTA deep link (prerequisite-specific, e.g. "/settings#integrations"). */
  actionHref?: string;
  /** Primary CTA click handler, used when no href is given. */
  onAction?: () => void;
  /** Optional secondary CTA rendered as a link-style button next to the primary. */
  secondaryAction?: SetupGateAction;
}

/**
 * SetupGate — the canonical "this feature needs setup first" panel.
 *
 * Tells the user what the feature does, which prerequisite is missing, and
 * links straight to where they fix it (the `/settings#integrations` deep-link
 * pattern from SyncFreshnessBar). Pages pass a prerequisite-specific CTA rather
 * than the old hardcoded "Go to Settings" button.
 */
export function SetupGate({
  icon: Icon,
  title,
  description,
  actionLabel,
  actionHref,
  onAction,
  secondaryAction,
}: Props) {
  return (
    <div className="flex flex-col items-center justify-center py-16 px-4 text-center">
      <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-accent/10 mb-4">
        <Icon className="h-7 w-7 text-accent" />
      </div>
      <h3 className="text-lg font-semibold text-foreground">{title}</h3>
      <p className="mt-1 max-w-sm text-sm text-foreground-secondary">{description}</p>
      <div className="mt-4 flex items-center gap-3">
        {actionLabel &&
          (actionHref ? (
            <Link
              href={actionHref}
              className="inline-flex items-center gap-2 rounded-xl bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent/90 transition-colors"
            >
              {actionLabel} <ArrowRight className="h-4 w-4" />
            </Link>
          ) : onAction ? (
            <button
              onClick={onAction}
              className="inline-flex items-center gap-2 rounded-xl bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent/90 transition-colors"
            >
              {actionLabel} <ArrowRight className="h-4 w-4" />
            </button>
          ) : null)}
        {secondaryAction &&
          (secondaryAction.href ? (
            <Link
              href={secondaryAction.href}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-accent hover:underline"
            >
              {secondaryAction.label}
            </Link>
          ) : (
            <button
              onClick={secondaryAction.onClick}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-accent hover:underline"
            >
              {secondaryAction.label}
            </button>
          ))}
      </div>
    </div>
  );
}
