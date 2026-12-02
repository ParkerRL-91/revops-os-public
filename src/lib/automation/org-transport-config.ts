/**
 * Per-org transport config lookup
 *
 * `dispatchAlert()` falls back to global env vars (RESEND_API_KEY,
 * SLACK_WEBHOOK_URL) when no `transportConfig` is passed, which meant every
 * alert call site that omitted it silently ignored the org's configured
 * Slack webhook / email settings (`organizations.org_config`, set via
 * Settings → Notifications, `src/app/api/settings/notifications/route.ts`).
 *
 * Callers should load this once per org and pass it through to every
 * `dispatchAlert()` call for that org.
 */

import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import type { TransportConfig } from "./transports/types";

export async function loadOrgTransportConfig(orgId: string): Promise<TransportConfig> {
  const org = await db.query.organizations.findFirst({
    where: eq(schema.organizations.id, orgId),
  });

  const config = (org?.orgConfig as Record<string, unknown>) ?? {};
  const emailRecipients = typeof config.emailRecipients === "string" && config.emailRecipients.trim().length > 0
    ? config.emailRecipients.split(",").map((s) => s.trim()).filter(Boolean)
    : undefined;

  return {
    slackWebhookUrl: typeof config.slackWebhookUrl === "string" && config.slackWebhookUrl.trim().length > 0
      ? config.slackWebhookUrl
      : undefined,
    emailFrom: typeof config.emailFrom === "string" && config.emailFrom.trim().length > 0
      ? config.emailFrom
      : undefined,
    emailRecipients,
  };
}
