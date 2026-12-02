"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";

export interface CloseConfirm {
  message: string;
  options: Array<{ label: string; onClick: () => void; danger?: boolean }>;
}

export interface GuideModalProps {
  title: string;
  step: number;
  stepCount: number;
  heading: string;
  explanation: ReactNode;
  children: ReactNode;
  onClose: () => void;
  /** Shown instead of closing when the user has made decisions; null closes at once. */
  closeConfirm: CloseConfirm | null;
  onBack?: () => void;
  onNext?: () => void;
  nextLabel?: string;
  /** Why Next is disabled, in words; null enables it. */
  blockedReason?: string | null;
  busy?: boolean;
  testId?: string;
}

export function GuideModal(props: GuideModalProps) {
  const { title, step, stepCount, heading, explanation, children, onClose, closeConfirm, onBack, onNext, nextLabel = "Next", blockedReason = null, busy = false, testId } = props;
  const [confirming, setConfirming] = useState(false);
  const headingId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const close = () => (closeConfirm ? setConfirming(true) : onClose());
  const requestClose = useRef(close);
  useEffect(() => {
    requestClose.current = close;
  });

  useEffect(() => {
    // Focus moves into the dialog and returns to whatever opened it.
    const opener = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") requestClose.current();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      opener?.focus?.();
    };
  }, []);

  useEffect(() => {
    panel.current?.scrollTo?.({ top: 0 });
  }, [step]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-foreground/40 p-4" onClick={close}>
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        tabIndex={-1}
        className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-lg border border-border bg-surface shadow-lg outline-none"
        data-testid={testId ?? "guide-modal"}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div className="min-w-0">
            <p className="text-xs font-medium uppercase tracking-wide text-foreground-muted">
              {title} · <span data-testid="guide-step-count">Step {step} of {stepCount}</span>
            </p>
            <h2 id={headingId} className="mt-1 text-base font-semibold text-foreground" data-testid="guide-heading">
              {heading}
            </h2>
          </div>
          <button
            type="button"
            onClick={close}
            className="rounded-md p-1 text-foreground-muted hover:bg-background-secondary hover:text-foreground"
            aria-label="Close the guide"
            data-testid="guide-close"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <div className="rounded-md bg-surface-hover px-3 py-2 text-sm text-foreground-secondary" data-testid="guide-explanation">
            {explanation}
          </div>
          {children}
        </div>

        {confirming && closeConfirm ? (
          <div className="space-y-3 border-t border-border bg-warning-muted px-5 py-4" role="alertdialog" aria-label="Leave the guide" data-testid="guide-confirm">
            <p className="text-sm text-foreground">{closeConfirm.message}</p>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" onClick={() => setConfirming(false)} className="rounded-md border border-border px-3 py-1.5 text-sm" data-testid="guide-keep-going">
                Keep going
              </button>
              {closeConfirm.options.map((o) => (
                <button
                  key={o.label}
                  type="button"
                  data-testid="guide-confirm-option"
                  onClick={o.onClick}
                  className={`rounded-md px-3 py-1.5 text-sm font-medium text-white ${o.danger ? "bg-danger" : "bg-accent"}`}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-5 py-3">
            <p className="min-w-0 flex-1 text-xs text-foreground-muted" data-testid="guide-blocked" aria-live="polite">
              {blockedReason}
            </p>
            <div className="flex gap-2">
              <button type="button" onClick={close} className="rounded-md px-3 py-1.5 text-sm text-foreground-secondary hover:bg-background-secondary" data-testid="guide-cancel">
                Cancel
              </button>
              {onBack && (
                <button type="button" onClick={onBack} disabled={busy} className="rounded-md border border-border px-3 py-1.5 text-sm disabled:opacity-50" data-testid="guide-back">
                  Back
                </button>
              )}
              {onNext && (
                <button
                  type="button"
                  onClick={onNext}
                  disabled={busy || blockedReason !== null}
                  className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-50"
                  data-testid="guide-next"
                >
                  {nextLabel}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** A large choice card used for a step's options. */
export function GuideChoice({ selected, onSelect, title, children, testId }: { selected: boolean; onSelect: () => void; title: string; children?: ReactNode; testId?: string }) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      data-testid={testId}
      className={`w-full rounded-lg border px-4 py-3 text-left text-sm ${selected ? "border-accent bg-accent-light" : "border-border hover:bg-surface-hover"}`}
    >
      <span className="block font-medium text-foreground">{title}</span>
      {children && <span className="mt-1 block space-y-1 text-xs text-foreground-secondary">{children}</span>}
    </button>
  );
}
