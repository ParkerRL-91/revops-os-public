/**
 * Where a quoting notification opens. Pure so the dispatcher and the bell share one mapping.
 *
 * Submitted and stale-approval alerts carry the build id and open the approver review page.
 * Approved and rejected alerts open the builder, which needs a deal id and a quote id, so their
 * entity id is the pair encoded by builderEntityId (the bell only receives the entity id).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BUILDER_ID = /^(\d+):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** The entity id for a notification that opens the builder; the build id when there is no quote to open. */
export function builderEntityId(dealId: string, quoteId: string | null, fallbackBuildId?: string): string {
  return quoteId ? `${dealId}:${quoteId}` : (fallbackBuildId ?? dealId);
}

export function quotingNotificationHref(eventType: string, entityId: string): string | null {
  switch (eventType) {
    case "quote_submitted":
    case "quote_stale_approval":
      return UUID.test(entityId) ? `/quoting/review/${entityId}` : null;
    case "quote_approved":
    case "quote_rejected": {
      const match = BUILDER_ID.exec(entityId);
      return match ? `/quoting/build?dealId=${match[1]}&quoteId=${match[2]}` : null;
    }
    default:
      return null;
  }
}
