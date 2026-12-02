/**
 * Alert Evaluation Worker
 *
 * BullMQ worker that evaluates alert rules on a schedule:
 * - deal_stuck: Check deals that haven't changed stage in N days
 * - pipeline_drop: Check if pipeline total dropped below threshold
 * - activity_drop: Check if rep activity decreased significantly
 * - forecast_risk: Check if forecast is trending below target
 * - close_date_pushed: Detect close date changes (via property_change_log)
 * - high_value_deal: Detect new high-value deals
 * - ticket_spike: Detect unusual ticket volume
 *
 * Delivery channels: in_app, slack, email (via Resend)
 */

export interface AlertJobData {
  orgId: string;
  alertId?: string; // specific alert, or all if null
}

/**
 * Alert evaluation logic (uncomment when infra is available)
 *
 * async function evaluateDealStuck(orgId: string, config: any) {
 *   // Query deals where last stage change > config.days
 *   // SELECT d.hubspot_id, d.properties->>'dealname', MAX(h.changed_at)
 *   // FROM crm_objects d
 *   // LEFT JOIN deal_stage_history h ON h.deal_hubspot_id = d.hubspot_id
 *   // WHERE d.org_id = ? AND d.object_type = 'deals'
 *   //   AND d.properties->>'dealstage' NOT IN (closed stages)
 *   // GROUP BY d.id
 *   // HAVING MAX(h.changed_at) < NOW() - INTERVAL '? days'
 * }
 *
 * async function evaluatePipelineDrop(orgId: string, config: any) {
 *   // SELECT SUM(NULLIF(properties->>'amount', '')::numeric) as total
 *   // FROM crm_objects WHERE org_id = ? AND object_type = 'deals'
 *   //   AND properties->>'dealstage' IN (open stages)
 *   // Check if total < config.threshold
 * }
 *
 * async function sendAlertNotification(alert, channel, message) {
 *   switch (channel) {
 *     case "in_app":
 *       // Insert into notifications table
 *       break;
 *     case "email":
 *       // Use Resend API
 *       break;
 *     case "slack":
 *       // Post to Slack webhook
 *       break;
 *   }
 * }
 */

const workerModule = {};
export default workerModule;
