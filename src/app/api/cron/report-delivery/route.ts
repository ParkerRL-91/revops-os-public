import { NextRequest, NextResponse } from "next/server";
import { db, client, schema } from "@/lib/db";
import { and, eq } from "drizzle-orm";
import { buildRecipeQuery, describeRecipeSqlError } from "@/lib/recipes/engine";
import { executeRecipeQuery } from "@/lib/recipes/execute";
import { parseRecipeConfig } from "@/lib/recipes/config-schema";
import { computeNextRun } from "@/lib/data-quality/engine";
import { sendDeliveryEmail } from "@/lib/dashboard/schedule-engine";
import { resolveReportConfig } from "@/app/api/reports/[id]/run/route";
import { isRecipeBackedReport } from "@/lib/reports/source";
import { withCronLock } from "@/lib/cron/lock";
import { recordCronHeartbeat } from "@/lib/cron/heartbeat";
import { env } from "@/lib/env";

/**
 * A report's schedule is "due" once `computeNextRun(cron, lastRunAt)` — the
 * next fire time after its last scheduled run — has arrived. Reports that
 * have never run on a schedule before (lastScheduleRunAt == null) are due
 * immediately once enabled, matching the recipe/data-quality cron behavior.
 */
export function isReportDue(
  report: { scheduleEnabled: boolean; scheduleCron: string | null; lastScheduleRunAt: Date | null },
  now: Date
): boolean {
  if (!report.scheduleEnabled || !report.scheduleCron) return false;
  if (!report.lastScheduleRunAt) return true;

  const nextRun = computeNextRun(report.scheduleCron, report.lastScheduleRunAt);
  if (!nextRun) return false;
  return nextRun <= now;
}

function buildReportEmail(opts: {
  reportName: string;
  description: string | null;
  rowCount: number;
  reportUrl: string;
  deliveredAt: Date;
}): { subject: string; html: string } {
  const dateStr = opts.deliveredAt.toLocaleDateString("en-US", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });

  const subject = `${opts.reportName} -- ${dateStr}`;

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff;">
      <div style="background: #1e293b; color: white; padding: 16px 24px; border-radius: 8px 8px 0 0;">
        <h1 style="margin: 0; font-size: 18px; font-weight: 600;">${opts.reportName}</h1>
        <p style="margin: 4px 0 0; font-size: 13px; opacity: 0.8;">${dateStr}</p>
      </div>
      <div style="border: 1px solid #e2e8f0; border-top: none; padding: 24px; border-radius: 0 0 8px 8px;">
        ${opts.description ? `<p style="margin: 0 0 16px; color: #475569; font-size: 14px;">${opts.description}</p>` : ""}
        <p style="margin: 0 0 16px; color: #64748b; font-size: 13px;">
          Your scheduled report ran successfully with ${opts.rowCount} row${opts.rowCount === 1 ? "" : "s"}.
        </p>
        <a href="${opts.reportUrl}" style="display: inline-block; background: #3b82f6; color: white; padding: 10px 20px; border-radius: 6px; text-decoration: none; font-size: 14px; font-weight: 500;">
          View Report
        </a>
        <p style="margin: 24px 0 0; color: #94a3b8; font-size: 11px;">
          Sent by RevOps OS &middot; <a href="${opts.reportUrl}" style="color: #94a3b8;">Manage reports</a>
        </p>
      </div>
    </div>
  `;

  return { subject, html };
}

async function runReportDeliveryCron(request: NextRequest) {
  const cronSecret = env.CRON_SECRET;
  if (!cronSecret) {
    return NextResponse.json({ error: "CRON_SECRET not configured" }, { status: 500 });
  }

  const authHeader = request.headers.get("authorization");
  const token = authHeader?.replace("Bearer ", "");
  if (token !== cronSecret) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  await recordCronHeartbeat("/api/cron/report-delivery").catch(() => {});

  const locked = await withCronLock("cron/report-delivery", () => executeReportDeliveryCron());
  if ("skipped" in locked) {
    return NextResponse.json({ skipped: true, reason: "another report delivery tick is in progress" });
  }
  return locked;
}

async function executeReportDeliveryCron(): Promise<NextResponse> {
  const now = new Date();
  const baseUrl = env.NEXTAUTH_URL || "http://localhost:3000";

  const candidates = await db.query.reports.findMany({
    where: eq(schema.reports.scheduleEnabled, true),
  });

  const dueReports = candidates.filter((report) =>
    isReportDue(
      {
        scheduleEnabled: report.scheduleEnabled,
        scheduleCron: report.scheduleCron,
        lastScheduleRunAt: report.lastScheduleRunAt,
      },
      now
    )
  );

  const results: { id: string; name: string; status: string; error?: string }[] = [];

  for (const report of dueReports) {
    try {
      const recipients: string[] = Array.isArray(report.scheduleRecipients)
        ? (report.scheduleRecipients as unknown[]).filter((r): r is string => typeof r === "string")
        : [];

      if (recipients.length === 0) {
        await db
          .update(schema.reports)
          .set({ lastScheduleRunAt: now, lastScheduleStatus: "skipped", lastScheduleError: "No email recipients configured" })
          .where(eq(schema.reports.id, report.id));
        results.push({ id: report.id, name: report.name, status: "skipped: no recipients" });
        continue;
      }

      let linkedRecipe: { id: string; orgId: string; config: unknown } | null = null;
      if (isRecipeBackedReport(report.sourceType) && report.recipeId) {
        // Scoped to the report's org: a report must never run another org's recipe config.
        const [recipe] = await db
          .select()
          .from(schema.recipes)
          .where(and(eq(schema.recipes.id, report.recipeId), eq(schema.recipes.orgId, report.orgId)))
          .limit(1);
        if (!recipe) throw new Error("Linked recipe not found in this organization");
        linkedRecipe = recipe;
      }

      const resolved = resolveReportConfig(
        {
          sourceType: report.sourceType,
          recipeId: report.recipeId,
          preBuiltKey: report.preBuiltKey,
        },
        linkedRecipe
      );

      if (!resolved.ok) {
        throw new Error(resolved.error);
      }

      const parsed = parseRecipeConfig(resolved.config);
      if (!parsed.ok) {
        throw new Error(`Invalid report config: ${parsed.errors.join(", ")}`);
      }

      const built = buildRecipeQuery(parsed.config, report.orgId);

      let rows: Record<string, unknown>[];
      try {
        rows = await executeRecipeQuery(client, built, report.orgId);
      } catch (queryError) {
        const msg = queryError instanceof Error ? queryError.message : String(queryError);
        throw new Error(
          describeRecipeSqlError(msg, { sqlMode: parsed.config.sqlMode === true, baseObject: parsed.config.baseObject })
        );
      }

      if (!Array.isArray(rows)) {
        throw new Error("Report query returned unexpected result shape — expected an array of rows.");
      }

      await db.insert(schema.reportSnapshots).values({
        orgId: report.orgId,
        reportId: report.id,
        data: rows,
        rowCount: rows.length,
      });

      const reportUrl = `${baseUrl}/reports?reportId=${report.id}`;
      const { subject, html } = buildReportEmail({
        reportName: report.name,
        description: report.description,
        rowCount: rows.length,
        reportUrl,
        deliveredAt: now,
      });

      const emailResult = await sendDeliveryEmail({ recipients, subject, html });
      if (!emailResult.success) {
        throw new Error(emailResult.error ?? "Email send failed");
      }

      await db
        .update(schema.reports)
        .set({
          lastRunAt: now,
          lastRunRowCount: rows.length,
          lastScheduleRunAt: now,
          lastScheduleStatus: "success",
          lastScheduleError: null,
          updatedAt: now,
        })
        .where(eq(schema.reports.id, report.id));

      results.push({ id: report.id, name: report.name, status: "delivered" });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      await db
        .update(schema.reports)
        .set({ lastScheduleRunAt: now, lastScheduleStatus: "failed", lastScheduleError: message })
        .where(eq(schema.reports.id, report.id))
        .catch(() => {});
      results.push({ id: report.id, name: report.name, status: "failed", error: message });
    }
  }

  return NextResponse.json({
    processed: results.length,
    results,
    processedAt: now.toISOString(),
  });
}

export async function GET(request: NextRequest) {
  return runReportDeliveryCron(request);
}

// audit-exempt: system/cron-triggered delivery with no human actor; outcomes recorded on reports.lastScheduleStatus
// role-exempt: authenticated by CRON_SECRET, not a user session
export async function POST(request: NextRequest) {
  return runReportDeliveryCron(request);
}
