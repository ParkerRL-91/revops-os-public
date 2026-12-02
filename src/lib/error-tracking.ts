/**
 * Error Tracking — RevOps OS
 *
 * Optional Sentry integration. Graceful degradation — no errors if SENTRY_DSN not set
 * or @sentry/nextjs is not installed.
 *
 * Usage:
 *   import { captureException, setErrorContext } from "@/lib/error-tracking";
 *   setErrorContext({ orgId, userId });
 *   captureException(error);
 */

import { env } from "@/lib/env";

// ─── Sentry Module Type ────────────────────────────────────────

interface SentryLike {
  init(options: Record<string, unknown>): void;
  captureException(error: unknown): void;
  setContext(name: string, context: Record<string, unknown>): void;
  setUser(user: Record<string, unknown>): void;
  setTag(key: string, value: string): void;
}

let sentryInitialized = false;
let sentryModule: SentryLike | null = null;

async function getSentry(): Promise<SentryLike | null> {
  if (sentryModule) return sentryModule;
  if (!env.SENTRY_DSN) return null;

  try {
    // Dynamic import — will fail gracefully if @sentry/nextjs is not installed
    // Use variable to prevent TypeScript from resolving the module at compile time
    const pkg = "@sentry/nextjs";
    sentryModule = await import(pkg) as unknown as SentryLike;
    return sentryModule;
  } catch {
    return null;
  }
}

async function initSentry() {
  if (sentryInitialized) return;
  if (!env.SENTRY_DSN) return;

  const Sentry = await getSentry();
  if (!Sentry) return;

  try {
    Sentry.init({
      dsn: env.SENTRY_DSN,
      environment: env.NODE_ENV,
      tracesSampleRate: env.NODE_ENV === "production" ? 0.1 : 1.0,
      debug: false,
    });
    sentryInitialized = true;
  } catch {
    // Failed to initialize — that's fine
  }
}

/**
 * Capture an exception with optional context.
 */
export async function captureException(
  error: Error | unknown,
  context?: Record<string, unknown>
) {
  if (!env.SENTRY_DSN) return;

  try {
    await initSentry();
    const Sentry = await getSentry();
    if (!Sentry) return;
    if (context) {
      Sentry.setContext("extra", context);
    }
    Sentry.captureException(error);
  } catch {
    // Sentry not available — swallow silently
  }
}

/**
 * Set user/org context for subsequent error reports.
 */
export async function setErrorContext(context: {
  orgId?: string;
  userId?: string;
  role?: string;
}) {
  if (!env.SENTRY_DSN) return;

  try {
    await initSentry();
    const Sentry = await getSentry();
    if (!Sentry) return;
    Sentry.setUser({
      id: context.userId,
    });
    Sentry.setTag("orgId", context.orgId || "unknown");
    if (context.role) Sentry.setTag("role", context.role);
  } catch {
    // Sentry not available
  }
}
