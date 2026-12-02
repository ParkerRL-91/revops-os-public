/**
 * Environment Configuration — RevOps OS
 *
 * Validated, typed environment variables using Zod.
 * Fails fast at startup with clear error messages for missing required vars.
 *
 * Usage:
 *   import { env } from "@/lib/env";
 *   const dbUrl = env.DATABASE_URL;
 */

import { z } from "zod";

const envSchema = z.object({
  // ── Core ────────────────────────────────────────────────────────
  NODE_ENV: z
    .enum(["development", "production", "test"])
    .default("development"),

  // ── Database ────────────────────────────────────────────────────
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),

  // ── Auth ────────────────────────────────────────────────────────
  /** NextAuth / Auth.js secret for JWT signing */
  NEXTAUTH_SECRET: z.string().optional(),
  AUTH_SECRET: z.string().optional(),
  NEXTAUTH_URL: z.string().url().optional(),

  /** Token encryption key (hex-encoded 32-byte key) */
  TOKEN_ENCRYPTION_KEY: z.string().optional(),

  // ── HubSpot OAuth ───────────────────────────────────────────────
  HUBSPOT_CLIENT_ID: z.string().optional(),
  HUBSPOT_CLIENT_SECRET: z.string().optional(),

  // ── Redis / Cache ───────────────────────────────────────────────
  REDIS_URL: z.string().optional(),

  // ── Observability ───────────────────────────────────────────────
  SENTRY_DSN: z.string().url().optional(),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace"])
    .default("info"),

  // ── Cron / Scheduling ──────────────────────────────────────────
  CRON_SECRET: z.string().optional(),

  // ── Notifications ──────────────────────────────────────────────
  RESEND_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().default("RevOps OS <alerts@revops.local>"),
  SLACK_WEBHOOK_URL: z.string().url().optional(),

  // ── AI / LLM ───────────────────────────────────────────────────
  AI_PROVIDER: z.enum(["claude", "openai", "disabled"]).default("disabled"),
  AI_API_KEY: z.string().optional(),
  AI_MODEL: z.string().optional(), // e.g. "claude-sonnet-4-20250514", "gpt-4o"
  AI_BASE_URL: z.string().url().optional(), // for OpenAI-compatible endpoints (Ollama, etc.)
}).superRefine((data, ctx) => {
  // OAuth access/refresh tokens are encrypted using a key derived from one of
  // these vars (see src/lib/crypto.ts). Without one in production, encryption
  // would silently fall back to a hardcoded literal visible in source control.
  if (
    data.NODE_ENV === "production" &&
    !data.NEXTAUTH_SECRET &&
    !data.AUTH_SECRET &&
    !data.TOKEN_ENCRYPTION_KEY
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["NEXTAUTH_SECRET"],
      message:
        "At least one of NEXTAUTH_SECRET, AUTH_SECRET, or TOKEN_ENCRYPTION_KEY must be set in production.",
    });
  }
});

export type Env = z.infer<typeof envSchema>;

function validateEnv(): Env {
  // In test environments, provide minimal defaults so unit tests
  // that import modules depending on env don't crash
  const isTest = process.env.NODE_ENV === "test" || process.env.VITEST;

  // .env files commonly leave optional vars present but blank (KEY=). Treat
  // those the same as "unset" so z.string().url().optional() etc. don't choke
  // on an empty string, which Zod does not consider equivalent to undefined.
  const sanitizedEnv = Object.fromEntries(
    Object.entries(process.env).filter(([, value]) => value !== "")
  );

  const result = envSchema.safeParse(sanitizedEnv);

  if (!result.success) {
    if (isTest) {
      // Return a partial env with defaults for test — tests that need
      // real env vars should set them via vitest setup
      return {
        NODE_ENV: "test",
        DATABASE_URL: process.env.DATABASE_URL || "postgresql://test:test@localhost:5432/test",
        LOG_LEVEL: "info",
        EMAIL_FROM: "RevOps OS <alerts@revops.local>",
      } as Env;
    }

    const formatted = result.error.issues
      .map((issue) => `  - ${issue.path.join(".")}: ${issue.message}`)
      .join("\n");

    console.error(
      `\n❌ Invalid environment configuration:\n${formatted}\n\nCheck your .env file or environment variables.\n`
    );
    throw new Error("Invalid environment configuration");
  }

  return result.data;
}

export const env = validateEnv();
