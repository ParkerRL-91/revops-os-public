import { NextRequest, NextResponse } from "next/server";
import { env } from "@/lib/env";
import { client } from "@/lib/db";
import { generateWeeklyDigest, postDigestToSlack } from "@/lib/notifications/slack-digest";
import { withCronLock } from "@/lib/cron/lock";
import { recordCronHeartbeat } from "@/lib/cron/heartbeat";

/**
 * GET /api/notifications/slack-digest
 *
 * Cron endpoint — generates the weekly Slack digest for every org that has
 * a Slack webhook configured (organizations.org_config.slackWebhookUrl) and
 * posts it. Secured via CRON_SECRET bearer token, same convention as the
 * other notification cron endpoints.
 */
export async function GET(request: NextRequest) {
  const cronSecret = env.CRON_SECRET;
  if (!cronSecret) {
    return NextResponse.json({ error: "CRON_SECRET not configured" }, { status: 500 });
  }

  const authHeader = request.headers.get("authorization");
  const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null;
  if (token !== cronSecret) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  await recordCronHeartbeat("/api/notifications/slack-digest").catch(() => {});

  try {
    const outcome = await withCronLock("notifications/slack-digest", async () => {
      const orgs = await client.unsafe(`
        SELECT id, org_config->>'slackWebhookUrl' AS "slackWebhookUrl"
        FROM organizations
        WHERE org_config->>'slackWebhookUrl' IS NOT NULL AND org_config->>'slackWebhookUrl' != ''
      `);

      const results: { orgId: string; status: "sent" | "error"; error?: string }[] = [];

      for (const org of orgs) {
        const orgId = org.id as string;
        const webhookUrl = org.slackWebhookUrl as string;

        try {
          const digest = await generateWeeklyDigest(orgId);
          const sent = await postDigestToSlack(webhookUrl, digest.blocks);
          results.push(sent.success ? { orgId, status: "sent" } : { orgId, status: "error", error: sent.error });
        } catch (err) {
          results.push({ orgId, status: "error", error: err instanceof Error ? err.message : "Digest generation failed" });
        }
      }

      return { success: true as const, orgsProcessed: orgs.length, results };
    });

    if ("skipped" in outcome) {
      return NextResponse.json({ skipped: true, reason: "another slack-digest tick is in progress" });
    }
    return NextResponse.json(outcome);
  } catch (e) {
    console.error("Slack digest cron failed:", e);
    return NextResponse.json({ error: "Slack digest failed" }, { status: 500 });
  }
}
