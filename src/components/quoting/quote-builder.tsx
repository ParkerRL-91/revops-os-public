'use client';

/**
 * Quote builder — rep-facing UI for
 * /quoting/build?dealId=...
 *
 * The builder is template-driven: it starts from a quote
 * template that fixes which library sections a quote is built from, in what
 * order, and how the products table and header render. Mandatory template
 * sections are locked on (reorderable, not removable); optional sections are
 * pre-selected by the section rules, with the template's defaultOn overriding a
 * no-rule section's own default. Rules that fire for a library section NOT in
 * the template do not auto-add it — those surface in "Available from the
 * library" for the rep to add deliberately. The rep can still tailor the quote:
 * toggle, edit a body for this quote only, add a one-off custom section, reorder,
 * and switch templates. The resolved, ordered sections plus the template id and
 * version are sent to the create endpoint, which enforces the template's
 * mandatory set and freezes the rep's content.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowUp,
  Bold,
  Braces,
  CheckCircle2,
  ChevronDown,
  Clock,
  Code2,
  Eraser,
  ExternalLink,
  FileText,
  GripVertical,
  Highlighter,
  Italic,
  Layers,
  List,
  ListOrdered,
  Lock,
  Palette,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Strikethrough,
  Underline,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  quotingApi,
  quotingApprovalsApi,
  quotingQuotesApi,
  quotingExportApi,
  quotingVariablesApi,
  ORPHANED_DEAL_CODE,
} from '@/lib/quoting/client';
import { QuotingRequestError } from '@/lib/quoting/client';
import { sanitizeSectionHtml } from '@/lib/quoting/sanitize';
import { formatAmount, quoteTermTotals, termCell, type HeaderContext } from '@/lib/quoting/render-doc';
import { termCheckMessage, type TermCheck } from '@/lib/quoting/term-check';
import { defaultColumnConfig, defaultHeaderConfig } from '@/lib/quoting/templates';
import {
  STYLE_ACCENTS,
  STYLE_PRESETS,
  accentNeedsDarkening,
  defaultStyle,
  normalizeStyle,
  presetClass,
  styleCssVars,
  type QuotingStyleValues,
} from '@/lib/quoting/style';
import { LOOK_META } from '@/lib/quoting/quote-looks';
import { computePageBreaks } from '@/lib/quoting/paginate';
import { resumedOrder } from '@/lib/quoting/section-resolution';
import {
  evaluateTriggers,
  sectionBaseSelected,
  type ApprovalConfig,
} from '@/lib/quoting/approval-shared';
import { QuoteDocument } from './quote-document';
import { QuoteLogo } from './quote-logo';
import type {
  QuotingApprovalDetail,
  QuotingBuilderTemplate,
  QuotingContext,
  QuotingDraftPayload,
  QuotingEvaluateResponse,
  QuotingExportResponse,
  QuotingExportVersion,
  QuotingResolvedSection,
  QuotingSectionResult,
  QuotingVariableNames,
} from '@/lib/quoting/client';

/** HubSpot deal deep link, only when the portal id is configured. */
function dealUrl(dealId: string): string | null {
  const portalId = process.env.NEXT_PUBLIC_HUBSPOT_PORTAL_ID;
  if (!portalId) return null;
  return `https://app.hubspot.com/contacts/${portalId}/record/0-3/${dealId}`;
}

type ExportPhase = 'rendering' | 'uploading';

function newBuildId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `build-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function newCustomId(): string {
  return `custom-${newBuildId()}`;
}

const EXPIRATION_DAYS = 30;

/** Default valid-until as an ISO date (YYYY-MM-DD), +30 days from today. */
function defaultValidUntil(): string {
  return new Date(Date.now() + EXPIRATION_DAYS * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function defaultTitle(dealName: string): string {
  return `${dealName} — quote`;
}

/** Human relative time ("just now", "3 minutes ago") for the draft status bar. */
function relativeTime(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return 'just now';
  const secs = Math.round((Date.now() - then) / 1000);
  if (secs < 45) return 'just now';
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins} minute${mins === 1 ? '' : 's'} ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} hour${hrs === 1 ? '' : 's'} ago`;
  const days = Math.round(hrs / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

/** What a refresh-from-HubSpot would change vs the draft's evaluation. */
interface RuleDiff {
  selectsNow: string[];
  noLonger: string[];
  lineItemsChanged: boolean;
  hasChanges: boolean;
}

function computeRuleDiff(
  oldEval: QuotingEvaluateResponse,
  newEval: QuotingEvaluateResponse,
  oldContext: QuotingContext,
  newContext: QuotingContext,
): RuleDiff {
  const oldById = new Map(oldEval.sections.map((s) => [s.sectionId, s]));
  const selectsNow: string[] = [];
  const noLonger: string[] = [];
  for (const section of newEval.sections) {
    const prev = oldById.get(section.sectionId);
    if (!prev) continue;
    if (section.matched && !prev.matched) selectsNow.push(section.name);
    if (!section.matched && prev.matched) noLonger.push(section.name);
  }
  const lineItemsChanged =
    JSON.stringify(oldContext.lineItems) !== JSON.stringify(newContext.lineItems);
  return {
    selectsNow,
    noLonger,
    lineItemsChanged,
    hasChanges: selectsNow.length > 0 || noLonger.length > 0 || lineItemsChanged,
  };
}

// 'error'/'expired' exist because an autosave failure used to be swallowed:
// the indicator fell back to 'idle' (which renders nothing) while the bar kept
// saying "Your changes are saved automatically as you build." A rep whose
// session had expired carried on typing into React state alone and lost
// everything on the next reload, with nothing on screen to warn them.
type SaveStatus = 'idle' | 'saving' | 'saved' | 'error' | 'expired';

interface PendingRefresh {
  context: QuotingContext;
  evaluation: QuotingEvaluateResponse;
  diff: RuleDiff;
}

/** True when validUntil (YYYY-MM-DD) is strictly after the deal's close date. */
function isAfterCloseDate(validUntil: string, closedate: string | undefined): boolean {
  if (!validUntil || !closedate) return false;
  const valid = new Date(`${validUntil}T00:00:00Z`).getTime();
  const close = new Date(closedate).getTime();
  if (Number.isNaN(valid) || Number.isNaN(close)) return false;
  return valid > close;
}

/**
 * The template the builder composes from: the one the context resolved, or a
 * synthetic "all sections in library order" template when the portal has no
 * active template (keeps the builder usable and the rendering config sane).
 */
function synthTemplate(evaluation: QuotingEvaluateResponse): QuotingBuilderTemplate {
  const sections = [...evaluation.sections]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((section, index) => ({
      sectionId: section.sectionId,
      sortOrder: index,
      mandatory: false,
      defaultOn: null as boolean | null,
    }));
  return {
    id: '',
    name: 'All sections',
    version: 0,
    columnConfig: defaultColumnConfig(),
    headerConfig: defaultHeaderConfig(),
    styleConfig: null,
    sections,
    mandatoryIds: [],
  };
}

interface CustomSection {
  id: string;
  name: string;
  html: string;
}

function CustomizedBadge() {
  return (
    <span className="inline-flex items-center rounded-full bg-warning-muted px-2 py-0.5 text-xs font-medium text-warning">
      Customized
    </span>
  );
}

// ── Deal header ───────────────────────────────────────────────────────────────

function DealHeader({ context, linesHref, termCheck }: { context: QuotingContext; linesHref: string; termCheck: TermCheck | null }) {
  const currency = context.deal.deal_currency_code || 'USD';
  // Totals follow each line's term (term.ts), so a 36-month line counts three years.
  const totals = quoteTermTotals(context.lineItems);

  return (
    <div className="bg-surface rounded-lg border border-border p-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-foreground">{context.deal.dealname}</h1>
          {context.company.name && (
            <p className="text-sm text-foreground-muted mt-1">{context.company.name}</p>
          )}
        </div>
        <span className="shrink-0 inline-flex items-center rounded-full bg-accent-light px-3 py-1 text-sm font-medium text-accent">
          {currency}
        </span>
      </div>
      <div className="mt-4 border-t border-border pt-4">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-medium text-foreground-secondary">
            {context.lineItems.length} line item{context.lineItems.length === 1 ? '' : 's'}, total contract value {formatAmount(totals.tcv, currency)}
          </h2>
          <Link href={linesHref} className="text-sm font-medium text-accent hover:text-accent-hover" data-testid="edit-line-items">
            Edit line items
          </Link>
        </div>
        <ul className="space-y-1">
          {context.lineItems.map((item, index) => (
            // SKUs are not unique across line items (e.g. multiple platform-fee
            // lines share one SKU on real deals), so the key needs the index.
            <li key={`${item.sku}-${index}`} className="flex justify-between text-sm text-foreground-secondary">
              <span>
                {item.name} <span className="text-foreground-muted">({item.sku} × {item.quantity} · {termCell(item)})</span>
              </span>
              <span className="tabular-nums">{formatAmount(item.amount, currency)}</span>
            </li>
          ))}
        </ul>
        {termCheck?.status === 'mismatch' && (
          <p className="mt-3 rounded-md border border-warning bg-warning-muted px-3 py-2 text-sm text-foreground" role="alert" data-testid="builder-term-check-warning">
            {termCheckMessage(termCheck, (n) => formatAmount(n, currency))} Checked when the lines were last pushed; nothing was changed.
          </p>
        )}
        <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 border-t border-border pt-3 text-sm sm:grid-cols-4" data-testid="builder-term-totals">
          <div>
            <dt className="text-xs text-foreground-muted">Recurring per year</dt>
            <dd className="tabular-nums text-foreground">{formatAmount(totals.recurringAnnual, currency)}</dd>
          </div>
          <div>
            <dt className="text-xs text-foreground-muted">One-time fees</dt>
            <dd className="tabular-nums text-foreground">{formatAmount(totals.oneTime, currency)}</dd>
          </div>
          <div>
            <dt className="text-xs text-foreground-muted">Annual contract value (ACV)</dt>
            <dd className="tabular-nums text-foreground">{formatAmount(totals.acv, currency)}</dd>
          </div>
          <div>
            <dt className="text-xs text-foreground-muted">Total contract value (TCV)</dt>
            <dd className="tabular-nums font-semibold text-foreground">{formatAmount(totals.tcv, currency)}</dd>
          </div>
        </dl>
      </div>
    </div>
  );
}

// ── Template picker ───────────────────────────────────────────────────────────

interface TemplatePickerProps {
  current: QuotingBuilderTemplate;
  templates: NonNullable<QuotingContext['templates']>;
  onPick: (templateId: string) => void;
}

function TemplatePicker({ current, templates, onPick }: TemplatePickerProps) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-surface p-4" data-testid="template-picker">
      <div className="min-w-0">
        <p className="text-xs font-medium uppercase tracking-wide text-foreground-muted">Quote template</p>
        <p className="text-sm font-semibold text-foreground truncate" data-testid="current-template">
          {current.name} <span className="font-normal text-foreground-muted">· v{current.version}</span>
        </p>
      </div>
      <div className="relative shrink-0">
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          className="inline-flex items-center gap-1 rounded-md border border-border px-3 py-1.5 text-sm font-medium text-foreground-secondary hover:bg-background-secondary"
          data-testid="change-template"
        >
          Change template
          <ChevronDown className={`h-3 w-3 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
        </button>
        {open && (
          <ul
            className="absolute right-0 z-10 mt-1 w-72 rounded-md border border-border bg-surface py-1 shadow-lg"
            data-testid="template-menu"
          >
            {templates.map((template) => {
              const isCurrent = template.id === current.id;
              return (
                <li key={template.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      onPick(template.id);
                    }}
                    className={`flex w-full items-start justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-background-secondary ${
                      isCurrent ? 'text-foreground-muted' : 'text-foreground'
                    }`}
                    data-testid={`pick-template-${template.id}`}
                  >
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{template.name}</span>
                      <span className="block text-xs text-foreground-muted">
                        v{template.version} · {template.sectionCount} section{template.sectionCount === 1 ? '' : 's'}
                        {template.mandatoryCount > 0 ? ` · ${template.mandatoryCount} mandatory` : ''}
                      </span>
                    </span>
                    {isCurrent && <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

// ── Drag handle ─────────────────────────────────────────────────────────────

interface DragProps {
  onDragStart: () => void;
  onDragEnter: (event: React.DragEvent) => void;
  onDragOver: (event: React.DragEvent) => void;
  onDrop: (event: React.DragEvent) => void;
  onDragEnd: () => void;
}

function DragHandle({ label, drag }: { label: string; drag: DragProps }) {
  return (
    <span
      role="button"
      tabIndex={0}
      draggable
      aria-label={`Drag to reorder: ${label}`}
      onDragStart={drag.onDragStart}
      onDragEnd={drag.onDragEnd}
      className="cursor-grab text-foreground-muted hover:text-foreground-secondary active:cursor-grabbing"
      data-testid={`drag-handle-${label}`}
    >
      <GripVertical className="h-4 w-4" aria-hidden="true" />
    </span>
  );
}

// ── Library section row ─────────────────────────────────────────────────────

interface SectionRowProps {
  section: QuotingSectionResult;
  selected: boolean;
  mandatory: boolean;
  overridden: boolean;
  edited: boolean;
  onToggle: (selected: boolean) => void;
  drag: DragProps;
}

function SectionRow({ section, selected, mandatory, overridden, edited, onToggle, drag }: SectionRowProps) {
  const [traceOpen, setTraceOpen] = useState(false);

  return (
    <li
      className="border border-border rounded-lg bg-surface"
      data-testid={`section-${section.sectionId}`}
      onDragEnter={drag.onDragEnter}
      onDragOver={drag.onDragOver}
      onDrop={drag.onDrop}
    >
      <div className="flex items-start justify-between gap-3 p-4">
        <div className="flex items-start gap-2 min-w-0">
          <DragHandle label={section.name} drag={drag} />
          <span className="font-medium text-foreground break-words min-w-0">{section.name}</span>
          {section.error && (
            <span
              className="inline-flex items-center gap-1 rounded-full bg-danger-muted px-2 py-0.5 text-xs font-medium text-danger"
              title={section.error}
              data-testid={`error-badge-${section.sectionId}`}
            >
              <AlertTriangle className="h-3 w-3" aria-hidden="true" />
              Rule failed
            </span>
          )}
          {edited && <CustomizedBadge />}
          {overridden && !mandatory && (
            <span className="inline-flex items-center rounded-full bg-warning-muted px-2 py-0.5 text-xs font-medium text-warning">
              Overridden
            </span>
          )}
        </div>
        {mandatory ? (
          <span
            className="inline-flex shrink-0 items-center gap-1 rounded-full bg-background-secondary px-2 py-0.5 text-xs font-medium text-foreground-secondary"
            title="Mandatory in this template"
            data-testid={`mandatory-lock-${section.sectionId}`}
          >
            <Lock className="h-3 w-3" aria-hidden="true" />
            Mandatory in this template
          </span>
        ) : (
          <button
            type="button"
            role="switch"
            aria-checked={selected}
            aria-label={`Include section: ${section.name}`}
            data-testid={`section-toggle-${section.sectionId}`}
            onClick={() => onToggle(!selected)}
            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-accent focus:ring-offset-2 ${
              selected ? 'bg-accent' : 'bg-background-secondary'
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-surface transition-transform ${
                selected ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
        )}
      </div>
      {section.error && (
        <p className="px-4 pb-3 text-sm text-danger">
          This section&apos;s rule could not be evaluated and was left off the quote: {section.error}
        </p>
      )}
      <div className="border-t border-border">
        <button
          type="button"
          onClick={() => setTraceOpen((open) => !open)}
          aria-expanded={traceOpen}
          data-testid={`section-trace-${section.sectionId}`}
          className="flex w-full items-center gap-1 px-4 py-2 text-xs font-medium text-foreground-muted hover:text-foreground-secondary"
        >
          <ChevronDown className={`h-3 w-3 transition-transform ${traceOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
          Why {section.matched ? 'was' : 'was not'} this section selected?
        </button>
        {traceOpen && (
          <div className="px-4 pb-3">
            {section.trace.length > 0 ? (
              <ul className="space-y-0.5 font-mono text-xs text-foreground-secondary">
                {section.trace.map((line, index) => (
                  <li key={index}>{line}</li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-foreground-muted">No rule trace is available for this section.</p>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

// ── Available-from-library row ──────────────────────────────────────────────

function AvailableRow({ section, onAdd }: { section: QuotingSectionResult; onAdd: () => void }) {
  const [traceOpen, setTraceOpen] = useState(false);
  return (
    <li className="border border-border rounded-lg bg-surface" data-testid={`available-${section.sectionId}`}>
      <div className="flex items-start justify-between gap-3 p-3">
        <div className="flex items-start gap-2 min-w-0">
          <span className="font-medium text-foreground break-words min-w-0">{section.name}</span>
          {section.matched && (
            <span
              className="inline-flex items-center rounded-full bg-accent-light px-2 py-0.5 text-xs font-medium text-accent"
              data-testid={`available-rule-fired-${section.sectionId}`}
            >
              Rule fired
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onAdd}
          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border px-2 py-1 text-xs font-medium text-foreground-secondary hover:bg-background-secondary"
          data-testid={`add-available-${section.sectionId}`}
        >
          <Plus className="h-3 w-3" aria-hidden="true" />
          Add to this quote
        </button>
      </div>
      <div className="border-t border-border">
        <button
          type="button"
          onClick={() => setTraceOpen((open) => !open)}
          aria-expanded={traceOpen}
          className="flex w-full items-center gap-1 px-3 py-2 text-xs font-medium text-foreground-muted hover:text-foreground-secondary"
        >
          <ChevronDown className={`h-3 w-3 transition-transform ${traceOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
          Why {section.matched ? 'did' : 'did not'} this section fire?
        </button>
        {traceOpen && (
          <div className="px-3 pb-3">
            {section.trace.length > 0 ? (
              <ul className="space-y-0.5 font-mono text-xs text-foreground-secondary">
                {section.trace.map((line, index) => (
                  <li key={index}>{line}</li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-foreground-muted">No rule trace is available for this section.</p>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

// ── Custom section row (list) ───────────────────────────────────────────────

function CustomRow({
  custom,
  onRemove,
  drag,
}: {
  custom: CustomSection;
  onRemove: () => void;
  drag: DragProps;
}) {
  return (
    <li
      className="border border-warning rounded-lg bg-surface"
      data-testid={`custom-row-${custom.id}`}
      onDragEnter={drag.onDragEnter}
      onDragOver={drag.onDragOver}
      onDrop={drag.onDrop}
    >
      <div className="flex items-start justify-between gap-3 p-4">
        <div className="flex items-start gap-2 min-w-0">
          <DragHandle label={custom.name} drag={drag} />
          <span className="font-medium text-foreground break-words min-w-0">{custom.name}</span>
          <CustomizedBadge />
        </div>
        <button
          type="button"
          onClick={onRemove}
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-danger hover:bg-danger-muted"
          data-testid={`custom-remove-${custom.id}`}
        >
          <X className="h-3 w-3" aria-hidden="true" />
          Remove from this quote
        </button>
      </div>
    </li>
  );
}

// ── In-place canvas editing ─────────────────────────────────
// The stitch-dashed treatment marks a body edited-for-this-quote or a one-off.
const STITCHED_BLOCK = 'rounded-md border-2 border-dashed border-warning bg-warning-muted p-3';

/** A formatting button that preserves the editor selection. */
function ToolbarButton({
  label,
  onClick,
  active,
  children,
}: {
  label: string;
  onClick: () => void;
  active?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      // Preserve the contenteditable selection: a mousedown on the button would
      // otherwise move focus and collapse the range before onClick runs.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={`inline-flex h-7 w-7 items-center justify-center rounded ${
        active ? 'bg-foreground text-white' : 'text-foreground-secondary hover:bg-background-tertiary'
      }`}
    >
      {children}
    </button>
  );
}

/** A toolbar dropdown (color / highlight / tokens) that preserves the selection. */
function ToolbarMenu({
  label,
  icon,
  open,
  onToggle,
  children,
  testId,
}: {
  label: string;
  icon: React.ReactNode;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <div className="relative">
      <ToolbarButton label={label} onClick={onToggle}>
        {icon}
      </ToolbarButton>
      {open && (
        <ul
          className="absolute left-0 z-20 mt-1 max-h-56 w-56 overflow-auto rounded-md border border-border bg-white py-1 shadow-lg"
          data-testid={testId}
        >
          {children}
        </ul>
      )}
    </div>
  );
}

function MenuItem({
  onClick,
  children,
  testId,
}: {
  onClick: () => void;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <li>
      <button
        type="button"
        onMouseDown={(event) => event.preventDefault()}
        onClick={onClick}
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-foreground-secondary hover:bg-background-secondary"
        data-testid={testId}
      >
        {children}
      </button>
    </li>
  );
}

// Top-level tags treated as blocks when normalizing editor content.
const EDITOR_BLOCK_TAGS = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'BLOCKQUOTE', 'TABLE', 'PRE', 'HR']);
const EDITOR_ALIGN_CLASSES = ['q-align-left', 'q-align-center', 'q-align-right'];

/** Wraps stray top-level inline/text runs into <p> so block ops have a target. */
function normalizeEditorBlocks(el: HTMLDivElement) {
  const children = Array.from(el.childNodes);
  let bucket: Node[] = [];
  const flush = (before: Node | null) => {
    const meaningful = bucket.some(
      (node) => node.nodeType !== Node.TEXT_NODE || (node.textContent ?? '').trim() !== '',
    );
    if (meaningful) {
      const p = document.createElement('p');
      bucket.forEach((node) => p.appendChild(node));
      el.insertBefore(p, before);
    } else {
      bucket.forEach((node) => node.parentNode === el && el.removeChild(node));
    }
    bucket = [];
  };
  for (const node of children) {
    const isBlock = node.nodeType === Node.ELEMENT_NODE && EDITOR_BLOCK_TAGS.has((node as Element).tagName);
    if (isBlock) flush(node);
    else bucket.push(node);
  }
  flush(null);
}

/**
 * The in-place section editor: a full formatting toolbar — paragraph
 * style, document font, text size, bold/italic/underline/strikethrough,
 * alignment, bulleted and numbered lists, color, highlight, clear formatting,
 * token insert, and an HTML source toggle — over a contenteditable body styled
 * as `.q-sbody`, so writing is WYSIWYG in the quote's own look. Everything the
 * toolbar emits is allowlisted markup (inline tags + the fixed `q-*` utility
 * classes the sanitizer keeps), so an edit survives sanitization on the way to
 * the quote. Used both for editing existing sections and for authoring one-off
 * sections directly in the preview.
 */
function SectionEditor({
  initialHtml,
  name,
  testId,
  tokens,
  onDone,
  onCancel,
  doneLabel = 'Done editing',
  doneDisabled = false,
  bodyLabel,
  onInput,
}: {
  initialHtml: string;
  name: string;
  testId: string;
  tokens: string[];
  onDone: (html: string) => void;
  onCancel?: () => void;
  doneLabel?: string;
  doneDisabled?: boolean;
  bodyLabel?: string;
  onInput?: (html: string) => void;
}) {
  const [htmlMode, setHtmlMode] = useState(false);
  const [source, setSource] = useState(initialHtml);
  const [openMenu, setOpenMenu] = useState<'token' | 'color' | 'highlight' | null>(null);
  const editorRef = useRef<HTMLDivElement | null>(null);
  const liveHtml = useRef(initialHtml);

  const currentHtml = useCallback(
    () => (htmlMode ? source : editorRef.current?.innerHTML ?? liveHtml.current),
    [htmlMode, source],
  );

  const report = useCallback(() => {
    onInput?.(liveHtml.current);
  }, [onInput]);

  function withRange(fn: (range: Range, el: HTMLDivElement) => void) {
    const el = editorRef.current;
    if (!el) return;
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    if (!el.contains(range.commonAncestorContainer)) return;
    fn(range, el);
    liveHtml.current = el.innerHTML;
    report();
  }

  const wrapInline = (tag: string, className?: string) =>
    withRange((range) => {
      if (range.collapsed) return;
      const wrapper = document.createElement(tag);
      if (className) wrapper.className = className;
      try {
        range.surroundContents(wrapper);
      } catch {
        wrapper.appendChild(range.extractContents());
        range.insertNode(wrapper);
      }
    });

  // The direct-child blocks of the editor the selection touches.
  const selectedBlocks = (range: Range, el: HTMLDivElement): HTMLElement[] => {
    normalizeEditorBlocks(el);
    return (Array.from(el.children) as HTMLElement[]).filter((child) => range.intersectsNode(child));
  };

  const setBlockFormat = (tag: 'p' | 'h3' | 'h4') =>
    withRange((range, el) => {
      for (const block of selectedBlocks(range, el)) {
        if (!/^(P|DIV|H[1-6])$/.test(block.tagName)) continue;
        const next = document.createElement(tag);
        next.className = block.className;
        while (block.firstChild) next.appendChild(block.firstChild);
        block.replaceWith(next);
      }
    });

  const setAlign = (align: 'left' | 'center' | 'right') =>
    withRange((range, el) => {
      for (const block of selectedBlocks(range, el)) {
        block.classList.remove(...EDITOR_ALIGN_CLASSES);
        if (align !== 'left') block.classList.add(`q-align-${align}`);
        if (block.getAttribute('class') === '') block.removeAttribute('class');
      }
    });

  const makeList = (ordered: boolean) =>
    withRange((range) => {
      const list = document.createElement(ordered ? 'ol' : 'ul');
      const li = document.createElement('li');
      li.appendChild(range.collapsed ? document.createTextNode('') : range.extractContents());
      list.appendChild(li);
      range.insertNode(list);
    });

  const clearFormatting = () =>
    withRange((range) => {
      if (range.collapsed) return;
      const text = range.toString();
      range.deleteContents();
      range.insertNode(document.createTextNode(text));
    });

  const insertToken = (token: string) => {
    setOpenMenu(null);
    const el = editorRef.current;
    if (!el) return;
    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0 && el.contains(selection.getRangeAt(0).commonAncestorContainer)) {
      const range = selection.getRangeAt(0);
      range.deleteContents();
      range.insertNode(document.createTextNode(token));
    } else {
      el.appendChild(document.createTextNode(token));
    }
    liveHtml.current = el.innerHTML;
    report();
  };

  const applyInline = (tag: string, className?: string) => {
    setOpenMenu(null);
    wrapInline(tag, className);
  };

  const toggleHtml = () => {
    if (htmlMode) {
      liveHtml.current = source;
      setHtmlMode(false);
      onInput?.(source);
    } else {
      setSource(editorRef.current?.innerHTML ?? liveHtml.current);
      setHtmlMode(true);
    }
  };

  const swatch = (className: string) => (
    <span className={`inline-block h-3.5 w-3.5 rounded-full ring-1 ring-border ${className}`} aria-hidden="true" />
  );

  const divider = <span className="mx-1 h-4 w-px bg-background-tertiary" aria-hidden="true" />;

  return (
    <div>
      <div
        className="mb-1 flex flex-wrap items-center gap-1 rounded-md border border-border bg-white p-1 shadow-sm"
        data-testid={`format-toolbar-${testId}`}
        role="toolbar"
        aria-label={`Formatting: ${name}`}
      >
        {/* Paragraph style / document font / text size */}
        <select
          aria-label="Paragraph style"
          title="Paragraph style"
          value=""
          onMouseDown={(event) => event.stopPropagation()}
          onChange={(event) => {
            if (event.target.value) setBlockFormat(event.target.value as 'p' | 'h3' | 'h4');
          }}
          className="h-7 rounded border border-border bg-white px-1 text-xs text-foreground-secondary"
          data-testid={`block-format-${testId}`}
        >
          <option value="" disabled>
            Style
          </option>
          <option value="p">Paragraph</option>
          <option value="h3">Heading</option>
          <option value="h4">Subheading</option>
        </select>
        <select
          aria-label="Font"
          title="Font (from the document's bundled families)"
          value=""
          onChange={(event) => {
            if (event.target.value) applyInline('span', `q-font-${event.target.value}`);
            event.target.value = '';
          }}
          className="h-7 rounded border border-border bg-white px-1 text-xs text-foreground-secondary"
          data-testid={`font-menu-${testId}`}
        >
          <option value="" disabled>
            Font
          </option>
          <option value="sans">Sans</option>
          <option value="serif">Serif</option>
          <option value="mono">Mono</option>
        </select>
        <select
          aria-label="Text size"
          title="Text size"
          value=""
          onChange={(event) => {
            if (event.target.value) applyInline('span', `q-size-${event.target.value}`);
            event.target.value = '';
          }}
          className="h-7 rounded border border-border bg-white px-1 text-xs text-foreground-secondary"
          data-testid={`size-menu-${testId}`}
        >
          <option value="" disabled>
            Size
          </option>
          <option value="small">Small</option>
          <option value="large">Large</option>
        </select>
        {divider}
        <ToolbarButton label="Bold" onClick={() => wrapInline('strong')}>
          <Bold className="h-4 w-4" aria-hidden="true" />
        </ToolbarButton>
        <ToolbarButton label="Italic" onClick={() => wrapInline('em')}>
          <Italic className="h-4 w-4" aria-hidden="true" />
        </ToolbarButton>
        <ToolbarButton label="Underline" onClick={() => wrapInline('u')}>
          <Underline className="h-4 w-4" aria-hidden="true" />
        </ToolbarButton>
        <ToolbarButton label="Strikethrough" onClick={() => wrapInline('s')}>
          <Strikethrough className="h-4 w-4" aria-hidden="true" />
        </ToolbarButton>
        {divider}
        <ToolbarButton label="Align left" onClick={() => setAlign('left')}>
          <AlignLeft className="h-4 w-4" aria-hidden="true" />
        </ToolbarButton>
        <ToolbarButton label="Align center" onClick={() => setAlign('center')}>
          <AlignCenter className="h-4 w-4" aria-hidden="true" />
        </ToolbarButton>
        <ToolbarButton label="Align right" onClick={() => setAlign('right')}>
          <AlignRight className="h-4 w-4" aria-hidden="true" />
        </ToolbarButton>
        {divider}
        <ToolbarButton label="Bulleted list" onClick={() => makeList(false)}>
          <List className="h-4 w-4" aria-hidden="true" />
        </ToolbarButton>
        <ToolbarButton label="Numbered list" onClick={() => makeList(true)}>
          <ListOrdered className="h-4 w-4" aria-hidden="true" />
        </ToolbarButton>
        {divider}
        <ToolbarMenu
          label="Text color"
          icon={<Palette className="h-4 w-4" aria-hidden="true" />}
          open={openMenu === 'color'}
          onToggle={() => setOpenMenu(openMenu === 'color' ? null : 'color')}
          testId={`color-menu-${testId}`}
        >
          <MenuItem onClick={() => applyInline('span', 'q-color-accent')} testId={`color-accent-${testId}`}>
            {swatch('bg-accent')} Accent
          </MenuItem>
          <MenuItem onClick={() => applyInline('span', 'q-color-muted')} testId={`color-muted-${testId}`}>
            {swatch('bg-foreground-muted')} Muted
          </MenuItem>
        </ToolbarMenu>
        <ToolbarMenu
          label="Highlight"
          icon={<Highlighter className="h-4 w-4" aria-hidden="true" />}
          open={openMenu === 'highlight'}
          onToggle={() => setOpenMenu(openMenu === 'highlight' ? null : 'highlight')}
          testId={`highlight-menu-${testId}`}
        >
          <MenuItem onClick={() => applyInline('span', 'q-highlight')} testId={`highlight-accent-${testId}`}>
            {swatch('bg-accent-light')} Accent tint
          </MenuItem>
          <MenuItem onClick={() => applyInline('span', 'q-highlight-yellow')} testId={`highlight-yellow-${testId}`}>
            {swatch('bg-warning-muted')} Yellow
          </MenuItem>
        </ToolbarMenu>
        <ToolbarButton label="Clear formatting" onClick={clearFormatting}>
          <Eraser className="h-4 w-4" aria-hidden="true" />
        </ToolbarButton>
        {divider}
        <ToolbarMenu
          label="Insert token"
          icon={<Braces className="h-4 w-4" aria-hidden="true" />}
          open={openMenu === 'token'}
          onToggle={() => setOpenMenu(openMenu === 'token' ? null : 'token')}
          testId={`token-menu-${testId}`}
        >
          {tokens.map((token) => (
            <MenuItem key={token} onClick={() => insertToken(token)} testId={`token-${token}`}>
              <span className="font-mono">{token}</span>
            </MenuItem>
          ))}
        </ToolbarMenu>
        <button
          type="button"
          onMouseDown={(event) => event.preventDefault()}
          onClick={toggleHtml}
          aria-pressed={htmlMode}
          className={`inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium ${
            htmlMode ? 'bg-foreground text-white' : 'text-foreground-secondary hover:bg-background-tertiary'
          }`}
          data-testid={`toggle-html-${testId}`}
        >
          <Code2 className="h-3 w-3" aria-hidden="true" />
          {htmlMode ? 'Rich text' : 'Edit HTML'}
        </button>
        <span className="ml-auto flex items-center gap-1">
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="inline-flex items-center rounded px-2 py-1 text-xs font-medium text-foreground-muted hover:bg-background-tertiary"
              data-testid={`editor-cancel-${testId}`}
            >
              Cancel
            </button>
          )}
          <button
            type="button"
            onClick={() => onDone(currentHtml())}
            disabled={doneDisabled}
            className="inline-flex items-center gap-1 rounded bg-accent px-2.5 py-1 text-xs font-semibold text-white hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-40"
            data-testid={`editor-done-${testId}`}
          >
            <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
            {doneLabel}
          </button>
        </span>
      </div>
      {htmlMode ? (
        <textarea
          value={source}
          onChange={(event) => {
            setSource(event.target.value);
            onInput?.(event.target.value);
          }}
          aria-label={`Edit section HTML: ${name}`}
          data-testid={`preview-source-${testId}`}
          rows={8}
          className="w-full rounded-md border-2 border-dashed border-warning bg-warning-muted p-3 font-mono text-xs text-foreground-secondary focus:outline-none"
        />
      ) : (
        <div
          contentEditable
          suppressContentEditableWarning
          role="textbox"
          aria-label={bodyLabel ?? `Edit section body: ${name}`}
          data-testid={`preview-edit-${testId}`}
          ref={editorRef}
          onInput={(event) => {
            liveHtml.current = (event.currentTarget as HTMLDivElement).innerHTML;
            report();
          }}
          className={`q-sbody min-h-[120px] focus:outline-none ${STITCHED_BLOCK}`}
          // eslint-disable-next-line react-hooks/refs -- the editable body must keep the typed HTML across re-renders, which a state copy would reset to the previous render's value
          dangerouslySetInnerHTML={{ __html: liveHtml.current }}
        />
      )}
    </div>
  );
}

/**
 * A one-off section, authored directly in the preview: a heading
 * input styled like the document's section headings over the full rich-text
 * editor. Saving commits it as a custom section at this exact position; the
 * body renders in the quote's look the moment it lands.
 */
function DraftSection({
  name,
  onName,
  tokens,
  onSave,
  onCancel,
}: {
  name: string;
  onName: (value: string) => void;
  tokens: string[];
  onSave: (html: string) => void;
  onCancel: () => void;
}) {
  const [hasBody, setHasBody] = useState(false);
  const ref = useRef<HTMLElement | null>(null);

  useEffect(() => {
    ref.current?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  }, []);

  return (
    <section
      ref={ref}
      className="q-section relative mb-6 rounded-lg border-2 border-dashed border-warning bg-warning-muted/20 p-3"
      data-testid="composer"
    >
      <div className="mb-2 flex items-center gap-2">
        <input
          type="text"
          value={name}
          data-testid="composer-name"
          onChange={(event) => onName(event.target.value)}
          aria-label="Custom section heading"
          placeholder="Section heading"
          autoFocus
          className="q-sheading w-full border-0 border-b border-dashed border-border bg-transparent focus:border-solid focus:outline-none"
        />
        <span className="inline-flex shrink-0 items-center rounded-full bg-warning-muted px-2 py-0.5 text-xs font-medium text-warning">
          One-off section
        </span>
      </div>
      <SectionEditor
        initialHtml=""
        name={name.trim() || 'Custom section'}
        testId="composer"
        tokens={tokens}
        bodyLabel="Custom section body"
        doneLabel="Add section to this quote"
        doneDisabled={name.trim().length === 0 || !hasBody}
        onInput={(html) =>
          setHasBody(html.replace(/<[^>]*>/g, '').trim().length > 0 || /<(hr|table|ul|ol)\b/i.test(html))
        }
        onDone={onSave}
        onCancel={onCancel}
      />
      <p className="mt-1.5 text-xs text-foreground-muted">
        This section appears on this quote only. Format it with the toolbar — it renders exactly as
        shown when you save.
      </p>
    </section>
  );
}

interface CanvasSectionProps {
  name: string;
  html: string;
  testId: string;
  customized: boolean;
  editing: boolean;
  editable: boolean;
  removable: boolean;
  mandatory: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  tokens: string[];
  drag: DragProps;
  onStartEdit: () => void;
  onDoneEdit: (html: string) => void;
  onRevert: () => void;
  onRemove: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
}

/** One section on the document canvas: the rendered body plus hover controls. */
function CanvasSection({
  name,
  html,
  testId,
  customized,
  editing,
  editable,
  removable,
  mandatory,
  canMoveUp,
  canMoveDown,
  tokens,
  drag,
  onStartEdit,
  onDoneEdit,
  onRevert,
  onRemove,
  onMoveUp,
  onMoveDown,
}: CanvasSectionProps) {
  return (
    <section className="q-section group relative mb-6 last:mb-0" data-testid={testId}>
      <div className="flex items-center justify-between gap-2 mb-1">
        <div className="flex items-center gap-2 min-w-0">
          <h3 className="q-sheading truncate">{name}</h3>
          {mandatory && (
            <span
              className="inline-flex items-center gap-1 rounded-full bg-background-tertiary px-2 py-0.5 text-xs font-medium text-foreground-secondary"
              data-testid={`canvas-lock-${testId}`}
              title="Mandatory in this template"
            >
              <Lock className="h-3 w-3" aria-hidden="true" />
              Mandatory
            </span>
          )}
          {customized && !editing && <CustomizedBadge />}
        </div>
        {!editing && (
          <div className="flex items-center gap-0.5 shrink-0 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
            <DragHandle label={name} drag={drag} />
            <button
              type="button"
              onClick={onMoveUp}
              disabled={!canMoveUp}
              aria-label={`Move up: ${name}`}
              className="rounded p-1 text-foreground-muted hover:bg-background-tertiary hover:text-foreground-secondary disabled:opacity-30"
            >
              <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={onMoveDown}
              disabled={!canMoveDown}
              aria-label={`Move down: ${name}`}
              className="rounded p-1 text-foreground-muted hover:bg-background-tertiary hover:text-foreground-secondary disabled:opacity-30"
            >
              <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            {editable && (
              <button
                type="button"
                onClick={onStartEdit}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-foreground-secondary hover:bg-background-tertiary"
              >
                <Pencil className="h-3 w-3" aria-hidden="true" />
                Edit for this quote
              </button>
            )}
            {editable && customized && (
              <button
                type="button"
                onClick={onRevert}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-foreground-secondary hover:bg-background-tertiary"
              >
                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                Revert to the library version
              </button>
            )}
            {removable && (
              <button
                type="button"
                onClick={onRemove}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-danger hover:bg-danger-muted"
              >
                <X className="h-3 w-3" aria-hidden="true" />
                Remove from this quote
              </button>
            )}
          </div>
        )}
      </div>
      {editing ? (
        <SectionEditor
          initialHtml={html}
          name={name}
          testId={testId}
          tokens={tokens}
          onDone={onDoneEdit}
        />
      ) : (
        <div
          role={editable ? 'button' : undefined}
          tabIndex={editable ? 0 : undefined}
          onClick={editable ? onStartEdit : undefined}
          className={`q-sbody ${customized ? STITCHED_BLOCK : editable ? 'cursor-text rounded-md p-3 hover:bg-background-secondary' : ''}`}
          // Library markup is vetted; edited/custom bodies are sanitized here and
          // again server-side before they are frozen onto the quote.
          dangerouslySetInnerHTML={{ __html: sanitizeSectionHtml(html) }}
        />
      )}
    </section>
  );
}

/** An insert point between canvas sections: add an available library section or a
 * one-off section at this exact position. */
function InsertPoint({
  index,
  available,
  onInsertSection,
  onInsertCustom,
}: {
  index: number;
  available: QuotingSectionResult[];
  onInsertSection: (sectionId: string) => void;
  onInsertCustom: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative my-1 flex justify-center" data-testid={`insert-point-${index}`}>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-label={`Insert a section at position ${index + 1}`}
        className="inline-flex items-center gap-1 rounded-full border border-dashed border-border bg-white px-2 py-0.5 text-xs font-medium text-foreground-muted opacity-0 transition-opacity hover:border-border hover:text-foreground-secondary focus:opacity-100 group-hover/canvas:opacity-100"
      >
        <Plus className="h-3 w-3" aria-hidden="true" />
        Insert here
      </button>
      {open && (
        <ul
          className="absolute top-6 z-20 max-h-60 w-64 overflow-auto rounded-md border border-border bg-white py-1 shadow-lg"
          data-testid={`insert-menu-${index}`}
        >
          {available.length === 0 && (
            <li className="px-3 py-1.5 text-xs text-foreground-muted">No library sections left to add.</li>
          )}
          {available.map((section) => (
            <li key={section.sectionId}>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onInsertSection(section.sectionId);
                }}
                className="block w-full px-3 py-1.5 text-left text-sm text-foreground-secondary hover:bg-background-secondary"
                data-testid={`insert-available-${section.sectionId}-at-${index}`}
              >
                {section.name}
              </button>
            </li>
          ))}
          <li className="border-t border-border">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onInsertCustom();
              }}
              className="flex w-full items-center gap-1 px-3 py-1.5 text-left text-sm font-medium text-foreground-secondary hover:bg-background-secondary"
              data-testid={`insert-custom-at-${index}`}
            >
              <Plus className="h-3 w-3" aria-hidden="true" />
              One-off section here
            </button>
          </li>
        </ul>
      )}
    </div>
  );
}

// ── Style tab ─────────────────────────────────────────────────────────

function StylePanel({
  style,
  locked,
  onChange,
}: {
  style: QuotingStyleValues;
  locked: boolean;
  onChange: (next: QuotingStyleValues) => void;
}) {
  const set = <K extends keyof QuotingStyleValues>(key: K, value: QuotingStyleValues[K]) =>
    onChange({ ...style, [key]: value });

  const [hexDraft, setHexDraft] = useState(style.customAccent ?? '');
  const effective = style.customAccent ?? style.accent;
  const hexInvalid = hexDraft.trim() !== '' && !/^#[0-9a-fA-F]{6}$/.test(hexDraft.trim());

  const applyCustom = (hex: string) => {
    setHexDraft(hex);
    if (/^#[0-9a-fA-F]{6}$/.test(hex.trim())) {
      onChange({ ...style, customAccent: hex.trim().toLowerCase() });
    }
  };
  const clearCustom = () => {
    setHexDraft('');
    const next = { ...style };
    delete next.customAccent;
    onChange(next);
  };
  const pickSwatch = (accent: string) => {
    setHexDraft('');
    const next = { ...style, accent };
    delete next.customAccent;
    onChange(next);
  };

  return (
    <div className="space-y-5" data-testid="style-panel">
      {locked && (
        <p
          className="flex items-start gap-1 rounded-md bg-background-secondary p-2 text-xs text-foreground-muted"
          data-testid="style-locked-note"
        >
          <Lock className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
          Your administrator locked the quote style — it follows the template default and cannot be
          changed here.
        </p>
      )}
      <div>
        <p className="mb-2 text-xs font-medium uppercase tracking-wide text-foreground-muted">Document look</p>
        <div className="flex flex-col gap-1.5" data-testid="preset-picker">
          {STYLE_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              disabled={locked}
              aria-pressed={style.preset === preset}
              onClick={() => set('preset', preset)}
              data-testid={`preset-${preset}`}
              className={`flex items-start gap-2 rounded-lg border p-2.5 text-left transition disabled:cursor-not-allowed disabled:opacity-50 ${
                style.preset === preset ? 'border-accent ring-1 ring-accent' : 'border-border hover:border-foreground-muted'
              }`}
            >
              <span
                className="mt-0.5 h-3.5 w-3.5 shrink-0 rounded-full"
                style={{ backgroundColor: effective }}
                aria-hidden="true"
              />
              <span className="min-w-0">
                <span className="block text-xs font-semibold text-foreground">{LOOK_META[preset].label}</span>
                <span className="block text-[11px] leading-snug text-foreground-muted">{LOOK_META[preset].blurb}</span>
              </span>
            </button>
          ))}
        </div>
      </div>
      <div>
        <p className="mb-2 text-xs font-medium uppercase tracking-wide text-foreground-muted">Accent color</p>
        <div className="flex items-center gap-2">
          {STYLE_ACCENTS.map((accent) => (
            <button
              key={accent}
              type="button"
              disabled={locked}
              aria-label={`Accent ${accent}`}
              aria-pressed={!style.customAccent && style.accent === accent}
              onClick={() => pickSwatch(accent)}
              data-testid={`accent-${accent}`}
              className={`h-7 w-7 rounded-full ring-offset-2 transition disabled:cursor-not-allowed disabled:opacity-50 ${
                !style.customAccent && style.accent === accent ? 'ring-2 ring-foreground' : 'ring-1 ring-border'
              }`}
              style={{ backgroundColor: accent }}
            />
          ))}
        </div>
        <div className="mt-3 flex items-center gap-2">
          <input
            type="color"
            aria-label="Custom accent color"
            disabled={locked}
            value={/^#[0-9a-fA-F]{6}$/.test(effective) ? effective : '#000000'}
            onChange={(event) => applyCustom(event.target.value)}
            data-testid="accent-custom-color"
            className="h-8 w-10 shrink-0 cursor-pointer rounded border border-border bg-surface disabled:cursor-not-allowed disabled:opacity-50"
          />
          <input
            type="text"
            inputMode="text"
            aria-label="Custom accent hex"
            placeholder="#1a2b3c"
            disabled={locked}
            value={hexDraft}
            maxLength={7}
            onChange={(event) => applyCustom(event.target.value)}
            data-testid="accent-custom-hex"
            className={`w-28 rounded-md border px-2 py-1 font-mono text-sm text-foreground focus:outline-none disabled:opacity-50 ${
              hexInvalid ? 'border-danger' : 'border-border focus:border-accent'
            }`}
          />
          {style.customAccent && (
            <button
              type="button"
              disabled={locked}
              onClick={clearCustom}
              data-testid="accent-custom-clear"
              className="text-xs font-medium text-foreground-muted underline hover:text-foreground-secondary disabled:opacity-50"
            >
              Use a swatch
            </button>
          )}
        </div>
        {hexInvalid && (
          <p className="mt-1 text-xs text-danger" data-testid="accent-hex-error">
            Enter a 6-digit hex color such as #1a2b3c.
          </p>
        )}
        {style.customAccent && accentNeedsDarkening(style.customAccent) && (
          <p className="mt-1 text-xs text-foreground-muted" data-testid="accent-contrast-note">
            This color is light, so looks that reverse white text onto an accent fill use a darkened
            shade to keep it legible.
          </p>
        )}
      </div>
      <label className="flex items-center gap-2 text-sm text-foreground-secondary">
        <input
          type="checkbox"
          className="h-4 w-4 rounded border-border"
          checked={style.showLogo}
          disabled={locked}
          onChange={(event) => set('showLogo', event.target.checked)}
          data-testid="style-logo"
        />
        Show the company name block at the top of the quote.
      </label>
    </div>
  );
}

function TabButton({
  active,
  onClick,
  icon,
  label,
  testId,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
  testId: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      role="tab"
      aria-selected={active}
      data-testid={testId}
      className={`flex flex-1 items-center justify-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium ${
        active
          ? 'border-accent text-accent'
          : 'border-transparent text-foreground-muted hover:text-foreground-secondary'
      }`}
    >
      {icon}
      {label}
    </button>
  );
}

// ── Skeleton / error states ───────────────────────────────────────────────────

function BuilderSkeleton() {
  return (
    <div className="animate-pulse space-y-4" data-testid="quote-builder-skeleton">
      <div className="h-32 rounded-lg bg-background-secondary" />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="space-y-3">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-16 rounded-lg bg-background-secondary" />
          ))}
        </div>
        <div className="h-72 rounded-lg bg-background-secondary" />
      </div>
    </div>
  );
}

function InlineLoadError({
  message,
  onRetry,
  testId,
}: {
  message: string;
  onRetry: () => void;
  testId: string;
}) {
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-danger/40 bg-danger-muted p-3 text-sm text-danger"
      role="alert"
      data-testid={testId}
    >
      <span>{message}</span>
      <button
        type="button"
        onClick={onRetry}
        className="inline-flex items-center gap-1 rounded-md border border-danger/40 bg-surface px-2 py-1 text-xs font-medium text-danger hover:bg-danger-muted"
      >
        <RefreshCw className="h-3 w-3" aria-hidden="true" />
        Retry
      </button>
    </div>
  );
}

function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="rounded-lg border border-danger/40 bg-danger-muted p-6 text-center">
      <AlertTriangle className="mx-auto h-8 w-8 text-danger" aria-hidden="true" />
      <p className="mt-2 font-medium text-danger">The quote rules could not be evaluated for this deal.</p>
      <p className="mt-1 text-sm text-danger">{message}</p>
      <button
        type="button"
        onClick={onRetry}
        className="mt-4 inline-flex items-center gap-2 rounded-md bg-surface px-4 py-2 text-sm font-medium text-danger border border-danger/40 hover:bg-danger-muted"
      >
        <RefreshCw className="h-4 w-4" aria-hidden="true" />
        Retry evaluation
      </button>
    </div>
  );
}

/**
 * Shown when the deal behind a draft no longer exists in HubSpot (deleted or
 * merged): the context load returned the orphaned-deal code, so there is nothing
 * to build against. The only forward action is to discard the stranded draft.
 */
function OrphanedDraft({ onDiscard, discarding }: { onDiscard: () => void; discarding: boolean }) {
  return (
    <div
      className="rounded-lg border border-danger/40 bg-danger-muted p-6 text-center"
      data-testid="orphaned-draft"
    >
      <AlertTriangle className="mx-auto h-8 w-8 text-danger" aria-hidden="true" />
      <p className="mt-2 font-medium text-danger">
        This deal no longer exists in HubSpot. The draft can&apos;t be built.
      </p>
      <p className="mt-1 text-sm text-danger">
        The deal was deleted or merged, so there is nothing left to build this quote against.
      </p>
      <button
        type="button"
        onClick={onDiscard}
        disabled={discarding}
        className="mt-4 inline-flex items-center gap-2 rounded-md border border-danger/40 bg-surface px-4 py-2 text-sm font-medium text-danger hover:bg-danger-muted disabled:cursor-not-allowed disabled:opacity-50"
        data-testid="orphaned-draft-discard"
      >
        <RotateCcw className="h-4 w-4" aria-hidden="true" />
        {discarding ? 'Discarding the draft…' : 'Discard this draft'}
      </button>
    </div>
  );
}

// ── Approval strip ────────────────────────────────────────────────

type ApprovalStripState =
  | { kind: 'needs-approval'; reasons: string[]; chainLabels: string[] }
  | { kind: 'pending'; waitingOn: string }
  | { kind: 'approved' }
  | { kind: 'invalidated' }
  | { kind: 'rejected'; reason: string; anchor: string | null };

interface ApprovalStripProps {
  state: ApprovalStripState;
  canSelfApprove: boolean;
  submitting: boolean;
  error: string | null;
  onSubmit: () => void;
  onSelfApprove: () => void;
  onRefresh: () => void;
}

export function ApprovalStrip({
  state,
  canSelfApprove,
  submitting,
  error,
  onSubmit,
  onSelfApprove,
  onRefresh,
}: ApprovalStripProps) {
  if (state.kind === 'approved') {
    return (
      <div
        className="flex items-center gap-2 rounded-lg border border-success/40 bg-success-muted p-4"
        data-testid="approval-strip-approved"
      >
        <ShieldCheck className="h-5 w-5 shrink-0 text-success" aria-hidden="true" />
        <p className="text-sm font-medium text-success">
          This quote is approved and locked — you can export it now.
        </p>
      </div>
    );
  }

  if (state.kind === 'pending') {
    return (
      <div
        className="flex items-center justify-between gap-3 rounded-lg border border-accent bg-accent-light p-4"
        data-testid="approval-strip-pending"
      >
        <div className="flex items-center gap-2">
          <Clock className="h-5 w-5 shrink-0 text-accent" aria-hidden="true" />
          <p className="text-sm font-medium text-accent">
            This quote is awaiting approval from {state.waitingOn}.
          </p>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-accent px-3 py-1.5 text-sm font-medium text-accent hover:bg-accent-light"
          data-testid="approval-refresh"
        >
          <RefreshCw className="h-3 w-3" aria-hidden="true" />
          Check status
        </button>
      </div>
    );
  }

  if (state.kind === 'rejected') {
    return (
      <div className="rounded-lg border border-danger/40 bg-danger-muted p-4" data-testid="approval-strip-rejected">
        <div className="flex items-center gap-2">
          <AlertTriangle className="h-5 w-5 shrink-0 text-danger" aria-hidden="true" />
          <p className="text-sm font-medium text-danger">
            This quote&apos;s approval was rejected. Revise it and submit again.
          </p>
        </div>
        <p className="mt-2 pl-7 text-sm text-danger" data-testid="approval-reject-reason">
          Reason: {state.reason}
          {state.anchor ? ` (section: ${state.anchor})` : ''}
        </p>
        {error && <p className="mt-2 pl-7 text-sm text-danger">{error}</p>}
        <div className="mt-3 flex items-center gap-2 pl-7">
          <button
            type="button"
            onClick={onSubmit}
            disabled={submitting}
            className="inline-flex items-center gap-1 rounded-md bg-danger px-3 py-1.5 text-sm font-medium text-white hover:bg-danger/90 disabled:opacity-50"
            data-testid="approval-resubmit"
          >
            <Send className="h-3 w-3" aria-hidden="true" />
            {submitting ? 'Submitting…' : 'Resubmit for approval'}
          </button>
        </div>
      </div>
    );
  }

  // needs-approval or invalidated
  const invalidated = state.kind === 'invalidated';
  const reasons = state.kind === 'needs-approval' ? state.reasons : [];
  const chainLabels = state.kind === 'needs-approval' ? state.chainLabels : [];
  return (
    <div className="rounded-lg border border-warning bg-warning-muted p-4" data-testid="approval-strip-needs">
      <div className="flex items-center gap-2">
        <ShieldCheck className="h-5 w-5 shrink-0 text-warning" aria-hidden="true" />
        <p className="text-sm font-medium text-warning">
          {invalidated
            ? 'The content changed since this quote was approved — submit it for approval again.'
            : chainLabels.length > 0
              ? `This quote will need approval from ${chainLabels.join(', then ')}.`
              : 'This quote will need approval before it can be exported.'}
        </p>
      </div>
      {reasons.length > 0 && (
        <p className="mt-1 pl-7 text-sm text-warning" data-testid="approval-reasons">
          Approval is required because {reasons.join(', and ')}.
        </p>
      )}
      {error && <p className="mt-2 pl-7 text-sm text-danger">{error}</p>}
      <div className="mt-3 flex items-center gap-2 pl-7">
        <button
          type="button"
          onClick={onSubmit}
          disabled={submitting}
          className="inline-flex items-center gap-1 rounded-md bg-warning px-3 py-1.5 text-sm font-medium text-white hover:bg-warning/90 disabled:opacity-50"
          data-testid="approval-submit"
        >
          <Send className="h-3 w-3" aria-hidden="true" />
          {submitting ? 'Submitting…' : 'Submit for approval'}
        </button>
        {canSelfApprove && (
          <button
            type="button"
            onClick={onSelfApprove}
            disabled={submitting}
            className="inline-flex items-center gap-1 rounded-md border border-warning px-3 py-1.5 text-sm font-medium text-warning hover:bg-warning-muted disabled:opacity-50"
            data-testid="approval-self-approve"
          >
            <ShieldCheck className="h-3 w-3" aria-hidden="true" />
            Submit and approve it myself
          </button>
        )}
      </div>
    </div>
  );
}

// ── Draft status bar & refresh diff ──────────────────────────────────

interface DraftStatusBarProps {
  saveStatus: SaveStatus;
  draftRestoredAt: string | null;
  contextLoadedAt: string;
  refreshing: boolean;
  refreshNote: string | null;
  onRefresh: () => void;
  onDiscard: () => void;
}

function DraftStatusBar({
  saveStatus,
  draftRestoredAt,
  contextLoadedAt,
  refreshing,
  refreshNote,
  onRefresh,
  onDiscard,
}: DraftStatusBarProps) {
  // Site-relative, so the login page's own `next` guard accepts it and returns
  // the rep to this exact quote.
  const signInHref =
    typeof window === 'undefined'
      ? '/login'
      : `/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`;
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface px-4 py-2"
      data-testid="draft-status-bar"
    >
      <div className="min-w-0 text-sm text-foreground-secondary">
        {/* A failed save outranks the resume note: a resumed quote is the common
            case, so putting the resume note first hid the warning exactly when
            the rep was most likely to be mid-edit. */}
        {saveStatus === 'expired' ? (
          <span className="font-medium text-danger" data-testid="draft-save-expired">
            Your session expired, so your recent changes are not saved.{' '}
            <a href={signInHref} className="underline">
              Sign in again
            </a>{' '}
            in another tab, then edit anything to retry.
          </span>
        ) : saveStatus === 'error' ? (
          <span className="font-medium text-danger" data-testid="draft-save-error">
            Could not save your changes. They are still on screen — edit anything to retry.
          </span>
        ) : draftRestoredAt ? (
          <span data-testid="draft-restored-note">
            Draft from {relativeTime(draftRestoredAt)} restored · context loaded{' '}
            {relativeTime(contextLoadedAt)}.
          </span>
        ) : (
          <span className="text-foreground-muted">Your changes are saved automatically as you build.</span>
        )}
        {refreshNote && (
          <span className="ml-2 text-foreground-muted" data-testid="refresh-note">
            {refreshNote}
          </span>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-3">
        <span
          className="inline-flex items-center gap-1 text-xs font-medium text-foreground-muted"
          data-testid="autosave-indicator"
          aria-live={saveStatus === 'expired' || saveStatus === 'error' ? 'assertive' : 'polite'}
          role={saveStatus === 'expired' || saveStatus === 'error' ? 'alert' : undefined}
        >
          {saveStatus === 'saving' ? (
            <>
              <RefreshCw className="h-3 w-3 animate-spin" aria-hidden="true" />
              Saving…
            </>
          ) : saveStatus === 'saved' ? (
            <>
              <CheckCircle2 className="h-3 w-3 text-success" aria-hidden="true" />
              Saved
            </>
          ) : saveStatus === 'expired' || saveStatus === 'error' ? (
            <>
              <AlertTriangle className="h-3 w-3 text-danger" aria-hidden="true" />
              <span className="text-danger">Not saved</span>
            </>
          ) : null}
        </span>
        <button
          type="button"
          onClick={onRefresh}
          disabled={refreshing}
          className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs font-medium text-foreground-secondary hover:bg-background-secondary disabled:opacity-50"
          data-testid="draft-refresh-context"
        >
          <RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
          {refreshing ? 'Refreshing…' : 'Refresh from HubSpot'}
        </button>
        {draftRestoredAt && (
          <button
            type="button"
            onClick={onDiscard}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-danger hover:bg-danger-muted"
            data-testid="draft-discard"
          >
            <X className="h-3 w-3" aria-hidden="true" />
            Discard draft
          </button>
        )}
      </div>
    </div>
  );
}

function RefreshDiffPanel({
  diff,
  onApply,
  onKeep,
}: {
  diff: RuleDiff;
  onApply: () => void;
  onKeep: () => void;
}) {
  return (
    <div
      className="rounded-lg border border-accent bg-accent-light p-4"
      role="region"
      aria-label="HubSpot changes since this draft"
      data-testid="refresh-diff-panel"
    >
      <p className="text-sm font-medium text-accent">
        HubSpot data changed since this draft — review before applying.
      </p>
      <ul className="mt-2 space-y-1 pl-1 text-sm text-accent">
        {diff.selectsNow.length > 0 && (
          <li data-testid="refresh-selects-now">
            Rules would now also select {diff.selectsNow.join(', ')}.
          </li>
        )}
        {diff.noLonger.length > 0 && (
          <li data-testid="refresh-no-longer">
            Rules would no longer select {diff.noLonger.join(', ')}.
          </li>
        )}
        {diff.lineItemsChanged && (
          <li data-testid="refresh-line-items">The deal&apos;s line items changed.</li>
        )}
      </ul>
      <p className="mt-2 text-xs text-accent">
        Applying updates the rule outcomes and line items but keeps your edits, toggles, and custom
        sections.
      </p>
      <div className="mt-3 flex items-center gap-2">
        <button
          type="button"
          onClick={onApply}
          className="inline-flex items-center rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-white hover:bg-accent/90"
          data-testid="refresh-apply"
        >
          Apply the HubSpot updates
        </button>
        <button
          type="button"
          onClick={onKeep}
          className="inline-flex items-center rounded-md px-3 py-1.5 text-sm font-medium text-accent hover:bg-accent-light"
          data-testid="refresh-keep"
        >
          Keep my version
        </button>
      </div>
    </div>
  );
}

// ── Main builder ──────────────────────────────────────────────────────────────

export function QuoteBuilder({
  dealId,
  quoteId,
  quoteName,
  isPrimary,
  initialTemplateId,
  currentUserRole = 'REP',
}: {
  dealId: string;
  quoteId: string;
  quoteName: string;
  isPrimary: boolean;
  initialTemplateId?: string;
  currentUserRole?: 'REP' | 'APPROVER' | 'ADMIN';
}) {
  const router = useRouter();
  const [primary, setPrimary] = useState(isPrimary);
  const [name, setName] = useState(quoteName);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(quoteName);
  const [savingName, setSavingName] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [orphaned, setOrphaned] = useState(false);
  const [discardingOrphan, setDiscardingOrphan] = useState(false);
  const [context, setContext] = useState<QuotingContext | null>(null);
  const [evaluation, setEvaluation] = useState<QuotingEvaluateResponse | null>(null);
  const [buildId, setBuildId] = useState<string>('');
  /** The buildId that actually exported, so a retry attaches THAT PDF. */
  const exportedBuildId = useRef<string | null>(null);
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [customSections, setCustomSections] = useState<Record<string, CustomSection>>({});
  const [order, setOrder] = useState<string[]>([]);
  const [pristineOrder, setPristineOrder] = useState<string[]>([]);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [composerOpen, setComposerOpen] = useState(false);
  const [composerName, setComposerName] = useState('');
  const [composerIndex, setComposerIndex] = useState<number | null>(null);
  const [activeTab, setActiveTab] = useState<'sections' | 'style' | 'details'>('sections');
  const [style, setStyle] = useState<QuotingStyleValues>(defaultStyle());
  const [title, setTitle] = useState('');
  const [validUntil, setValidUntil] = useState('');
  const [comments, setComments] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [exportPhase, setExportPhase] = useState<ExportPhase | null>(null);
  const [exportResult, setExportResult] = useState<QuotingExportResponse | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [exportVersions, setExportVersions] = useState<QuotingExportVersion[]>([]);
  const [retrying, setRetrying] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [switchPrompt, setSwitchPrompt] = useState<string | null>(null);
  const [approval, setApproval] = useState<QuotingApprovalDetail | null>(null);
  const approvalRef = useRef<QuotingApprovalDetail | null>(null);
  approvalRef.current = approval;
  const [submitting, setSubmitting] = useState(false);
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const [variableNames, setVariableNames] = useState<QuotingVariableNames>({ computed: [], variables: [] });
  const [variableNamesError, setVariableNamesError] = useState<string | null>(null);
  const [variableNamesAttempt, setVariableNamesAttempt] = useState(0);
  const [exportVersionsError, setExportVersionsError] = useState<string | null>(null);

  // Draft autosave & resume.
  const [contextLoadedAt, setContextLoadedAt] = useState<string>('');
  const [draftRestoredAt, setDraftRestoredAt] = useState<string | null>(null);
  // HubSpot's own TCV / ACV check recorded by the last line push.
  const [termCheck, setTermCheck] = useState<TermCheck | null>(null);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  const [refreshing, setRefreshing] = useState(false);
  const [refreshNote, setRefreshNote] = useState<string | null>(null);
  const [pendingRefresh, setPendingRefresh] = useState<PendingRefresh | null>(null);
  const lastSavedKey = useRef<string | null>(null);

  const dragKey = useRef<string | null>(null);

  // Page-break guides: dashed rules on the canvas marking where each
  // US-Letter page ends. The offsets are computed from measured section /
  // heading / paragraph boundaries via computePageBreaks so they fall at the
  // SAME places the exported PDF breaks (never split content). Purely visual —
  // never part of the exported PDF. Recomputed on resize/content/font change.
  const paperRef = useRef<HTMLDivElement | null>(null);
  const [pageGuides, setPageGuides] = useState<number[]>([]);
  const recomputeGuides = useCallback(() => {
    const el = paperRef.current;
    if (!el) return;
    const width = el.offsetWidth;
    const total = el.offsetHeight;
    if (width <= 0 || total <= 0) {
      setPageGuides((current) => (current.length ? [] : current));
      return;
    }
    const pageHeight = width * (11 / 8.5);
    // Break boundaries the PDF honors: the top of each section (and the signature
    // block), plus each heading/paragraph inside a section body so an oversized
    // section breaks at those boundaries rather than mid-block. Offsets are
    // relative to the paper's top, matching how pageHeight is measured.
    const paperTop = el.getBoundingClientRect().top;
    const candidates: number[] = [];
    el.querySelectorAll('.q-section, .q-sign').forEach((block) => {
      candidates.push((block as HTMLElement).getBoundingClientRect().top - paperTop);
    });
    el
      .querySelectorAll('.q-sbody h1, .q-sbody h2, .q-sbody h3, .q-sbody h4, .q-sbody p, .q-sbody li')
      .forEach((child) => {
        candidates.push((child as HTMLElement).getBoundingClientRect().top - paperTop);
      });
    let guides: number[];
    if (candidates.some((c) => c > 0)) {
      guides = computePageBreaks(candidates, pageHeight, total);
    } else {
      // No measurable boundaries (e.g. before layout) — fall back to plain
      // page-height intervals so a guide still marks each page.
      guides = [];
      for (let y = pageHeight; y < total - 4; y += pageHeight) guides.push(Math.round(y));
    }
    setPageGuides((current) =>
      current.length === guides.length && current.every((v, i) => v === guides[i]) ? current : guides,
    );
  }, []);

  useEffect(() => {
    const el = paperRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => recomputeGuides());
    observer.observe(el);
    recomputeGuides();
    // Fonts change measured heights; recompute once they are ready so the guides
    // line up with the final laid-out text.
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      document.fonts.ready.then(() => recomputeGuides()).catch(() => {});
    }
    return () => observer.disconnect();
  }, [recomputeGuides, loading]);

  const [loadAttempt, setLoadAttempt] = useState(0);
  const retry = useCallback(() => setLoadAttempt((attempt) => attempt + 1), []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    setOrphaned(false);
    // Reset the autosave baseline so the first post-load render rebaselines to the
    // resolved (fresh or resumed) state instead of firing a spurious save.
    lastSavedKey.current = null;
    (async () => {
      try {
        const quote = await quotingQuotesApi.get(quoteId);
        // The saved builder payload (null until the quote is first autosaved).
        const saved = (quote?.payload ?? null) as QuotingDraftPayload | null;
        setTermCheck(((quote?.payload ?? null) as { termCheck?: TermCheck } | null)?.termCheck ?? null);
        // A resumed quote dictates the template to compose against; fall back to
        // the URL-provided one for a fresh build.
        const templateForContext = saved?.templateId ?? initialTemplateId;
        const [contextResult, evaluateResult] = await Promise.all([
          quotingApi.getContext(dealId, templateForContext ?? undefined),
          quotingApi.evaluate(dealId),
        ]);
        if (cancelled) return;
        if (quote) setPrimary(quote.isPrimary);
        setContext(contextResult);
        setEvaluation(evaluateResult);
        setEditingKey(null);
        setComposerOpen(false);
        setComposerName('');
        setComposerIndex(null);
        setSwitchPrompt(null);
        setApproval(null);
        setApprovalError(null);
        setSaveStatus('idle');
        setRefreshNote(null);
        setPendingRefresh(null);
        const template = contextResult.template ?? synthTemplate(evaluateResult);
        const templateOrder = template.sections.map((section) => section.sectionId);
        const templateStyle = normalizeStyle(template.styleConfig);

        if (saved) {
          // Resume: restore the rep's saved builder state. pristineOrder stays the
          // template order so the "switching discards changes" warning still fires.
          setOverrides(saved.overrides ?? {});
          setEdits(saved.edits ?? {});
          setCustomSections(saved.customSections ?? {});
          setOrder(resumedOrder(saved.order, templateOrder));
          setPristineOrder(templateOrder);
          setTitle(saved.details?.title ?? defaultTitle(contextResult.deal.dealname));
          setValidUntil(saved.details?.validUntil || defaultValidUntil());
          setComments(saved.details?.comments ?? '');
          setStyle(saved.style ? normalizeStyle(saved.style) : templateStyle);
          const resumedBuildId = saved.buildId || newBuildId();
          setBuildId(resumedBuildId);
          setContextLoadedAt(quote?.contextLoadedAt ?? new Date().toISOString());
          setDraftRestoredAt(quote?.updatedAt ?? null);
          // Approval lives in the database, not in this component — without this
          // read a reopened quote showed "Submit for approval" however far it had
          // already got, and resubmitting reset a granted approval to PENDING.
          // Best-effort: a quote never submitted has no approval row (404).
          if (saved.buildId) {
            try {
              const existing = await quotingApprovalsApi.get(saved.buildId);
              if (!cancelled) setApproval(existing);
            } catch (err) {
              // A quote that was never submitted has no approval yet (404); anything else is shown.
              if (!cancelled) {
                setApproval(null);
                if (!(err instanceof QuotingRequestError && err.status === 404)) {
                  setApprovalError(err instanceof Error ? err.message : 'Could not load the approval.');
                }
              }
            }
          }
        } else {
          setOverrides({});
          setEdits({});
          setCustomSections({});
          setOrder(templateOrder);
          setPristineOrder(templateOrder);
          setTitle(defaultTitle(contextResult.deal.dealname));
          setValidUntil(defaultValidUntil());
          setComments('');
          setStyle(templateStyle);
          setBuildId(newBuildId());
          setContextLoadedAt(new Date().toISOString());
          setDraftRestoredAt(null);
          setApproval(null);
        }
      } catch (err) {
        if (cancelled) return;
        // A deleted/merged deal returns the orphaned code — show the dedicated
        // discard state instead of the generic retry screen.
        if ((err as { code?: string })?.code === ORPHANED_DEAL_CODE) {
          setOrphaned(true);
        } else {
          setLoadError(err instanceof Error ? err.message : 'Unknown error');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [dealId, quoteId, initialTemplateId, loadAttempt]);

  const template = useMemo<QuotingBuilderTemplate | null>(() => {
    if (context?.template) return context.template;
    if (evaluation) return synthTemplate(evaluation);
    return null;
  }, [context, evaluation]);

  const templateSectionMap = useMemo(
    () => new Map((template?.sections ?? []).map((section) => [section.sectionId, section])),
    [template],
  );
  const mandatorySet = useMemo(() => new Set(template?.mandatoryIds ?? []), [template]);

  const libraryById = useMemo(
    () => new Map((evaluation?.sections ?? []).map((section) => [section.sectionId, section])),
    [evaluation],
  );

  // A section's default inclusion before any rep override: mandatory sections are
  // always on; sections with a rule follow the rule result; a no-rule section
  // takes the template's defaultOn override when set, else its own rule result
  // (which already reflects its default_on).
  const baseSelected = useCallback(
    (sectionId: string): boolean =>
      sectionBaseSelected(
        libraryById.get(sectionId),
        templateSectionMap.get(sectionId),
        mandatorySet.has(sectionId),
      ),
    [mandatorySet, libraryById, templateSectionMap],
  );

  const isSelected = useCallback(
    (sectionId: string) => {
      if (mandatorySet.has(sectionId)) return true;
      return overrides[sectionId] ?? baseSelected(sectionId);
    },
    [mandatorySet, overrides, baseSelected],
  );

  const toggleSection = useCallback(
    (sectionId: string, selected: boolean) => {
      const base = baseSelected(sectionId);
      setOverrides((current) => {
        const next = { ...current };
        if (selected === base) {
          delete next[sectionId];
        } else {
          next[sectionId] = selected;
        }
        return next;
      });
    },
    [baseSelected],
  );

  const startEdit = useCallback((key: string) => {
    setEditingKey(key);
  }, []);

  // Commit an in-place edit from the canvas. A one-off section's body edit flows
  // into customSections; a library section's into edits (dropped when it matches
  // the vetted library body, so an unchanged edit is not a customization).
  const commitEdit = useCallback(
    (key: string, nextHtml: string) => {
      setEditingKey(null);
      // Sanitize here, as confirmComposer already does for a one-off section.
      // The server sanitizes what it is sent and freezes THAT into the approval
      // snapshot, so holding the raw HTML meant any edit the sanitizer rewrites
      // (a stray <br>, a dropped attribute) made the builder read a freshly
      // granted approval as invalidated. sanitizeSectionHtml is idempotent, so
      // the server's own pass is then a no-op and the two agree. It also makes
      // the "unchanged, so not a customization" check below correct, since
      // library bodies are stored sanitized.
      const html = sanitizeSectionHtml(nextHtml);
      if (customSections[key]) {
        setCustomSections((current) => {
          const existing = current[key];
          if (!existing) return current;
          return { ...current, [key]: { ...existing, html } };
        });
        return;
      }
      const section = libraryById.get(key);
      setEdits((current) => {
        const next = { ...current };
        if (section && html === section.html) {
          delete next[key]; // no net change — not a customization
        } else {
          next[key] = html;
        }
        return next;
      });
    },
    [libraryById, customSections],
  );

  const revertEdit = useCallback((key: string) => {
    setEdits((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
    setEditingKey((current) => (current === key ? null : current));
  }, []);

  const confirmComposer = useCallback(
    (html: string) => {
      const name = composerName.trim();
      const body = sanitizeSectionHtml(html).trim();
      if (!name || !body) return;
      const id = newCustomId();
      setCustomSections((current) => ({ ...current, [id]: { id, name, html: body } }));
      setOrder((current) => {
        if (composerIndex === null) return [...current, id];
        const next = [...current];
        next.splice(Math.min(composerIndex, next.length), 0, id);
        return next;
      });
      setComposerName('');
      setComposerOpen(false);
      setComposerIndex(null);
    },
    [composerName, composerIndex],
  );

  const cancelComposer = useCallback(() => {
    setComposerOpen(false);
    setComposerName('');
    setComposerIndex(null);
  }, []);

  const removeCustom = useCallback((key: string) => {
    setCustomSections((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
    setOrder((current) => current.filter((k) => k !== key));
    setEditingKey((current) => (current === key ? null : current));
  }, []);

  const addFromLibrary = useCallback((sectionId: string) => {
    setOrder((current) => (current.includes(sectionId) ? current : [...current, sectionId]));
  }, []);

  // Insert an available library section at a specific position in the order array
  // (the canvas insert points), rather than appending it.
  const insertAtOrderIndex = useCallback((sectionId: string, orderIndex: number) => {
    setOrder((current) => {
      if (current.includes(sectionId)) return current;
      const next = [...current];
      next.splice(Math.min(Math.max(orderIndex, 0), next.length), 0, sectionId);
      return next;
    });
  }, []);

  // Move a rendered canvas item one slot up/down past its rendered neighbour.
  const moveRendered = useCallback((renderedKeys: string[], key: string, dir: -1 | 1) => {
    const from = renderedKeys.indexOf(key);
    const to = from + dir;
    if (from === -1 || to < 0 || to >= renderedKeys.length) return;
    const neighbour = renderedKeys[to];
    setOrder((current) => {
      const next = [...current];
      const fromIndex = next.indexOf(key);
      next.splice(fromIndex, 1);
      const neighbourIndex = next.indexOf(neighbour);
      next.splice(dir === -1 ? neighbourIndex : neighbourIndex + 1, 0, key);
      return next;
    });
  }, []);

  const openComposerAt = useCallback((orderIndex: number) => {
    setComposerIndex(orderIndex);
    setComposerOpen(true);
    setActiveTab('sections');
  }, []);

  const reorder = useCallback((from: string | null, to: string) => {
    if (!from || from === to) return;
    setOrder((current) => {
      const next = current.filter((key) => key !== from);
      const index = next.indexOf(to);
      if (index === -1) return current;
      next.splice(index, 0, from);
      return next;
    });
  }, []);

  const dragPropsFor = useCallback(
    (key: string): DragProps => ({
      onDragStart: () => {
        dragKey.current = key;
      },
      onDragEnter: (event) => event.preventDefault(),
      onDragOver: (event) => event.preventDefault(),
      onDrop: (event) => {
        event.preventDefault();
        reorder(dragKey.current, key);
        dragKey.current = null;
      },
      onDragEnd: () => {
        dragKey.current = null;
      },
    }),
    [reorder],
  );

  // Sections the rules matched (or the rep could add) that the template does not
  // include — surfaced for deliberate opt-in, never auto-added.
  const availableSections = useMemo(() => {
    const inOrder = new Set(order);
    return (evaluation?.sections ?? [])
      .filter((section) => !inOrder.has(section.sectionId))
      .sort((a, b) => a.sortOrder - b.sortOrder);
  }, [evaluation, order]);

  // Whether the rep has made changes that switching templates would discard.
  const isDirty = useMemo(
    () =>
      Object.keys(overrides).length > 0 ||
      Object.keys(edits).length > 0 ||
      Object.keys(customSections).length > 0 ||
      JSON.stringify(order) !== JSON.stringify(pristineOrder),
    [overrides, edits, customSections, order, pristineOrder],
  );

  const switchTemplate = useCallback(
    async (templateId: string) => {
      setSwitchPrompt(null);
      setSwitching(true);
      setCreateError(null);
      try {
        const contextResult = await quotingApi.getContext(dealId, templateId);
        const nextTemplate =
          contextResult.template ?? (evaluation ? synthTemplate(evaluation) : null);
        const orderIds = nextTemplate ? nextTemplate.sections.map((section) => section.sectionId) : [];
        setContext(contextResult);
        setOverrides({});
        setEdits({});
        setCustomSections({});
        setEditingKey(null);
        setComposerOpen(false);
        setComposerName('');
        setComposerIndex(null);
        setOrder(orderIds);
        setPristineOrder(orderIds);
        setStyle(normalizeStyle(nextTemplate?.styleConfig ?? null));
        setApproval(null);
        setApprovalError(null);
      } catch (err) {
        setCreateError(err instanceof Error ? err.message : 'Could not switch templates.');
      } finally {
        setSwitching(false);
      }
    },
    [dealId, evaluation],
  );

  const pickTemplate = useCallback(
    (templateId: string) => {
      if (!template || templateId === template.id) return;
      if (isDirty) {
        setSwitchPrompt(templateId);
      } else {
        void switchTemplate(templateId);
      }
    },
    [template, isDirty, switchTemplate],
  );

  // The ordered items that end up on the quote: mandatory + included library
  // sections (with per-quote edits applied) and custom sections, in list order.
  const resolvedSections = useMemo<QuotingResolvedSection[]>(() => {
    const out: QuotingResolvedSection[] = [];
    for (const key of order) {
      const custom = customSections[key];
      if (custom) {
        out.push({ sectionId: null, name: custom.name, html: custom.html, edited: true });
        continue;
      }
      const section = libraryById.get(key);
      if (!section || !isSelected(key)) continue;
      const editedHtml = edits[key];
      out.push({
        sectionId: key,
        name: section.name,
        html: editedHtml ?? section.html,
        edited: editedHtml !== undefined,
      });
    }
    return out;
  }, [order, customSections, libraryById, isSelected, edits]);

  // The order keys that actually render on the canvas (included library sections
  // and custom sections), used to position insert points and move controls.
  const renderedKeys = useMemo(
    () => order.filter((key) => customSections[key] || (libraryById.get(key) && isSelected(key))),
    [order, customSections, libraryById, isSelected],
  );

  // Tokens the in-place editor can insert: named variables (computed + admin)
  // first, then computed CRM paths from the deal and company context
  // (deal.* / company.*), all offered as literal placeholders.
  const tokens = useMemo(() => {
    const list = new Set<string>();
    for (const name of variableNames.computed) list.add(`{{${name}}}`);
    for (const variable of variableNames.variables) list.add(`{{${variable.name}}}`);
    for (const key of Object.keys(context?.deal ?? {})) {
      if (context?.deal[key] != null) list.add(`{{deal.${key}}}`);
    }
    for (const key of Object.keys(context?.company ?? {})) {
      list.add(`{{company.${key}}}`);
    }
    return Array.from(list);
  }, [context, variableNames]);

  // Load the insertable variable names; a failure is surfaced with a retry
  // (the editor still offers the CRM paths meanwhile).
  useEffect(() => {
    let cancelled = false;
    setVariableNamesError(null);
    quotingVariablesApi
      .names()
      .then((res) => {
        if (!cancelled) setVariableNames(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setVariableNamesError(err instanceof Error ? err.message : 'Could not load the variable names.');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [variableNamesAttempt]);

  // ── Draft autosave & resume ─────────────────────────────────────────

  const draftPayload = useMemo(
    () => ({
      templateId: context?.template?.id ?? null,
      templateVersion: context?.template?.version ?? null,
      buildId,
      overrides,
      edits,
      customSections,
      order,
      details: { title, validUntil, comments },
      style,
    }),
    [context, buildId, overrides, edits, customSections, order, title, validUntil, comments, style],
  );

  // Debounced autosave: ~2s after the last change, and only when the state
  // actually differs from what was last saved. The baseline (lastSavedKey) is
  // reset on load so a resumed or freshly composed draft is not re-saved as-is.
  useEffect(() => {
    if (loading || !context || !contextLoadedAt) return;
    const key = JSON.stringify({ payload: draftPayload, contextLoadedAt });
    if (lastSavedKey.current === null) {
      lastSavedKey.current = key;
      return;
    }
    if (key === lastSavedKey.current) return;
    setSaveStatus('saving');
    let cancelled = false;
    const handle = setTimeout(async () => {
      try {
        // Autosave persists the builder state (payload) only. The quote's `name`
        // is set at creation and is independent of the PDF `title` (Details tab),
        // so it is deliberately NOT sent here — otherwise editing the PDF title
        // would silently rename the quote.
        await quotingQuotesApi.put({ quoteId, payload: draftPayload, contextLoadedAt });
        if (cancelled) return;
        lastSavedKey.current = key;
        setSaveStatus('saved');
        setDraftRestoredAt((current) => current ?? new Date().toISOString());
        const current = approvalRef.current;
        if (current && current.approvalState !== 'DRAFT') {
          quotingApprovalsApi
            .get(current.buildRowId)
            .then((next) => !cancelled && setApproval(next))
            .catch((err) => setApprovalError(err instanceof Error ? err.message : 'Could not refresh the approval.'));
        }
      } catch (err) {
        if (cancelled) return;
        const status = err instanceof QuotingRequestError ? err.status : 0;
        setSaveStatus(status === 401 || status === 403 ? 'expired' : 'error');
      }
    }, 2000);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [draftPayload, contextLoadedAt, loading, context, quoteId, title]);

  const commitName = useCallback(async () => {
    const trimmed = nameDraft.trim();
    if (!trimmed || trimmed === name) {
      setEditingName(false);
      setNameDraft(name);
      return;
    }
    setSavingName(true);
    try {
      await quotingQuotesApi.put({
        quoteId,
        name: trimmed,
        payload: draftPayload,
        contextLoadedAt: contextLoadedAt || new Date().toISOString(),
      });
      setName(trimmed);
      setEditingName(false);
    } catch {
      setNameDraft(name);
    } finally {
      setSavingName(false);
    }
  }, [nameDraft, name, quoteId, draftPayload, contextLoadedAt]);

  const refreshContext = useCallback(async () => {
    if (refreshing || !context || !evaluation) return;
    setRefreshing(true);
    setRefreshNote(null);
    try {
      const templateId = context.template?.id || undefined;
      const [nextContext, nextEval] = await Promise.all([
        quotingApi.getContext(dealId, templateId),
        quotingApi.evaluate(dealId),
      ]);
      const diff = computeRuleDiff(evaluation, nextEval, context, nextContext);
      if (!diff.hasChanges) {
        // Nothing rule- or line-item-relevant changed: adopt silently and stamp
        // the refresh time so the draft records the check.
        setContext(nextContext);
        setEvaluation(nextEval);
        setContextLoadedAt(new Date().toISOString());
        setPendingRefresh(null);
        setRefreshNote('Context is up to date — no rule or line-item changes.');
      } else {
        setPendingRefresh({ context: nextContext, evaluation: nextEval, diff });
      }
    } catch (err) {
      setRefreshNote(err instanceof Error ? err.message : 'Could not refresh from HubSpot.');
    } finally {
      setRefreshing(false);
    }
  }, [refreshing, context, evaluation, dealId]);

  // Apply a refresh: adopt the new context/evaluation (rule outcomes + line
  // items) while leaving the rep's toggles, edits, and custom sections intact.
  const applyRefresh = useCallback(() => {
    setPendingRefresh((pending) => {
      if (!pending) return null;
      setContext(pending.context);
      setEvaluation(pending.evaluation);
      setContextLoadedAt(new Date().toISOString());
      setRefreshNote('Refreshed from HubSpot — your edits and toggles were kept.');
      return null;
    });
  }, []);

  const discardOrphanedDraft = useCallback(async () => {
    if (discardingOrphan) return;
    setDiscardingOrphan(true);
    try {
      await quotingQuotesApi.remove(quoteId);
    } catch {
      // Best-effort: the quote is already unbuildable, so route home regardless.
    }
    router.push('/');
  }, [quoteId, discardingOrphan, router]);

  const discardDraft = useCallback(async () => {
    try {
      await quotingQuotesApi.remove(quoteId);
    } catch {
      // Best-effort: even if the delete fails (e.g. it is the deal's last quote),
      // return to the chooser, which re-creates one when the deal has none.
    }
    router.push(`/quoting/build?dealId=${encodeURIComponent(dealId)}`);
  }, [quoteId, dealId, router]);

  // Submit, export and preview all read the saved quote on the server, so flush the draft first.
  const saveNow = useCallback(async () => {
    const at = contextLoadedAt || new Date().toISOString();
    await quotingQuotesApi.put({ quoteId, payload: draftPayload, contextLoadedAt: at });
    lastSavedKey.current = JSON.stringify({ payload: draftPayload, contextLoadedAt });
    setSaveStatus('saved');
  }, [quoteId, draftPayload, contextLoadedAt]);

  const submitForApproval = useCallback(async (selfApprove: boolean) => {
    if (submitting) return;
    setSubmitting(true);
    setApprovalError(null);
    try {
      await saveNow();
      const submitted = await quotingApprovalsApi.submit({ quoteId, buildId });
      // Self-approval is the owner deciding their own submission; the server records it as flagged.
      setApproval(submitted);
      if (selfApprove) setApproval(await quotingApprovalsApi.decide(submitted.buildRowId, { decision: 'approve' }));
    } catch (err) {
      setApprovalError(err instanceof Error ? err.message : 'Could not submit for approval.');
    } finally {
      setSubmitting(false);
    }
  }, [submitting, saveNow, quoteId, buildId]);

  const refreshApproval = useCallback(async () => {
    if (!approval) return;
    try {
      const result = await quotingApprovalsApi.get(approval.buildRowId);
      setApproval(result);
    } catch (err) {
      setApprovalError(err instanceof Error ? err.message : 'Could not refresh the approval.');
    }
  }, [approval]);

  const loadVersions = useCallback(() => {
    setExportVersionsError(null);
    quotingExportApi
      .versions(dealId, quoteId)
      .then(setExportVersions)
      .catch((err) =>
        setExportVersionsError(err instanceof Error ? err.message : 'Could not load the exported PDF history.'),
      );
  }, [dealId, quoteId]);

  useEffect(() => {
    loadVersions();
  }, [loadVersions]);

  const exportPdf = useCallback(async () => {
    if (exportPhase || exportResult) return;
    setExportError(null);
    setExportPhase('rendering');
    // Best-effort step feedback: the export is one request, so advance to the
    // upload phase after a short delay while it is in flight.
    const toUploading = setTimeout(() => setExportPhase('uploading'), 1500);
    try {
      await saveNow();
      const result = await quotingExportApi.export({ quoteId, buildId });
      setExportResult(result);
      // This buildId is spent. It is autosaved into the draft, so reopening the
      // quote tomorrow would restore it and the next export would hit the
      // route's idempotency short-circuit — returning THIS PDF, with a success
      // banner, however much the rep had edited since. Rotate now so the next
      // export claims a new row and allocates the next version. retryAttach
      // keeps working against the build that was actually exported, below.
      exportedBuildId.current = buildId;
      setBuildId(newBuildId());
      loadVersions();
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Could not export the PDF.');
    } finally {
      clearTimeout(toUploading);
      setExportPhase(null);
    }
  }, [exportPhase, exportResult, saveNow, loadVersions, quoteId, buildId]);

  const previewPdf = useCallback(async () => {
    if (previewing) return;
    setPreviewError(null);
    setPreviewing(true);
    try {
      await saveNow();
      const blob = await quotingExportApi.previewBlob(quoteId);
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank', 'noopener,noreferrer');
      // Revoke after a delay so the new tab has time to load the blob.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : 'Could not render the preview.');
    } finally {
      setPreviewing(false);
    }
  }, [previewing, saveNow, quoteId]);

  const retryAttach = useCallback(async () => {
    if (retrying) return;
    setRetrying(true);
    setExportError(null);
    try {
      // The build that produced the PDF, not the fresh one minted after export.
      const result = await quotingExportApi.retryAttach(exportedBuildId.current ?? buildId);
      setExportResult((current) =>
        current ? { ...current, attached: result.attached, attachError: result.attachError ?? null } : current,
      );
      if (!result.attached && result.attachError) setExportError(result.attachError);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Could not attach the PDF.');
    } finally {
      setRetrying(false);
    }
  }, [retrying, buildId]);

  if (loading) return <BuilderSkeleton />;
  if (orphaned) {
    return <OrphanedDraft onDiscard={() => void discardOrphanedDraft()} discarding={discardingOrphan} />;
  }
  if (loadError || !context || !evaluation || !template) {
    return <LoadError message={loadError || 'No evaluation result was returned.'} onRetry={retry} />;
  }

  // Where the open one-off draft renders among the canvas sections: before the
  // first rendered key whose order position is at or past the insertion index.
  const draftRenderPos =
    composerIndex === null
      ? renderedKeys.length
      : renderedKeys.filter((key) => order.indexOf(key) < composerIndex).length;
  const previewCount = resolvedSections.length + (composerOpen ? 1 : 0);
  const showPicker = Boolean(context.template && context.templates && context.templates.length > 0);

  // ── Approval gate ──────────────────────────────────────────────────
  const approvalCtx = context.approval;
  const hasOverride =
    Object.keys(overrides).length > 0 ||
    Object.keys(edits).length > 0 ||
    Object.keys(customSections).length > 0;
  // The approval amount is the total contract value.
  const lineItemTotal = quoteTermTotals(context.lineItems).tcv;
  const approvalConfig: ApprovalConfig = {
    configured: approvalCtx?.configured ?? false,
    requireApprovalAlways: approvalCtx?.requireApprovalAlways ?? false,
    requireApprovalOnOverride: approvalCtx?.requireApprovalOnOverride ?? false,
    thresholdAmount: approvalCtx?.thresholdAmount ?? null,
    chain: [],
    hasApprovers: (approvalCtx?.chainLabels?.length ?? 0) > 0,
  };
  const trigger = evaluateTriggers(approvalConfig, { amount: lineItemTotal, hasOverride });
  // The discount trigger is decided server-side (it needs the deal's latest
  // pricing run) and arrives as a ready reason string; fold it into the
  // strip so a deep engine discount routes to approval like an edited section.
  const discountReason = approvalCtx?.discountReason ?? null;
  const triggerReasons = discountReason ? [...trigger.reasons, discountReason] : trigger.reasons;
  const triggerRequired = trigger.required || discountReason !== null;
  // The server compares the approved content hash with the saved quote's current hash (a client
  // cannot reproduce it: the hash covers live line items and header fields).
  const canSelfApprove = currentUserRole === 'APPROVER' || currentUserRole === 'ADMIN';
  const contentMatchesApproval =
    (approval?.snapshot as { approvalCurrent?: boolean } | null)?.approvalCurrent === true;

  let approvalStripState: ApprovalStripState | null = null;
  let approvalGateBlocks = false;
  if (approvalCtx?.configured && triggerRequired) {
    const state = approval?.approvalState;
    if (state === 'PENDING_APPROVAL') {
      const step = approval?.steps.find((s) => s.stepOrder === approval.currentStepOrder);
      approvalStripState = { kind: 'pending', waitingOn: step?.approverLabel ?? 'an approver' };
      approvalGateBlocks = true;
    } else if (state === 'APPROVED' && contentMatchesApproval) {
      approvalStripState = { kind: 'approved' };
      approvalGateBlocks = false;
    } else if (state === 'APPROVED' && !contentMatchesApproval) {
      approvalStripState = { kind: 'invalidated' };
      approvalGateBlocks = true;
    } else if (state === 'REJECTED') {
      const rejected = approval?.steps.find((s) => s.state === 'REJECTED');
      approvalStripState = {
        kind: 'rejected',
        reason: rejected?.reason ?? 'No reason was given.',
        anchor: rejected?.sectionAnchor ?? null,
      };
      approvalGateBlocks = true;
    } else {
      approvalStripState = {
        kind: 'needs-approval',
        reasons: triggerReasons,
        chainLabels: approvalCtx.chainLabels,
      };
      approvalGateBlocks = true;
    }
  }
  const actionsDisabled =
    switching || order.length === 0 || title.trim().length === 0 || approvalGateBlocks;
  const exportDisabled =
    exportPhase !== null || exportResult !== null || actionsDisabled;
  const currency = context.deal.deal_currency_code || 'USD';
  const headerContext: HeaderContext = {
    deal: context.deal,
    company: context.company,
    currency,
    validUntil,
    quoteDate: todayIso(),
    lineItems: context.lineItems,
  };

  const styleLocked = (context.styleLocked ?? false) && currentUserRole !== 'ADMIN';
  const paperVars = styleCssVars(style) as React.CSSProperties;
  const insertOrderIndexForGap = (gap: number): number =>
    gap === 0 ? 0 : order.indexOf(renderedKeys[gap - 1]) + 1;

  return (
    <div className="space-y-6">
      {switchPrompt && (
        <div
          className="rounded-lg border border-warning bg-warning-muted p-4"
          role="alertdialog"
          aria-label="Confirm template switch"
          data-testid="switch-confirm"
        >
          <p className="text-sm font-medium text-warning">
            Switching templates will discard your section changes on this quote (toggles, edits, custom
            sections, and reordering). Continue?
          </p>
          <div className="mt-3 flex items-center gap-2">
            <button
              type="button"
              onClick={() => void switchTemplate(switchPrompt)}
              className="inline-flex items-center rounded-md bg-warning px-3 py-1.5 text-sm font-medium text-white hover:bg-warning/90"
              data-testid="switch-confirm-yes"
            >
              Switch and discard changes
            </button>
            <button
              type="button"
              onClick={() => setSwitchPrompt(null)}
              className="inline-flex items-center rounded-md px-3 py-1.5 text-sm font-medium text-foreground-secondary hover:bg-background-secondary"
              data-testid="switch-confirm-cancel"
            >
              Keep my changes
            </button>
          </div>
        </div>
      )}

      <DraftStatusBar
        saveStatus={saveStatus}
        draftRestoredAt={draftRestoredAt}
        contextLoadedAt={contextLoadedAt}
        refreshing={refreshing}
        refreshNote={refreshNote}
        onRefresh={() => void refreshContext()}
        onDiscard={() => void discardDraft()}
      />

      {pendingRefresh && (
        <RefreshDiffPanel
          diff={pendingRefresh.diff}
          onApply={applyRefresh}
          onKeep={() => setPendingRefresh(null)}
        />
      )}

      <DealHeader context={context} termCheck={termCheck} linesHref={`/quoting/build/lines?dealId=${encodeURIComponent(dealId)}&quoteId=${encodeURIComponent(quoteId)}`} />

      <div className="grid grid-cols-1 gap-6 min-[1100px]:grid-cols-[400px_minmax(0,1fr)]">
        {/* ── Control column ─────────────────────────────────────────── */}
        <div className="self-start rounded-lg border border-border bg-surface min-[1100px]:sticky min-[1100px]:top-6">
          <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
            <div className="min-w-0">
              <p className="text-xs font-medium uppercase tracking-wide text-foreground-muted">Quote</p>
              {editingName ? (
                <input
                  type="text"
                  autoFocus
                  value={nameDraft}
                  disabled={savingName}
                  maxLength={120}
                  aria-label="Quote name"
                  data-testid="builder-quote-name-input"
                  onChange={(event) => setNameDraft(event.target.value)}
                  onBlur={() => void commitName()}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      void commitName();
                    } else if (event.key === 'Escape') {
                      event.preventDefault();
                      setNameDraft(name);
                      setEditingName(false);
                    }
                  }}
                  className="w-full rounded-md border border-border bg-surface px-2 py-1 text-sm font-semibold text-foreground focus:border-accent focus:outline-none disabled:opacity-50"
                />
              ) : (
                <button
                  type="button"
                  data-testid="builder-quote-name"
                  onClick={() => {
                    setNameDraft(name);
                    setEditingName(true);
                  }}
                  className="group flex w-full min-w-0 max-w-full items-center gap-1.5 text-left"
                  title="Rename this quote"
                >
                  <span className="truncate text-sm font-semibold text-foreground">{name}</span>
                  <Pencil
                    className="h-3.5 w-3.5 shrink-0 text-foreground-muted opacity-0 transition-opacity group-hover:opacity-100"
                    aria-hidden="true"
                  />
                </button>
              )}
            </div>
            <span className="flex shrink-0 items-center gap-2 text-sm font-medium text-foreground">
              <button
                type="button"
                role="switch"
                aria-checked={primary}
                aria-label="Primary quote for this deal"
                data-testid="primary-toggle"
                onClick={() => {
                  if (!primary) {
                    setPrimary(true);
                    void quotingQuotesApi.setPrimary(quoteId).catch(() => setPrimary(false));
                  }
                }}
                className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-accent focus:ring-offset-2 ${
                  primary ? 'bg-accent' : 'bg-background-secondary'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-surface transition-transform ${
                    primary ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
              Primary quote for this deal
            </span>
          </div>
          <div className="flex border-b border-border" role="tablist" aria-label="Builder controls">
            <TabButton
              active={activeTab === 'sections'}
              onClick={() => setActiveTab('sections')}
              icon={<Layers className="h-4 w-4" aria-hidden="true" />}
              label="Sections"
              testId="tab-sections"
            />
            <TabButton
              active={activeTab === 'style'}
              onClick={() => setActiveTab('style')}
              icon={<Palette className="h-4 w-4" aria-hidden="true" />}
              label="Style"
              testId="tab-style"
            />
            <TabButton
              active={activeTab === 'details'}
              onClick={() => setActiveTab('details')}
              icon={<SlidersHorizontal className="h-4 w-4" aria-hidden="true" />}
              label="Details"
              testId="tab-details"
            />
          </div>

          <div className="p-4">
            {activeTab === 'sections' && (
              <div data-testid="panel-sections">
                <h2 className="text-sm font-medium text-foreground-secondary mb-3">
                  Sections come from the {template.name} template. Toggle optional sections, edit,
                  reorder, or add a one-off section — every change is recorded on the quote for audit.
                </h2>
                <ul className="space-y-3">
                  {order.map((key) => {
                    const custom = customSections[key];
                    if (custom) {
                      return (
                        <CustomRow
                          key={key}
                          custom={custom}
                          onRemove={() => removeCustom(key)}
                          drag={dragPropsFor(key)}
                        />
                      );
                    }
                    const section = libraryById.get(key);
                    if (!section) return null;
                    return (
                      <SectionRow
                        key={key}
                        section={section}
                        selected={isSelected(key)}
                        mandatory={mandatorySet.has(key)}
                        overridden={overrides[key] !== undefined}
                        edited={edits[key] !== undefined}
                        onToggle={(selected) => toggleSection(key, selected)}
                        drag={dragPropsFor(key)}
                      />
                    );
                  })}
                  <li>
                    <button
                      type="button"
                      onClick={() => {
                        setComposerIndex(null);
                        setComposerOpen(true);
                      }}
                      disabled={composerOpen}
                      className="flex w-full items-center justify-center gap-1 rounded-lg border border-dashed border-border bg-surface px-4 py-3 text-sm font-medium text-foreground-secondary hover:border-border hover:text-foreground disabled:opacity-50"
                      data-testid="open-composer"
                    >
                      <Plus className="h-4 w-4" aria-hidden="true" />
                      {composerOpen
                        ? 'Writing a custom section on the preview…'
                        : 'Add a custom section for this quote'}
                    </button>
                  </li>
                </ul>

                {availableSections.length > 0 && (
                  <div className="mt-6" data-testid="available-sections">
                    <h3 className="text-sm font-medium text-foreground-secondary mb-2">
                      Available from the library — not in this template. Rules may have matched these,
                      but they are added only when you choose to include them.
                    </h3>
                    <ul className="space-y-2">
                      {availableSections.map((section) => (
                        <AvailableRow
                          key={section.sectionId}
                          section={section}
                          onAdd={() => addFromLibrary(section.sectionId)}
                        />
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

            {activeTab === 'style' && (
              <StylePanel style={style} locked={styleLocked} onChange={setStyle} />
            )}

            {activeTab === 'details' && (
              <div data-testid="quote-details">
                <h2 className="text-sm font-medium text-foreground-secondary mb-3">
                  Set the quote details that appear on the customer-facing quote.
                </h2>
                <div className="grid grid-cols-1 gap-4">
                  <div>
                    <label htmlFor="quote-title" className="block text-xs font-medium text-foreground-secondary mb-1">
                      Quote title
                    </label>
                    <input
                      id="quote-title"
                      data-testid="quote-title-input"
                      type="text"
                      value={title}
                      maxLength={200}
                      onChange={(event) => setTitle(event.target.value)}
                      className="w-full rounded-md border border-border px-3 py-2 text-sm text-foreground focus:border-accent focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="quote-valid-until" className="block text-xs font-medium text-foreground-secondary mb-1">
                      Valid until
                    </label>
                    <input
                      id="quote-valid-until"
                      data-testid="quote-valid-until-input"
                      type="date"
                      value={validUntil}
                      onChange={(event) => setValidUntil(event.target.value)}
                      className="w-full rounded-md border border-border px-3 py-2 text-sm text-foreground focus:border-accent focus:outline-none"
                    />
                    {isAfterCloseDate(validUntil, context.deal.closedate) && (
                      <p
                        className="mt-1 flex items-start gap-1 text-xs text-foreground-secondary"
                        data-testid="valid-until-warning"
                      >
                        <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
                        The valid-until date is after the deal&apos;s close date — confirm this is intended.
                      </p>
                    )}
                  </div>
                  <div>
                    <label htmlFor="quote-comments" className="block text-xs font-medium text-foreground-secondary mb-1">
                      Comments (internal note, added to the deal timeline)
                    </label>
                    <textarea
                      id="quote-comments"
                      data-testid="quote-comments-input"
                      value={comments}
                      rows={2}
                      onChange={(event) => setComments(event.target.value)}
                      placeholder="Optional note recorded on the deal timeline for your team."
                      className="w-full rounded-md border border-border px-3 py-2 text-sm text-foreground focus:border-accent focus:outline-none"
                    />
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* ── Document canvas ────────────────────────────────────────── */}
        <div className="group/canvas">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface px-4 py-2" data-testid="canvas-bar">
            {showPicker ? (
              <TemplatePicker current={template} templates={context.templates!} onPick={pickTemplate} />
            ) : (
              <p className="text-sm font-semibold text-foreground" data-testid="current-template">
                {template.name} <span className="font-normal text-foreground-muted">· v{template.version}</span>
              </p>
            )}
            <p className="text-xs text-foreground-muted">
              What you see on this page is exactly what the exported PDF renders.
            </p>
          </div>

          <div className="rounded-lg bg-background-secondary p-6">
            <div
              ref={paperRef}
              className={`relative mx-auto rounded-md shadow-lg ring-1 ring-border ${presetClass(style)}`}
              data-testid="quote-preview"
              // overflow:visible so hover controls/page guides aren't clipped by
              // the look's overflow:hidden; the look CSS owns width/padding/bg/font.
              style={{ ...paperVars, overflow: 'visible' }}
            >
              {pageGuides.map((y, i) => (
                <div
                  key={i}
                  aria-hidden="true"
                  data-testid={`page-guide-${i + 1}`}
                  className="pointer-events-none absolute inset-x-0 z-10"
                  style={{ top: y }}
                >
                  <div className="border-t border-dashed border-border" />
                  <span className="absolute right-1 -top-2 rounded bg-white/90 px-1 text-[9px] font-medium uppercase tracking-wide text-foreground-muted">
                    Page {i + 2} starts here
                  </span>
                </div>
              ))}
              <QuoteLogo />
              {style.showLogo && (
                <div className="q-brand" data-testid="canvas-logo">
                  {context.company.name || 'Quote'}
                </div>
              )}
              <div className="q-titlewrap">
                <h1 className="q-title" data-testid="canvas-title">
                  {title.trim() || 'Untitled quote'}
                </h1>
              </div>

              <QuoteDocument
                columnConfig={template.columnConfig}
                headerConfig={template.headerConfig}
                lineItems={context.lineItems}
                header={headerContext}
              />

              {previewCount > 0 ? (
                <>
                  {renderedKeys.map((key, i) => {
                    const gapIndex = insertOrderIndexForGap(i);
                    const custom = customSections[key];
                    const section = custom ? null : libraryById.get(key);
                    const editedHtml = custom ? undefined : edits[key];
                    return (
                      <React.Fragment key={key}>
                        {composerOpen && draftRenderPos === i && (
                          <DraftSection
                            name={composerName}
                            onName={setComposerName}
                            tokens={tokens}
                            onSave={confirmComposer}
                            onCancel={cancelComposer}
                          />
                        )}
                        <InsertPoint
                          index={i}
                          available={availableSections}
                          onInsertSection={(id) => insertAtOrderIndex(id, gapIndex)}
                          onInsertCustom={() => openComposerAt(gapIndex)}
                        />
                        <CanvasSection
                          testId={key}
                          name={custom ? custom.name : section!.name}
                          html={custom ? custom.html : editedHtml ?? section!.html}
                          customized={custom ? true : editedHtml !== undefined}
                          editing={editingKey === key}
                          editable
                          removable={Boolean(custom)}
                          mandatory={!custom && mandatorySet.has(key)}
                          canMoveUp={i > 0}
                          canMoveDown={i < renderedKeys.length - 1}
                          tokens={tokens}
                          drag={dragPropsFor(key)}
                          onStartEdit={() => startEdit(key)}
                          onDoneEdit={(html) => commitEdit(key, html)}
                          onRevert={() => revertEdit(key)}
                          onRemove={() => removeCustom(key)}
                          onMoveUp={() => moveRendered(renderedKeys, key, -1)}
                          onMoveDown={() => moveRendered(renderedKeys, key, 1)}
                        />
                      </React.Fragment>
                    );
                  })}
                  {composerOpen && draftRenderPos >= renderedKeys.length && (
                    <DraftSection
                      name={composerName}
                      onName={setComposerName}
                      tokens={tokens}
                      onSave={confirmComposer}
                      onCancel={cancelComposer}
                    />
                  )}
                  <InsertPoint
                    index={renderedKeys.length}
                    available={availableSections}
                    onInsertSection={(id) => insertAtOrderIndex(id, order.length)}
                    onInsertCustom={() => openComposerAt(order.length)}
                  />
                </>
              ) : (
                <>
                  <InsertPoint
                    index={0}
                    available={availableSections}
                    onInsertSection={(id) => insertAtOrderIndex(id, order.length)}
                    onInsertCustom={() => openComposerAt(order.length)}
                  />
                  <p className="text-sm text-foreground-muted">
                    No sections are selected — the quote body will be empty.
                  </p>
                </>
              )}

              <section
                className="mt-10 border-t border-border pt-4"
                data-testid="quote-signature"
              >
                <h2 className="mb-6 text-xs font-semibold uppercase tracking-wide text-foreground-muted">
                  Acceptance
                </h2>
                <div className="grid grid-cols-2 gap-8">
                  <div className="border-t border-border pt-1.5 text-xs text-foreground-muted">
                    Authorized signature
                  </div>
                  <div className="border-t border-border pt-1.5 text-xs text-foreground-muted">Date</div>
                </div>
              </section>
            </div>
          </div>
        </div>
      </div>

      {approvalStripState && (
        <ApprovalStrip
          state={approvalStripState}
          canSelfApprove={canSelfApprove}
          submitting={submitting}
          error={approvalError}
          onSubmit={() => void submitForApproval(false)}
          onSelfApprove={() => void submitForApproval(true)}
          onRefresh={() => void refreshApproval()}
        />
      )}

      {exportResult && (
        <div
          className={`rounded-lg border p-4 ${
            exportResult.attached ? 'border-success/40 bg-success-muted' : 'border-warning bg-warning-muted'
          }`}
          data-testid="export-result"
        >
          <div className="flex items-center gap-2">
            {exportResult.attached ? (
              <CheckCircle2 className="h-5 w-5 text-success" aria-hidden="true" />
            ) : (
              <AlertTriangle className="h-5 w-5 text-warning" aria-hidden="true" />
            )}
            <p
              className={`font-medium ${exportResult.attached ? 'text-success' : 'text-warning'}`}
            >
              {exportResult.attached
                ? 'The quote PDF was exported and attached to the deal.'
                : 'The quote PDF was rendered but could not be attached to the deal yet.'}
              {exportResult.version != null && (
                <span className="ml-1 font-normal" data-testid="export-version">
                  This is version {exportResult.version}
                  {exportResult.version > 1 ? `, superseding version ${exportResult.version - 1}` : ''}.
                </span>
              )}
            </p>
          </div>
          {!exportResult.attached && exportResult.attachError && (
            <p className="mt-1 pl-7 text-sm text-warning" data-testid="export-attach-error">
              {exportResult.attachError}
            </p>
          )}
          {exportError && <p className="mt-2 pl-7 text-sm text-danger">{exportError}</p>}
          <div className="mt-3 flex flex-wrap items-center gap-4 pl-7">
            {exportResult.downloadUrl && (
              <a
                href={exportResult.downloadUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-sm font-medium text-success underline hover:text-success"
              >
                <FileText className="h-4 w-4" aria-hidden="true" />
                Download the PDF
              </a>
            )}
            {exportResult.attached && dealUrl(dealId) && (
              <a
                href={dealUrl(dealId)!}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-sm font-medium text-success underline hover:text-success"
              >
                <ExternalLink className="h-4 w-4" aria-hidden="true" />
                Open the deal in HubSpot
              </a>
            )}
            {!exportResult.attached && (
              <button
                type="button"
                onClick={retryAttach}
                disabled={retrying}
                className="inline-flex items-center gap-1 rounded-md bg-warning px-3 py-1.5 text-sm font-medium text-white hover:bg-warning/90 disabled:opacity-50"
                data-testid="export-retry-attach"
              >
                <RefreshCw className="h-3 w-3" aria-hidden="true" />
                {retrying ? 'Attaching…' : 'Retry attaching to the deal'}
              </button>
            )}
          </div>
        </div>
      )}

      {variableNamesError && (
        <InlineLoadError
          message={`The variable names could not be loaded, so only CRM paths are offered. ${variableNamesError}`}
          onRetry={() => setVariableNamesAttempt((attempt) => attempt + 1)}
          testId="variable-names-error"
        />
      )}

      {exportVersionsError && (
        <InlineLoadError
          message={`The exported PDF history could not be loaded. ${exportVersionsError}`}
          onRetry={loadVersions}
          testId="version-history-error"
        />
      )}

      {exportVersions.length > 0 && (
        <div className="rounded-lg border border-border bg-surface p-4" data-testid="version-history">
          <h2 className="text-sm font-semibold text-foreground">
            This deal has {exportVersions.length} exported quote version
            {exportVersions.length === 1 ? '' : 's'}.
          </h2>
          <ul className="mt-3 divide-y divide-border">
            {exportVersions.map((v) => (
              <li
                key={v.version}
                className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
                data-testid={`version-row-${v.version}`}
              >
                <div className="flex items-center gap-2">
                  <span className="font-medium text-foreground">Version {v.version}</span>
                  {v.current ? (
                    <span className="rounded-full bg-accent-light px-1.5 py-0.5 text-xs font-medium text-accent">
                      Current
                    </span>
                  ) : (
                    <span className="rounded-full bg-background-secondary px-1.5 py-0.5 text-xs font-medium text-foreground-muted">
                      Superseded
                    </span>
                  )}
                  {v.approvalHash && (
                    <span
                      className="inline-flex items-center gap-1 text-xs text-foreground-muted"
                      title={`Authorized against approved content ${v.approvalHash}`}
                    >
                      <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                      Approved
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-3 text-xs text-foreground-muted">
                  <span>
                    {v.exportedByName ? `${v.exportedByName} · ` : ''}
                    {relativeTime(v.exportedAt)}
                  </span>
                  {v.pdfAvailable ? (
                    <a
                      href={v.downloadUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-medium text-accent underline hover:text-accent"
                      data-testid={`version-download-${v.version}`}
                    >
                      <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                      Download
                    </a>
                  ) : (
                    <span
                      className="inline-flex items-center gap-1 text-foreground-muted"
                      data-testid={`version-pruned-${v.version}`}
                      title="The local copy was pruned to save space — the PDF is on the HubSpot deal."
                    >
                      <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                      Local file pruned — download it from the deal in HubSpot.
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="rounded-lg border border-border bg-surface p-4">
        <div className="flex flex-wrap items-center justify-end gap-3">
          {createError && <span className="mr-auto text-sm text-danger">{createError}</span>}
          {exportError && !exportResult && (
            <span className="mr-auto text-sm text-danger">{exportError}</span>
          )}
          {previewError && (
            <span className="mr-auto text-sm text-danger" data-testid="preview-error">
              {previewError}
            </span>
          )}
          <button
            type="button"
            onClick={previewPdf}
            disabled={previewing || actionsDisabled}
            className="inline-flex items-center gap-1 rounded-md border border-border px-4 py-2 text-sm font-medium text-foreground-secondary hover:bg-background-secondary disabled:opacity-50 disabled:cursor-not-allowed"
            data-testid="preview-pdf"
          >
            <FileText className="h-4 w-4" aria-hidden="true" />
            {previewing ? 'Rendering the preview…' : 'Preview the PDF'}
          </button>
          <button
            type="button"
            onClick={exportPdf}
            disabled={exportDisabled}
            className="inline-flex items-center rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent/90 disabled:opacity-50 disabled:cursor-not-allowed"
            data-testid="export-pdf"
          >
            {exportPhase === 'rendering'
              ? 'Rendering the PDF…'
              : exportPhase === 'uploading'
                ? 'Uploading to the deal…'
                : exportResult
                  ? 'PDF exported'
                  : 'Export the PDF and attach it to the deal'}
          </button>
        </div>

      </div>
    </div>
  );
}
