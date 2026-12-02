/**
 * In-app notification transport.
 * Stores notifications in the database for the notification center UI.
 */

import { db, schema } from "@/lib/db";
import type { NotificationPayload, TransportConfig, TransportResult } from "./types";

export async function sendInApp(
  payload: NotificationPayload,
  config: TransportConfig
): Promise<TransportResult> {
  try {
    // Derive entityType from sourceType for click-to-navigate
    const entityTypeMap: Record<string, string> = {
      data_quality: "data-quality",
      pipeline: "deals",
      forecast: "forecast",
      goal: "goals",
      deal_stage_change: "deals",
      deal_stale: "deals",
      deal_close_date_slip: "deals",
      deal_amount_change: "deals",
      deal_new: "deals",
      deal_lost: "deals",
      goal_target_miss: "goals",
      forecast_deviation: "forecast",
      gtm_new_prospect: "gtm_signal",
      gtm_buyer_moved: "gtm_signal",
      gtm_new_target_person: "gtm_signal",
    };

    await db.insert(schema.notifications).values({
      orgId: payload.orgId,
      userId: config.userId ?? null,
      title: payload.title,
      message: payload.message,
      type: payload.severity,
      sourceType: payload.sourceType,
      sourceId: payload.sourceId ?? null,
      entityType: entityTypeMap[payload.sourceType] ?? payload.sourceType,
      entityId: payload.sourceId ?? null,
    });

    return { success: true, status: "sent" };
  } catch (e) {
    return { success: false, status: "failed", error: e instanceof Error ? e.message : "In-app notification failed" };
  }
}
