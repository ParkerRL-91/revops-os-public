/**
 * Shared normalization for a builder-state payload. Extracted from the old drafts
 * route so the quotes endpoints reuse the exact same stored-XSS guard and 1MB cap:
 * every edited and custom section body is passed through sanitizeSectionHtml — the
 * same guard the create/export paths apply — and the serialized payload is capped
 * at ~1MB (routes reject over the limit with 413).
 */
import { sanitizeSectionHtml } from "./sanitize";
import { normalizeStyle, type QuotingStyleValues } from "./style";
import { normalizeStagedLines, type StagedLine } from "./staged-lines";

export const MAX_PAYLOAD_BYTES = 1_000_000;

export interface DraftPayload {
  templateId: string | null;
  templateVersion: number | null;
  buildId: string;
  overrides: Record<string, boolean>;
  edits: Record<string, string>;
  customSections: Record<string, { id: string; name: string; html: string }>;
  order: string[];
  details: { title: string; validUntil: string; comments: string };
  style?: QuotingStyleValues;
  /** Staged line items; absent until the rep opens the Line items tab. Outside the approval hash. */
  lines?: StagedLine[];
}

/** Coerces + sanitizes an untrusted payload into the stored draft shape. */
export function normalizePayload(raw: unknown): DraftPayload {
  const input = (raw ?? {}) as Record<string, unknown>;

  const overrides: Record<string, boolean> = {};
  if (input.overrides && typeof input.overrides === "object") {
    for (const [key, value] of Object.entries(input.overrides as Record<string, unknown>)) {
      if (typeof value === "boolean") overrides[key] = value;
    }
  }

  const edits: Record<string, string> = {};
  if (input.edits && typeof input.edits === "object") {
    for (const [key, value] of Object.entries(input.edits as Record<string, unknown>)) {
      if (typeof value === "string") edits[key] = sanitizeSectionHtml(value);
    }
  }

  const customSections: DraftPayload["customSections"] = {};
  if (input.customSections && typeof input.customSections === "object") {
    for (const [key, value] of Object.entries(input.customSections as Record<string, unknown>)) {
      const c = (value ?? {}) as Record<string, unknown>;
      customSections[key] = {
        id: typeof c.id === "string" ? c.id : key,
        name: typeof c.name === "string" ? c.name : "",
        html: sanitizeSectionHtml(typeof c.html === "string" ? c.html : ""),
      };
    }
  }

  const order = Array.isArray(input.order)
    ? input.order.filter((v): v is string => typeof v === "string")
    : [];

  const rawDetails = (input.details ?? {}) as Record<string, unknown>;
  const details = {
    title: typeof rawDetails.title === "string" ? rawDetails.title : "",
    validUntil: typeof rawDetails.validUntil === "string" ? rawDetails.validUntil : "",
    comments: typeof rawDetails.comments === "string" ? rawDetails.comments : "",
  };

  const lines = normalizeStagedLines(input.lines);

  return {
    templateId: typeof input.templateId === "string" ? input.templateId : null,
    templateVersion: typeof input.templateVersion === "number" ? input.templateVersion : null,
    buildId: typeof input.buildId === "string" ? input.buildId : "",
    overrides,
    edits,
    customSections,
    order,
    details,
    ...(input.style === undefined || input.style === null
      ? {}
      : { style: normalizeStyle(input.style) }),
    ...(lines === undefined ? {} : { lines }),
  };
}
