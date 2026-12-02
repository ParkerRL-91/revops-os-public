'use client';

import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';

function defaultQuoteName(dealName: string): string {
  return `${dealName} — quote`;
}

interface NewQuoteDialogProps {
  dealName: string;
  /** True when this is the deal's first quote for the current user — always primary. */
  isFirst: boolean;
  onCancel: () => void;
  onCreate: (name: string, makePrimary: boolean) => void;
}

export function NewQuoteDialog({ dealName, isFirst, onCancel, onCreate }: NewQuoteDialogProps) {
  const [name, setName] = useState(() => defaultQuoteName(dealName));
  const [makePrimary, setMakePrimary] = useState(isFirst);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  const submit = () => {
    if (!name.trim()) return;
    onCreate(name.trim(), isFirst ? true : makePrimary);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-foreground/40 p-4"
      onClick={onCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-quote-title"
        className="w-full max-w-md rounded-lg border border-border bg-surface p-5 shadow-lg"
        data-testid="new-quote-dialog"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <h2 id="new-quote-title" className="text-base font-semibold text-foreground">
            Start a new quote on this deal
          </h2>
          <button
            type="button"
            onClick={onCancel}
            className="rounded-md p-1 text-foreground-muted hover:bg-background-secondary hover:text-foreground"
            aria-label="Cancel"
            data-testid="new-quote-cancel"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="mt-4">
          <label htmlFor="new-quote-name" className="block text-sm font-medium text-foreground">
            Quote name
          </label>
          <input
            id="new-quote-name"
            ref={inputRef}
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') submit();
            }}
            className="mt-1 w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-foreground focus:border-accent focus:outline-none"
            data-testid="new-quote-name"
          />
        </div>

        <div className="mt-4">
          <label className="flex items-center gap-2 text-sm text-foreground">
            <input
              type="checkbox"
              checked={isFirst ? true : makePrimary}
              disabled={isFirst}
              onChange={(e) => setMakePrimary(e.target.checked)}
              className="h-4 w-4 rounded border-border text-accent focus:ring-accent disabled:opacity-60"
              data-testid="new-quote-make-primary"
            />
            Make this the primary quote
          </label>
          {isFirst && (
            <p className="mt-1 pl-6 text-xs text-foreground-muted" data-testid="new-quote-first-helper">
              Your first quote on a deal is always primary.
            </p>
          )}
        </div>

        <div className="mt-6 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="inline-flex items-center rounded-md px-3 py-1.5 text-sm font-medium text-foreground-secondary hover:bg-background-secondary"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={!name.trim()}
            className="inline-flex items-center rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-background hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            data-testid="new-quote-create"
          >
            Create quote
          </button>
        </div>
      </div>
    </div>
  );
}
