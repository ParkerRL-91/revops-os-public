/**
 * HTTP client for Apollo.
 *
 * Deliberately the same shape as src/lib/hubspot/client.ts — injectable fetch, sleep and jitter,
 * typed errors, exponential backoff, Retry-After, a retried body read — rather than a base class
 * extracted from it. At two providers, a shared abstraction would be guessing which parts are
 * common; the duplication is cheaper than the wrong seam. Revisit at provider three.
 *
 * Two things here are Apollo's and not HubSpot's:
 *
 * 1. CREDITS. Some endpoints spend real money. A request marked `billable` is never retried once
 *    it has reached Apollo, because a retry after a lost response is how you pay twice for one
 *    enrichment. Such a failure throws with `maybeCharged`, and the caller reconciles against the
 *    balance Apollo reports rather than assuming nothing was spent.
 * 2. Running out of credits is not a rate limit and not a transient error. It gets its own error
 *    class so a run stops and says so, instead of retrying its way through the backoff schedule.
 *
 * The API key never appears in an error message, a log line or a URL.
 */
import { RateLimiter, type RateLimiterOptions } from "@/lib/rate-limiter";

export const APOLLO_API_BASE = "https://api.apollo.io";

/**
 * Apollo's published per-minute ceiling varies by plan and it reports the real one in response
 * headers, which `lastRateLimit` below exposes. This is a conservative starting point that leaves
 * room for the account's other callers.
 */
export const APOLLO_MINUTE_LIMIT = { maxRequests: 50, windowMs: 60_000 } as const;
/** Enrichment is the expensive path; a slower bucket keeps a runaway loop cheap. */
export const APOLLO_ENRICH_LIMIT = { maxRequests: 20, windowMs: 60_000 } as const;

const DEFAULT_MAX_RETRIES = 4;
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_BACKOFF_MS = 30_000;
const MAX_RETRY_AFTER_MS = 60_000;
const RETRYABLE_STATUSES: ReadonlySet<number> = new Set([500, 502, 503, 504]);

/** Phrases Apollo uses when the account is out of credits rather than out of permission. */
const CREDIT_PHRASES = ["insufficient credit", "not enough credit", "credit limit", "out of credits", "exhausted your credit"];

export interface ApolloLimiters {
  general: RateLimiter;
  enrich: RateLimiter;
}

export interface ApolloClientOptions {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Jitter source for backoff; defaults to Math.random. */
  random?: () => number;
  /** Retries after the first attempt, for 429, 5xx and network errors. */
  maxRetries?: number;
  timeoutMs?: number;
  /** Share rate limiters with every client using this key (e.g. `org:${orgId}`). */
  limiterKey?: string;
  /** Explicit limiters (tests); otherwise shared by limiterKey, or per instance. */
  limiters?: ApolloLimiters;
  baseUrl?: string;
}

export interface ApolloRequestOptions {
  method?: string;
  body?: unknown;
  params?: Record<string, string>;
  limiter?: keyof ApolloLimiters;
  /**
   * True when a successful call spends credits. Such a request is not retried after it has been
   * sent, because Apollo may already have charged for work whose response was lost.
   */
  billable?: boolean;
}

/** What Apollo said about the account's limits on the last response. Null until a call is made. */
export interface ApolloRateLimitSnapshot {
  minuteLimit: number | null;
  minuteRemaining: number | null;
  hourRemaining: number | null;
  dayRemaining: number | null;
}

export class ApolloAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApolloAuthError";
  }
}

export class ApolloApiError extends Error {
  status: number;
  /** Apollo's own error string, where the body carried one. Never includes the key. */
  detail?: string;
  /**
   * True when the request reached Apollo and may have been billed before the failure. The caller
   * reconciles against the reported balance instead of assuming the credits are still there.
   */
  maybeCharged: boolean;
  constructor(message: string, status: number, opts: { detail?: string; maybeCharged?: boolean } = {}) {
    super(message);
    this.name = "ApolloApiError";
    this.status = status;
    this.detail = opts.detail;
    this.maybeCharged = opts.maybeCharged ?? false;
  }
}

/** A 429 that was not retried: retries exhausted, or a daily ceiling. */
export class ApolloRateLimitError extends ApolloApiError {
  retryAfterMs: number | null;
  constructor(message: string, opts: { retryAfterMs?: number | null; detail?: string } = {}) {
    super(message, 429, { detail: opts.detail });
    this.name = "ApolloRateLimitError";
    this.retryAfterMs = opts.retryAfterMs ?? null;
  }
}

/** The account is out of credits. Not transient, never retried: the run stops and says so. */
export class ApolloCreditError extends ApolloApiError {
  constructor(message: string, status: number, detail?: string) {
    super(message, status, { detail });
    this.name = "ApolloCreditError";
  }
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Retry-After as seconds or an HTTP date, in ms clamped to [0, 60s]; null if absent or invalid. */
export function parseRetryAfter(header: string | null | undefined, now: number = Date.now()): number | null {
  if (header == null) return null;
  const text = header.trim();
  if (!text) return null;
  let ms: number;
  if (/^\d+(\.\d+)?$/.test(text)) {
    ms = Math.round(Number(text) * 1000);
  } else {
    const at = /[a-z]/i.test(text) ? Date.parse(text) : NaN;
    if (Number.isNaN(at)) return null;
    ms = at - now;
  }
  return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, ms));
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Apollo puts its message under `error`, `error_message`, `message` or `errors[0]`. */
export function apolloErrorDetail(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const record = body as Record<string, unknown>;
  for (const key of ["error_message", "error", "message"]) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  const errors = record.errors;
  if (Array.isArray(errors)) {
    const first = errors.find((e) => typeof e === "string" && e.trim());
    if (typeof first === "string") return first.trim();
    const nested = errors.find((e) => typeof e === "object" && e !== null);
    if (nested) return apolloErrorDetail(nested);
  }
  return undefined;
}

/** True when a failure is about money rather than permission or shape. */
export function isCreditExhaustion(status: number, detail: string | undefined): boolean {
  if (!detail) return false;
  if (status !== 402 && status !== 403 && status !== 422) return false;
  const text = detail.toLowerCase();
  return CREDIT_PHRASES.some((phrase) => text.includes(phrase));
}

function numberHeader(headers: Headers, name: string): number | null {
  const raw = headers.get(name);
  if (raw == null) return null;
  const value = Number(raw.trim());
  return Number.isFinite(value) ? value : null;
}

function isNetworkError(err: unknown): boolean {
  if (err instanceof TypeError) return true;
  const name = (err as { name?: unknown } | null)?.name;
  return name === "AbortError" || name === "TimeoutError";
}

const sharedLimiters = new Map<string, ApolloLimiters>();

/** One limiter pair per key, so concurrent runs for the same org share one budget. */
export function getSharedApolloLimiters(key: string, opts: RateLimiterOptions = {}): ApolloLimiters {
  let limiters = sharedLimiters.get(key);
  if (!limiters) {
    limiters = {
      general: new RateLimiter(APOLLO_MINUTE_LIMIT.maxRequests, APOLLO_MINUTE_LIMIT.windowMs, opts),
      enrich: new RateLimiter(APOLLO_ENRICH_LIMIT.maxRequests, APOLLO_ENRICH_LIMIT.windowMs, opts),
    };
    sharedLimiters.set(key, limiters);
  }
  return limiters;
}

export class ApolloClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;
  private readonly maxRetries: number;
  private readonly timeoutMs: number;
  private readonly limiters: ApolloLimiters;
  /** What Apollo last said about this account's limits. Read by the sources page. */
  lastRateLimit: ApolloRateLimitSnapshot | null = null;

  constructor(apiKey: string, options: ApolloClientOptions = {}) {
    this.apiKey = apiKey;
    this.baseUrl = options.baseUrl ?? APOLLO_API_BASE;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.sleep = options.sleep ?? defaultSleep;
    this.random = options.random ?? Math.random;
    this.maxRetries = Math.max(0, options.maxRetries ?? DEFAULT_MAX_RETRIES);
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.limiters =
      options.limiters ??
      (options.limiterKey
        ? getSharedApolloLimiters(options.limiterKey, { sleep: options.sleep })
        : {
            general: new RateLimiter(APOLLO_MINUTE_LIMIT.maxRequests, APOLLO_MINUTE_LIMIT.windowMs, { sleep: options.sleep }),
            enrich: new RateLimiter(APOLLO_ENRICH_LIMIT.maxRequests, APOLLO_ENRICH_LIMIT.windowMs, { sleep: options.sleep }),
          });
  }

  /** Exponential backoff with jitter: min(30s, 1s * 2^attempt) + [0, 250) ms. */
  private backoff(attempt: number): number {
    return Math.min(MAX_BACKOFF_MS, 1000 * 2 ** attempt) + Math.floor(this.random() * 250);
  }

  private recordLimits(headers: Headers): void {
    this.lastRateLimit = {
      minuteLimit: numberHeader(headers, "x-rate-limit-minute"),
      minuteRemaining: numberHeader(headers, "x-minute-requests-left"),
      hourRemaining: numberHeader(headers, "x-hourly-requests-left"),
      dayRemaining: numberHeader(headers, "x-daily-requests-left"),
    };
  }

  async request<T>(path: string, options: ApolloRequestOptions = {}): Promise<T> {
    const url = new URL(path, this.baseUrl);
    if (options.params) for (const [k, v] of Object.entries(options.params)) url.searchParams.set(k, v);

    const limiter = this.limiters[options.limiter ?? (options.billable ? "enrich" : "general")];
    const method = options.method ?? "GET";
    const body = options.body === undefined ? undefined : JSON.stringify(options.body);
    const billable = options.billable === true;

    let attempt = 0;
    for (;;) {
      await limiter.acquire();

      let response: Response;
      try {
        response = await this.fetchImpl(url.toString(), {
          method,
          headers: {
            // Apollo authenticates on this header. It is never put in the URL, where it would
            // reach logs, nor into any error message below.
            "x-api-key": this.apiKey,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body,
          cache: "no-store",
          signal:
            typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
              ? AbortSignal.timeout(this.timeoutMs)
              : undefined,
        });
      } catch (err) {
        // A timeout on a billable call may mean Apollo did the work and we lost the answer.
        // Retrying would buy it twice.
        if (isNetworkError(err) && attempt < this.maxRetries && !billable) {
          await this.sleep(this.backoff(attempt));
          attempt++;
          continue;
        }
        const message = err instanceof Error ? err.message : String(err);
        throw new ApolloApiError(`Apollo request failed: ${message}`, 0, { maybeCharged: billable });
      }

      this.recordLimits(response.headers);

      if (response.status === 401) {
        await response.body?.cancel().catch(() => {});
        throw new ApolloAuthError("Apollo rejected the API key. Check the key on the sources page; it may have been rotated.");
      }

      if (response.status === 429) {
        const text = await response.text().catch(() => "");
        const detail = apolloErrorDetail(parseJson(text));
        const retryAfterMs = parseRetryAfter(response.headers.get("retry-after"));
        if (attempt >= this.maxRetries) {
          throw new ApolloRateLimitError(`Apollo rate limit exceeded after ${attempt + 1} attempts`, { retryAfterMs, detail });
        }
        limiter.pause(retryAfterMs ?? this.backoff(attempt));
        attempt++;
        continue;
      }

      if (!response.ok) {
        const text = await response.text().catch(() => "");
        const detail = apolloErrorDetail(parseJson(text));

        // Out of credits: not transient, so retrying only delays the message.
        if (isCreditExhaustion(response.status, detail)) {
          throw new ApolloCreditError(
            `Apollo reports the account is out of credits: ${detail}`,
            response.status,
            detail
          );
        }

        if (RETRYABLE_STATUSES.has(response.status) && attempt < this.maxRetries) {
          await this.sleep(this.backoff(attempt));
          attempt++;
          continue;
        }

        throw new ApolloApiError(
          `Apollo API error ${response.status}${detail ? `: ${detail}` : ""}`,
          response.status,
          // A 5xx means Apollo failed, so nothing was billed; anything else that got this far
          // may have done the work.
          { detail, maybeCharged: billable && !RETRYABLE_STATUSES.has(response.status) }
        );
      }

      if (response.status === 204) return undefined as T;

      // The body streams after the headers, so the connection can still drop while it is read.
      let text: string;
      try {
        text = await response.text();
      } catch (err) {
        if (isNetworkError(err) && attempt < this.maxRetries && !billable) {
          await this.sleep(this.backoff(attempt));
          attempt++;
          continue;
        }
        const message = err instanceof Error ? err.message : String(err);
        // A 200 whose body was lost is the clearest "we were charged and have nothing".
        throw new ApolloApiError(`Apollo request failed while reading the response: ${message}`, response.status, {
          maybeCharged: billable,
        });
      }

      try {
        return JSON.parse(text) as T;
      } catch {
        throw new ApolloApiError(
          `Apollo returned invalid JSON (status ${response.status}): ${text.slice(0, 200)}`,
          response.status,
          { maybeCharged: billable }
        );
      }
    }
  }
}
