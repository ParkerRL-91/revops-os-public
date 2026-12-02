/**
 * Generic notification transport types.
 * Shared across data quality alerts, pipeline events,
 * goal misses, and forecast deviations.
 */

export interface NotificationPayload {
  orgId: string;
  title: string;
  message: string;
  severity: "info" | "warning" | "error";
  sourceType: string; // 'data_quality', 'pipeline', 'forecast', 'goal'
  sourceId?: string;
  metadata?: Record<string, unknown>;
}

export interface TransportResult {
  success: boolean;
  /** "sent" = actually delivered, "skipped" = channel not configured (no-op), "failed" = attempted and errored. */
  status: "sent" | "skipped" | "failed";
  error?: string;
}

export interface NotificationTransport {
  name: string;
  send(payload: NotificationPayload, config: TransportConfig): Promise<TransportResult>;
}

export interface TransportConfig {
  // Email
  emailRecipients?: string[];
  emailFrom?: string;
  resendApiKey?: string;

  // Slack
  slackWebhookUrl?: string;

  // In-app
  userId?: string;
}
