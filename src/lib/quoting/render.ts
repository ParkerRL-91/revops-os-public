/**
 * Server-side quote rendering helpers.
 *
 * The escaped path reuses the rules/tokens.ts parser (renderTemplate), which
 * is the single source of truth for conditional-block and {{token}}
 * resolution — but supplies escapeHtml so every interpolated value is
 * HTML-escaped: token values carry CRM-user-controlled data (dealname etc.), so
 * an unescaped substitution is stored XSS through the builder preview and the
 * hosted quote. Only the vetted section-library body markup passes through raw
 * (see QuotingSectionResult.html contract). Sharing the parser guarantees the raw
 * and escaped paths never disagree about which conditional branch a quote takes.
 */
import type { RuleContext } from "./rules/types";
import { renderTemplate, makeRenderValue } from "./rules/tokens";

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Resolve {{#if}} conditional blocks and {{token}} placeholders with every
 * interpolated value HTML-escaped. Delegates branch selection and token
 * resolution to the shared rules/tokens.ts parser; only the escaping differs from the
 * raw path. Throws on an invalid body so the caller can fail that section closed.
 */
export function substituteTokensEscaped(
  body: string,
  variables: Record<string, unknown>,
  context: RuleContext = {},
): string {
  return renderTemplate(body, variables, context, makeRenderValue(escapeHtml));
}

/**
 * HubSpot string properties cap at 65,536 characters; we chunk at 60k to leave
 * headroom. The frozen HTML spans two sections_html properties (the second holds overflow).
 */
export const HTML_CHUNK_SIZE = 60_000;

/** Splits rendered quote HTML into at most two property-sized chunks. Throws when it cannot fit. */
export function chunkSectionsHtml(html: string): { first: string; second: string | null } {
  if (html.length <= HTML_CHUNK_SIZE) return { first: html, second: null };
  if (html.length <= HTML_CHUNK_SIZE * 2) {
    return { first: html.slice(0, HTML_CHUNK_SIZE), second: html.slice(HTML_CHUNK_SIZE) };
  }
  throw new Error(
    `Rendered quote HTML is ${html.length} characters, which exceeds the ${HTML_CHUNK_SIZE * 2}-character capacity of the two sections_html properties. Deselect sections to shrink the quote.`,
  );
}

export interface TraceEntry {
  sectionId: string;
  matched: boolean;
  trace: string[];
  error?: string;
}

const TRACE_MAX_LENGTH = HTML_CHUNK_SIZE;
const TRACE_LINES_WHEN_TRUNCATED = 5;

/** Serializes the rule trace as JSON, degrading detail (never validity) to fit the property. */
export function serializeTrace(entries: TraceEntry[]): string {
  const full = JSON.stringify(entries);
  if (full.length <= TRACE_MAX_LENGTH) return full;
  const capped = JSON.stringify(
    entries.map((entry) => ({
      ...entry,
      trace:
        entry.trace.length > TRACE_LINES_WHEN_TRUNCATED
          ? [...entry.trace.slice(0, TRACE_LINES_WHEN_TRUNCATED), "… (truncated)"]
          : entry.trace,
    })),
  );
  if (capped.length <= TRACE_MAX_LENGTH) return capped;
  return JSON.stringify(
    entries.map(({ sectionId, matched }) => ({ sectionId, matched, trace: ["(truncated)"] })),
  );
}
