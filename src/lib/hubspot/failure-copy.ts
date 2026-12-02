import { HubSpotApiError } from "./client";

export const HUBSPOT_AUTH_EXPIRED_MESSAGE = "HubSpot token expired. Re-authenticate and try again.";

/** Server-log shape for a caught error; HubSpot's raw body is logged here and never returned. */
export function hubspotErrorLogDetail(err: unknown): unknown {
  if (err instanceof HubSpotApiError) return { name: err.name, status: err.status, body: err.body ?? err.message };
  if (err instanceof Error) return { name: err.name, message: err.message };
  return err;
}
