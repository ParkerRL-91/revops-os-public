/**
 * Attaching an exported PDF to a HubSpot deal: upload to HubSpot Files, then a deal timeline
 * note referencing the file. Transient failures retry with exponential backoff; auth and
 * client errors do not, and exhaustion surfaces as a typed AttachError. An AttachError's message
 * is fixed, classified copy: HubSpot's raw body goes to the server log only, because the message
 * is persisted on the build and returned by the export, retry-attach and board routes.
 */
import { HubSpotApiError, HubSpotAuthError } from "@/lib/hubspot/client";
import { HUBSPOT_AUTH_EXPIRED_MESSAGE, hubspotErrorLogDetail } from "@/lib/hubspot/failure-copy";
import { HubSpotReconnectRequiredError, mapHubSpotError } from "@/lib/hubspot/quoting-scopes";

export const PDF_FOLDER = "/quotes";

export type AttachErrorCode = "attach_failed" | "auth";

export class AttachError extends Error {
  code: AttachErrorCode;
  attempts: number;
  constructor(code: AttachErrorCode, message: string, attempts: number) {
    super(message);
    this.name = "AttachError";
    this.code = code;
    this.attempts = attempts;
  }
}

const ATTACH_NOT_FOUND = "The deal or its file was not found in HubSpot, so the PDF was not attached. The deal may have been deleted or merged.";
const ATTACH_RATE_LIMITED = "HubSpot is rate limiting requests, so the PDF was not attached. Retry the attach in a minute.";
const ATTACH_FAILED = "HubSpot could not attach the PDF to the deal. Retry the attach, and check the HubSpot connection if it keeps failing.";

function attachFailureCopy(err: unknown): { code: AttachErrorCode; text: string } {
  const mapped = mapHubSpotError(err);
  if (mapped instanceof HubSpotAuthError) return { code: "auth", text: HUBSPOT_AUTH_EXPIRED_MESSAGE };
  if (mapped instanceof HubSpotReconnectRequiredError) return { code: "auth", text: mapped.message };
  if (mapped instanceof HubSpotApiError && mapped.status === 404) return { code: "attach_failed", text: ATTACH_NOT_FOUND };
  if (mapped instanceof HubSpotApiError && mapped.status === 429) return { code: "attach_failed", text: ATTACH_RATE_LIMITED };
  return { code: "attach_failed", text: ATTACH_FAILED };
}

/** Logs the raw failure server-side and returns an AttachError carrying only fixed copy. */
export function attachErrorFor(err: unknown, attempts: number): AttachError {
  if (err instanceof AttachError) return err;
  console.error("[quoting] PDF attach failed", hubspotErrorLogDetail(err));
  const copy = attachFailureCopy(err);
  return new AttachError(copy.code, copy.text, attempts);
}

export function attachFailure(err: unknown): { code: AttachErrorCode; message: string; attempts: number } {
  const typed = attachErrorFor(err, 1);
  return { code: typed.code, message: typed.message, attempts: typed.attempts };
}

export interface RetryOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function isRetryable(err: unknown): boolean {
  if (err instanceof HubSpotAuthError) return false;
  if (err instanceof HubSpotApiError) return err.status >= 500 || err.status === 429 || err.status === 408;
  return true;
}

export async function attachWithRetry<T>(op: () => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const maxAttempts = opts.maxAttempts ?? 3;
  const baseDelayMs = opts.baseDelayMs ?? 500;
  const sleep = opts.sleep ?? defaultSleep;
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await op();
    } catch (err) {
      lastError = err;
      if (!isRetryable(err)) throw attachErrorFor(err, attempt);
      if (attempt < maxAttempts) await sleep(baseDelayMs * 2 ** (attempt - 1));
    }
  }
  throw attachErrorFor(lastError, maxAttempts);
}

export function slugifyQuoteTitle(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/g, "");
  return slug || "quote";
}

export function pdfFileName(title: string, version: number): string {
  return `${slugifyQuoteTitle(title)}-v${version}.pdf`;
}

export function quoteNoteBody(title: string, version: number): string {
  return `Quote PDF exported and attached: ${title} (version ${version}).`;
}
