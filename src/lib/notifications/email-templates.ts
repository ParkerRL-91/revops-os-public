/**
 * Email Notification Templates
 *
 * Two modes:
 * - Immediate: single-event email for P0 (critical) events
 * - Digest: aggregated daily summary of all events
 */

// ─── Types ──────────────────────────────────────────────────────

interface EventSummary {
  title: string;
  message: string;
  severity: string;
  eventType: string;
  entityType: string;
  createdAt: string;
}

// ─── Severity Colors ────────────────────────────────────────────

const SEVERITY_COLORS: Record<string, string> = {
  error: "#dc2626",
  warning: "#f59e0b",
  info: "#3b82f6",
};

const SEVERITY_LABELS: Record<string, string> = {
  error: "CRITICAL",
  warning: "WARNING",
  info: "INFO",
};

const EVENT_TYPE_LABELS: Record<string, string> = {
  deal_stage_change: "Stage Change",
  deal_stale: "Stale Deal",
  deal_close_date_slip: "Close Date Slip",
  deal_amount_change: "Amount Change",
  deal_new: "New Deal",
  deal_lost: "Deal Lost",
  goal_target_miss: "Goal Miss",
  forecast_deviation: "Forecast Deviation",
  gtm_new_prospect: "New Prospect",
  gtm_buyer_moved: "Buyer Moved",
  gtm_new_target_person: "New Target Person",
  quote_submitted: "Quote Approval Request",
  quote_approved: "Quote Approved",
  quote_rejected: "Quote Rejected",
  quote_stale_approval: "Overdue Quote Approval",
  quote_expired: "Quote Expired",
};

// ─── Immediate Email Template ───────────────────────────────────

export function buildImmediateEmailHtml(event: EventSummary): string {
  const color = SEVERITY_COLORS[event.severity] || SEVERITY_COLORS.info;
  const label = SEVERITY_LABELS[event.severity] || "INFO";

  return `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin: 0; padding: 0; background: #111827; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;">
  <div style="max-width: 600px; margin: 0 auto; padding: 24px;">
    <div style="background: ${color}; color: white; padding: 16px 20px; border-radius: 12px 12px 0 0;">
      <h2 style="margin: 0; font-size: 16px;">[${label}] ${escapeHtml(event.title)}</h2>
    </div>
    <div style="background: #1f2937; border: 1px solid #374151; border-top: none; padding: 20px; border-radius: 0 0 12px 12px;">
      <p style="margin: 0 0 16px; color: #d1d5db; font-size: 14px; line-height: 1.6;">${escapeHtml(event.message)}</p>
      <div style="border-top: 1px solid #374151; padding-top: 12px; margin-top: 12px;">
        <p style="margin: 0; color: #6b7280; font-size: 12px;">
          Type: ${EVENT_TYPE_LABELS[event.eventType] || event.eventType} &middot;
          ${new Date(event.createdAt).toLocaleString()}
        </p>
      </div>
    </div>
    <p style="color: #6b7280; font-size: 11px; text-align: center; margin-top: 16px;">
      RevOps OS &middot; You can manage notification preferences in Settings
    </p>
  </div>
</body>
</html>`;
}

export function buildImmediateEmailSubject(event: EventSummary): string {
  const label = SEVERITY_LABELS[event.severity] || "INFO";
  return `[${label}] ${event.title}`;
}

// ─── Daily Digest Email Template ────────────────────────────────

export function buildDigestEmailHtml(events: EventSummary[], orgName?: string): string {
  const critical = events.filter((e) => e.severity === "error");
  const warnings = events.filter((e) => e.severity === "warning");
  const info = events.filter((e) => e.severity === "info");

  const today = new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" });

  return `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin: 0; padding: 0; background: #111827; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;">
  <div style="max-width: 600px; margin: 0 auto; padding: 24px;">
    <div style="background: #1f2937; border: 1px solid #374151; border-radius: 12px; overflow: hidden;">
      <!-- Header -->
      <div style="background: linear-gradient(135deg, #3b82f6, #6366f1); padding: 20px; text-align: center;">
        <h1 style="margin: 0; color: white; font-size: 20px;">Daily Digest</h1>
        <p style="margin: 4px 0 0; color: rgba(255,255,255,0.8); font-size: 13px;">${today}${orgName ? ` &middot; ${escapeHtml(orgName)}` : ""}</p>
      </div>

      <!-- Summary bar -->
      <div style="display: flex; padding: 12px 20px; background: #111827; border-bottom: 1px solid #374151;">
        <span style="color: #d1d5db; font-size: 13px;">
          ${events.length} event${events.length !== 1 ? "s" : ""}:
          ${critical.length > 0 ? `<span style="color: #dc2626;">${critical.length} critical</span>, ` : ""}
          ${warnings.length > 0 ? `<span style="color: #f59e0b;">${warnings.length} warnings</span>, ` : ""}
          <span style="color: #3b82f6;">${info.length} info</span>
        </span>
      </div>

      <!-- Events -->
      ${critical.length > 0 ? renderSection("Critical", critical, "#dc2626") : ""}
      ${warnings.length > 0 ? renderSection("Warnings", warnings, "#f59e0b") : ""}
      ${info.length > 0 ? renderSection("Info", info, "#3b82f6") : ""}
    </div>

    <p style="color: #6b7280; font-size: 11px; text-align: center; margin-top: 16px;">
      RevOps OS &middot; Manage preferences in Settings to customize your digest
    </p>
  </div>
</body>
</html>`;
}

function renderSection(label: string, events: EventSummary[], color: string): string {
  return `
    <div style="padding: 16px 20px; border-bottom: 1px solid #374151;">
      <h3 style="margin: 0 0 12px; color: ${color}; font-size: 14px; text-transform: uppercase; letter-spacing: 0.5px;">${label} (${events.length})</h3>
      ${events.map((e) => `
        <div style="margin-bottom: 8px; padding: 8px 12px; background: #111827; border-radius: 6px; border-left: 3px solid ${color};">
          <p style="margin: 0; color: #e5e7eb; font-size: 13px; font-weight: 500;">${escapeHtml(e.title)}</p>
          <p style="margin: 4px 0 0; color: #9ca3af; font-size: 12px;">${escapeHtml(e.message)}</p>
        </div>
      `).join("")}
    </div>`;
}

export function buildDigestEmailSubject(eventCount: number): string {
  return `RevOps Daily Digest: ${eventCount} event${eventCount !== 1 ? "s" : ""} today`;
}

// ─── Helpers ────────────────────────────────────────────────────

function escapeHtml(str: string): string {
  return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
