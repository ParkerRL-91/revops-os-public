/**
 * Structured Logger — RevOps OS
 *
 * Pino-based structured JSON logging with request tracing.
 * Dev mode: pretty-printed. Production: JSON for log aggregation tools.
 *
 * Usage:
 *   import { logger, createRequestLogger } from "@/lib/logger";
 *   logger.info({ orgId }, "Sync completed");
 *   const reqLog = createRequestLogger(request);
 *   reqLog.info("Processing request");
 */

import pino from "pino";
import { randomUUID } from "crypto";
import { env } from "@/lib/env";

const isDev = env.NODE_ENV !== "production";
const level = env.NODE_ENV === "development" ? "debug" : env.LOG_LEVEL;

export const logger = pino({
  level,
  ...(isDev
    ? {
        transport: {
          target: "pino-pretty",
          options: {
            colorize: true,
            translateTime: "HH:MM:ss",
            ignore: "pid,hostname",
          },
        },
      }
    : {}),
});

/**
 * Create a child logger with request context.
 * Adds requestId, method, and route to every log line.
 */
export function createRequestLogger(
  request: Request,
  extra?: Record<string, unknown>
) {
  const requestId =
    request.headers.get("x-request-id") || randomUUID().substring(0, 8);
  const url = new URL(request.url);

  return logger.child({
    requestId,
    method: request.method,
    route: url.pathname,
    ...extra,
  });
}

/**
 * Log an API request completion with duration.
 */
export function logRequestComplete(
  reqLogger: pino.Logger,
  status: number,
  startTime: number
) {
  const durationMs = Date.now() - startTime;
  const level = status >= 500 ? "error" : status >= 400 ? "warn" : "info";

  reqLogger[level]({ status, durationMs }, `${status} in ${durationMs}ms`);
}
