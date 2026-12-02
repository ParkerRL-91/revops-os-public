/**
 * Home-dashboard scratch notes, stored in the org-scoped quoting_notes table. A rep jots a short reminder that is
 * optionally tagged to a quote by its deal. Every read and write is owner-scoped
 * to the session user (see the routes); this module holds only the pure
 * validation, plain-text coercion, and serialization.
 *
 * The body is stored and rendered as PLAIN TEXT — it is never HTML. On write we
 * strip any angle-bracket markup and cap the length, and the Notes panel renders
 * it as a React text node (auto-escaped), so a note can never become a
 * stored-XSS surface the way a section body can.
 *
 * `color` drives the note's colored dot and is restricted to a small fixed set
 * of semantic tokens. Amber (`thread`) is deliberately NOT offered: per the
 * design system amber is reserved exclusively for the stitch (deviation), so it
 * never decorates a note dot.
 */
import type { quotingNotes } from "@/lib/db/quoting-schema";
import type { QuotingNote, QuotingNoteColor } from "./types";

type QuoteNote = typeof quotingNotes.$inferSelect;

export const NOTE_COLORS: readonly QuotingNoteColor[] = ["neutral", "accent", "good", "bad"];
export type NoteColor = QuotingNoteColor;
export const DEFAULT_NOTE_COLOR: NoteColor = "neutral";

export const NOTE_BODY_MAX_LENGTH = 2000;
const DEAL_NAME_MAX_LENGTH = 200;

export type FieldErrors = Record<string, string[]>;

export interface NormalizedNoteInput {
  body: string;
  color: NoteColor;
  dealId: string | null;
  dealName: string | null;
}

function pushError(errors: FieldErrors, field: string, message: string) {
  (errors[field] ??= []).push(message);
}

/** Coerce arbitrary input to safe plain text: no markup, tidy whitespace. */
function toPlainText(value: string): string {
  return value
    .replace(/<[^>]*>/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/[^\S\n]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function isNoteColor(value: unknown): value is NoteColor {
  return typeof value === "string" && (NOTE_COLORS as readonly string[]).includes(value);
}

/**
 * Validates and normalizes a note write. The body is required and capped; color
 * defaults to neutral and must be in the fixed set; dealName is kept only when a
 * dealId is present (a general note carries neither).
 */
export function validateNoteInput(body: unknown): { value?: NormalizedNoteInput; errors: FieldErrors } {
  const errors: FieldErrors = {};
  const input = (body ?? {}) as Record<string, unknown>;

  const rawBody = typeof input.body === "string" ? input.body : "";
  const text = toPlainText(rawBody);
  if (!text) {
    pushError(errors, "body", "A note cannot be empty.");
  } else if (text.length > NOTE_BODY_MAX_LENGTH) {
    pushError(errors, "body", `A note cannot exceed ${NOTE_BODY_MAX_LENGTH} characters.`);
  }

  let color: NoteColor = DEFAULT_NOTE_COLOR;
  if (input.color != null) {
    if (isNoteColor(input.color)) {
      color = input.color;
    } else {
      pushError(errors, "color", `Color must be one of: ${NOTE_COLORS.join(", ")}.`);
    }
  }

  const dealId =
    typeof input.dealId === "string" && input.dealId.trim() ? input.dealId.trim() : null;
  const dealName = dealId
    ? typeof input.dealName === "string" && input.dealName.trim()
      ? toPlainText(input.dealName).slice(0, DEAL_NAME_MAX_LENGTH)
      : null
    : null;

  if (Object.keys(errors).length) return { errors };
  return { value: { body: text, color, dealId, dealName }, errors };
}

export function toNoteSummary(row: QuoteNote): QuotingNote {
  const color = isNoteColor(row.color) ? row.color : DEFAULT_NOTE_COLOR;
  return {
    id: row.id,
    body: row.body,
    color,
    dealId: row.dealId,
    dealName: row.dealName,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
