import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db } from "@/lib/db";
import { organizations, dealRenewals } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { decrypt } from "@/lib/crypto";
import { HubSpotClient, HubSpotAuthError, HubSpotApiError } from "@/lib/hubspot/client";
import { mapHubSpotError, HubSpotReconnectRequiredError } from "@/lib/hubspot/quoting-scopes";
import { HUBSPOT_AUTH_EXPIRED_MESSAGE } from "@/lib/hubspot/failure-copy";
import type { RenewalProposal } from "@/lib/renewals/types";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";

const NOT_CONNECTED = "HubSpot not connected — no access token";
const CREATE_FAILED =
  "Could not create the renewal in HubSpot. The error was logged; check the renewal history and try again.";

// deal_renewals.error_message is served by /api/renewals/history, so it holds
// this fixed text; HubSpot's raw error body goes to the audit log and server log only.
function failureFor(err: unknown): { status: number; message: string } {
  if (err instanceof HubSpotAuthError) {
    return { status: 401, message: HUBSPOT_AUTH_EXPIRED_MESSAGE };
  }
  if (err instanceof HubSpotReconnectRequiredError) return { status: 409, message: err.message };
  if (err instanceof HubSpotApiError) return { status: 502, message: CREATE_FAILED };
  if (err instanceof Error && err.message === NOT_CONNECTED) {
    return { status: 500, message: "HubSpot not connected. Connect HubSpot in Settings and try again." };
  }
  return { status: 500, message: CREATE_FAILED };
}

/**
 * POST /api/renewals/create
 *
 * Receives a RenewalProposal and creates it in HubSpot:
 *   1. Create the renewal deal
 *   2. Batch-create the renewal line items
 *   3. Associate each line item to the deal
 *   4. Record the renewal in the deal_renewals tracking table
 *
 * If any step fails, the deal_renewals row is written with status="failed".
 * Returns: { renewalDealId, renewalId } on success.
 */
export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  if (ctx.role !== "admin" && ctx.role !== "manager") {
    return NextResponse.json(
      { error: "Admin or manager access required" },
      { status: 403 }
    );
  }

  let body: { proposal: RenewalProposal };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const { proposal } = body;
  if (!proposal?.originalDeal?.hubspotId) {
    return NextResponse.json({ error: "Missing proposal.originalDeal.hubspotId" }, { status: 400 });
  }

  // Insert tracking row with status="pending"
  const [renewalRow] = await db
    .insert(dealRenewals)
    .values({
      orgId: ctx.orgId,
      originalDealHubspotId: proposal.originalDeal.hubspotId,
      renewalNumber: proposal.renewalNumber,
      status: "pending",
      proposalSnapshot: proposal as unknown as Record<string, unknown>,
      createdBy: ctx.userId,
    })
    .returning();

  try {
    // Get HubSpot client
    const [org] = await db
      .select()
      .from(organizations)
      .where(eq(organizations.id, ctx.orgId))
      .limit(1);

    if (!org?.accessTokenEncrypted) {
      throw new Error(NOT_CONNECTED);
    }

    const accessToken = decrypt(org.accessTokenEncrypted);
    const hsClient = new HubSpotClient(accessToken);

    // Step 1: Create the renewal deal
    const createdDeal = await hsClient.createObject(
      "deals",
      proposal.renewalDeal as unknown as Record<string, string>
    );
    const renewalDealId = createdDeal.id;

    // Step 2: Batch-create line items (if any)
    let lineItemIds: string[] = [];
    if (proposal.renewalLineItems.length > 0) {
      const batchResult = await hsClient.batchCreateObjects(
        "line_items",
        proposal.renewalLineItems.map((li) => ({
          properties: li as unknown as Record<string, string>,
        }))
      );
      lineItemIds = batchResult.results.map((r) => r.id);
    }

    // Step 3: Associate line items to the deal
    if (lineItemIds.length > 0) {
      await hsClient.batchCreateAssociations(
        "deals",
        "line_items",
        lineItemIds.map((liId) => ({
          from: { id: renewalDealId },
          to: { id: liId },
          types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 19 }],
        }))
      );
    }

    // Step 4: Update tracking row with status="created"
    await db
      .update(dealRenewals)
      .set({
        status: "created",
        renewalDealHubspotId: renewalDealId,
        updatedAt: new Date(),
      })
      .where(eq(dealRenewals.id, renewalRow.id));

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.RENEWAL_CREATE,
      entityType: "deal_renewal",
      entityId: renewalRow.id,
      changes: {
        renewal: {
          before: null,
          after: {
            originalDealHubspotId: proposal.originalDeal.hubspotId,
            renewalDealHubspotId: renewalDealId,
            lineItemIds,
          },
        },
      },
      request,
    });

    return NextResponse.json({
      renewalDealId,
      renewalId: renewalRow.id,
      lineItemIds,
    });
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : "Unknown error";
    const mapped = mapHubSpotError(err);
    const { status, message } = failureFor(mapped);
    console.error("[renewals/create] Error:", err);

    await db
      .update(dealRenewals)
      .set({
        status: "failed",
        errorMessage: message,
        updatedAt: new Date(),
      })
      .where(eq(dealRenewals.id, renewalRow.id));

    // Distinct action string so failed attempts are separable from
    // successful renewal.create entries in the audit log.
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: "renewal.create_failed",
      entityType: "deal_renewal",
      entityId: renewalRow.id,
      changes: {
        renewal: {
          before: null,
          after: {
            originalDealHubspotId: proposal.originalDeal.hubspotId,
            status: "failed",
            errorMessage,
          },
        },
      },
      request,
    });

    if (mapped instanceof HubSpotReconnectRequiredError) {
      return NextResponse.json(
        {
          error: mapped.message,
          code: "hubspot_reconnect_required",
          reconnectRequired: true,
          missingScopes: mapped.missingScopes,
        },
        { status }
      );
    }
    return NextResponse.json({ error: message }, { status });
  }
}
