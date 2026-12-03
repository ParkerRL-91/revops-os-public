'use client';

/**
 * Approver review view. Renders the approved-content snapshot read-only:
 * deal context, then the rep's DEVIATIONS first (edited and custom sections, with
 * an inline word diff against the library body), then the untouched sections
 * collapsed. The approver approves or rejects with a reason  Dependency-light: the diff is a small local LCS over words.
 */

import React, { useCallback, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown } from 'lucide-react';
import { quotingApprovalsApi } from '@/lib/quoting/client';
import { sanitizeSectionHtml } from '@/lib/quoting/sanitize';
import { formatAmount, type HeaderContext } from '@/lib/quoting/render-doc';
import { QuoteDocument } from './quote-document';
import type { QuotingApprovalDetail, QuotingLineItem } from '@/lib/quoting/client';

interface SnapshotSection {
  sectionId: string | null;
  name: string;
  html: string;
  edited: boolean;
  custom: boolean;
  libraryHtml: string | null;
}

interface Snapshot {
  dealName: string;
  dealId: string;
  currency: string;
  title: string;
  validUntil: string;
  amount: number;
  triggerReasons: string[];
  deal: Record<string, string>;
  company: Record<string, string>;
  lineItems: QuotingLineItem[];
  columnConfig: unknown;
  headerConfig: unknown;
  templateName: string;
  sections: SnapshotSection[];
  toggledSections?: Array<{ sectionId: string; name: string; included: boolean }>;
}

/** Strips tags to whitespace-collapsed text for a readable, markup-free diff. */
function toText(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

type DiffToken = { text: string; kind: 'same' | 'add' | 'remove' };

/** Minimal LCS word diff — enough to show what the rep changed, no dependency. */
function diffWords(before: string, after: string): DiffToken[] {
  const a = before ? before.split(' ') : [];
  const b = after ? after.split(' ') : [];
  const n = a.length;
  const m = b.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const out: DiffToken[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ text: a[i], kind: 'same' });
      i++;
      j++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      out.push({ text: a[i], kind: 'remove' });
      i++;
    } else {
      out.push({ text: b[j], kind: 'add' });
      j++;
    }
  }
  while (i < n) out.push({ text: a[i++], kind: 'remove' });
  while (j < m) out.push({ text: b[j++], kind: 'add' });
  return out;
}

function DiffView({ before, after }: { before: string; after: string }) {
  const tokens = useMemo(() => diffWords(toText(before), toText(after)), [before, after]);
  return (
    <p className="text-sm leading-relaxed" data-testid="section-diff">
      {tokens.map((token, index) => {
        if (token.kind === 'add') {
          return (
            <span key={index} className="rounded bg-success-muted px-0.5 text-success">
              {token.text}{' '}
            </span>
          );
        }
        if (token.kind === 'remove') {
          return (
            <span key={index} className="rounded bg-danger-muted px-0.5 text-danger line-through">
              {token.text}{' '}
            </span>
          );
        }
        return (
          <span key={index} className="text-foreground-secondary">
            {token.text}{' '}
          </span>
        );
      })}
    </p>
  );
}

function DeviationBadge({ custom }: { custom: boolean }) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${
        custom ? 'bg-warning-muted text-warning' : 'bg-warning-muted text-warning'
      }`}
    >
      {custom ? 'Custom section' : 'Edited'}
    </span>
  );
}

export function ApprovalReview({
  initial,
  currentUserId,
}: {
  initial: QuotingApprovalDetail;
  currentUserId: string;
}) {
  const [detail, setDetail] = useState<QuotingApprovalDetail>(initial);
  const [reason, setReason] = useState('');
  const [anchor, setAnchor] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const snapshot = detail.snapshot as Snapshot | null;
  const deviations = useMemo(
    () => (snapshot?.sections ?? []).filter((s) => s.edited || s.custom),
    [snapshot],
  );
  const toggled = snapshot?.toggledSections ?? [];
  const untouched = useMemo(
    () => (snapshot?.sections ?? []).filter((s) => !s.edited && !s.custom),
    [snapshot],
  );

  const sectionNames = useMemo(
    () => (snapshot?.sections ?? []).map((s) => s.name).filter((name, i, all) => name.length <= 100 && all.indexOf(name) === i),
    [snapshot],
  );

  const decide = useCallback(
    async (decision: 'approve' | 'reject') => {
      if (busy) return;
      if (decision === 'reject' && reason.trim().length === 0) {
        setError('Enter a reason before rejecting this quote.');
        return;
      }
      setBusy(true);
      setError(null);
      try {
        const result = await quotingApprovalsApi.decide(detail.buildRowId, {
          decision,
          reason: reason.trim() || undefined,
          sectionAnchor: decision === 'reject' && anchor ? anchor : undefined,
        });
        setDetail(result);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not record the decision.');
      } finally {
        setBusy(false);
      }
    },
    [busy, reason, anchor, detail.buildRowId],
  );

  if (!snapshot) {
    return (
      <div className="rounded-lg border border-border bg-surface p-6 text-sm text-foreground-secondary" data-testid="review-no-snapshot">
        This approval has no content snapshot to review.
      </div>
    );
  }

  // The chain is finished, OR this approver has already decided their own step.
  // Keying only off the build state meant that after approving step 1 of a
  // two-step chain the build was still PENDING_APPROVAL, nothing on screen
  // changed, and the still-live Approve button let the same person decide the
  // NEXT approver's step on their behalf.
  const chainFinished = detail.approvalState !== 'PENDING_APPROVAL';
  const myStepDecided = detail.steps.some(
    (step) =>
      step.state !== 'PENDING' &&
      step.approverUserIds.includes(currentUserId),
  );
  const decided = chainFinished || myStepDecided;
  const waitingOn =
    detail.steps.find((step) => step.stepOrder === detail.currentStepOrder)?.approverLabel ?? null;
  const header: HeaderContext = {
    deal: snapshot.deal,
    company: snapshot.company,
    currency: snapshot.currency,
    validUntil: snapshot.validUntil,
    quoteDate: new Date().toISOString().slice(0, 10),
    lineItems: snapshot.lineItems,
  };

  return (
    <div className="space-y-6">
      <div className="rounded-lg border border-border bg-surface p-6" data-testid="review-deal-context">
        <h1 className="text-xl font-semibold text-foreground">{snapshot.dealName}</h1>
        <p className="mt-1 text-sm text-foreground-muted">Quote: {snapshot.title}</p>
        <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
          <div>
            <dt className="text-xs uppercase tracking-wide text-foreground-muted">Total contract value</dt>
            <dd className="text-foreground">{formatAmount(snapshot.amount, snapshot.currency)}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-foreground-muted">Currency</dt>
            <dd className="text-foreground">{snapshot.currency}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-foreground-muted">Close date</dt>
            <dd className="text-foreground">{snapshot.deal.closedate?.slice(0, 10) || '—'}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-foreground-muted">Valid until</dt>
            <dd className="text-foreground">{snapshot.validUntil}</dd>
          </div>
        </dl>
        {snapshot.triggerReasons.length > 0 && (
          <p className="mt-3 rounded-md bg-warning-muted px-3 py-2 text-sm text-warning" data-testid="review-trigger">
            Approval was triggered because {snapshot.triggerReasons.join(', and ')}.
          </p>
        )}
      </div>

      <section data-testid="review-deviations">
        <h2 className="mb-3 text-sm font-medium text-foreground-secondary">
          {deviations.length > 0
            ? `The rep changed ${deviations.length} section${deviations.length === 1 ? '' : 's'} from the library — review these first.`
            : toggled.length > 0
              ? 'The rep made no section edits or custom additions, but changed which template sections are included.'
              : 'The rep made no section edits, custom additions or section changes on this quote.'}
        </h2>
        {toggled.length > 0 && (
          <ul className="mb-4 space-y-1 text-sm text-foreground-secondary" data-testid="review-toggles">
            {toggled.filter((t) => !t.included).length > 0 && (
              <li>
                The rep left out these sections the template includes by default:{' '}
                {toggled.filter((t) => !t.included).map((t) => t.name).join(', ')}.
              </li>
            )}
            {toggled.filter((t) => t.included).length > 0 && (
              <li>
                The rep added these sections the template leaves out by default:{' '}
                {toggled.filter((t) => t.included).map((t) => t.name).join(', ')}.
              </li>
            )}
          </ul>
        )}
        <ul className="space-y-4">
          {deviations.map((section, index) => (
            <li
              key={section.sectionId ?? `custom-${index}`}
              className="rounded-lg border border-warning bg-surface p-4"
              data-testid="deviation-item"
            >
              <div className="mb-2 flex items-center gap-2">
                <h3 className="text-sm font-semibold text-foreground">{section.name}</h3>
                <DeviationBadge custom={section.custom} />
              </div>
              {section.custom || !section.libraryHtml ? (
                <div
                  className="prose prose-sm max-w-none text-foreground-secondary"
                  dangerouslySetInnerHTML={{ __html: sanitizeSectionHtml(section.html) }}
                />
              ) : (
                <DiffView before={section.libraryHtml} after={section.html} />
              )}
            </li>
          ))}
        </ul>
      </section>

      <section>
        <details className="rounded-lg border border-border bg-surface" data-testid="review-untouched">
          <summary className="cursor-pointer px-4 py-3 text-sm font-medium text-foreground-secondary">
            <ChevronDown className="mr-1 inline h-4 w-4" aria-hidden="true" />
            {untouched.length} untouched section{untouched.length === 1 ? '' : 's'} from the {snapshot.templateName} template
          </summary>
          <div className="border-t border-border p-4">
            <QuoteDocument
              columnConfig={snapshot.columnConfig as never}
              headerConfig={snapshot.headerConfig as never}
              lineItems={snapshot.lineItems}
              header={header}
            />
            {untouched.map((section, index) => (
              <section key={section.sectionId ?? `u-${index}`} className="mb-4 last:mb-0">
                <h3 className="mb-1 text-sm font-semibold text-foreground">{section.name}</h3>
                <div
                  className="prose prose-sm max-w-none text-foreground-secondary"
                  dangerouslySetInnerHTML={{ __html: sanitizeSectionHtml(section.html) }}
                />
              </section>
            ))}
          </div>
        </details>
      </section>

      {decided ? (
        <div
          className={`rounded-lg border p-4 ${
            detail.approvalState === 'REJECTED'
              ? 'border-danger/40 bg-danger-muted'
              : 'border-success/40 bg-success-muted'
          }`}
          data-testid="review-outcome"
        >
          <div className="flex items-center gap-2">
            {detail.approvalState === 'REJECTED' ? (
              <AlertTriangle className="h-5 w-5 text-danger" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="h-5 w-5 text-success" aria-hidden="true" />
            )}
            <p className="text-sm font-medium text-foreground">
              {detail.approvalState === 'REJECTED'
                ? 'You rejected this quote.'
                : detail.approvalState === 'APPROVED'
                  ? 'This quote is fully approved.'
                  : waitingOn
                    ? `Your decision was recorded. The quote is now waiting on ${waitingOn}.`
                    : 'Your decision was recorded; the quote is still moving through the chain.'}
            </p>
          </div>
        </div>
      ) : (
        <div className="rounded-lg border border-border bg-surface p-4" data-testid="review-decide">
          <label htmlFor="reject-reason" className="block text-xs font-medium text-foreground-secondary mb-1">
            Reason (required to reject)
          </label>
          <textarea
            id="reject-reason"
            value={reason}
            rows={2}
            data-testid="review-reason"
            onChange={(event) => setReason(event.target.value)}
            className="w-full rounded-md border border-border px-3 py-2 text-sm text-foreground focus:border-accent focus:outline-none"
          />
          {sectionNames.length > 0 && (
            <div className="mt-3">
              <label htmlFor="reject-section" className="block text-xs font-medium text-foreground-secondary mb-1">
                Section the rejection applies to (optional)
              </label>
              <select
                id="reject-section"
                value={anchor}
                onChange={(event) => setAnchor(event.target.value)}
                className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-foreground focus:border-accent focus:outline-none"
                data-testid="review-section-anchor"
              >
                <option value="">The quote as a whole</option>
                {sectionNames.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </div>
          )}
          {error && <p className="mt-2 text-sm text-danger" data-testid="review-error">{error}</p>}
          <div className="mt-3 flex items-center gap-3">
            <button
              type="button"
              onClick={() => void decide('approve')}
              disabled={busy}
              className="inline-flex items-center gap-1 rounded-md bg-success px-4 py-2 text-sm font-medium text-white hover:bg-success disabled:opacity-50"
              data-testid="review-approve"
            >
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              Approve this quote
            </button>
            <button
              type="button"
              onClick={() => void decide('reject')}
              disabled={busy}
              className="inline-flex items-center gap-1 rounded-md border border-danger/40 px-4 py-2 text-sm font-medium text-danger hover:bg-danger-muted disabled:opacity-50"
              data-testid="review-reject"
            >
              <AlertTriangle className="h-4 w-4" aria-hidden="true" />
              Reject with reason
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
