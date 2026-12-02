import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { appConfig } from "@/lib/db/schema";
import { encrypt } from "@/lib/crypto";
import { getHubSpotCredentials, invalidateCredentialsCache } from "@/lib/auth/credentials";
import { withTenant } from "@/lib/auth/with-tenant";
import { sql } from "drizzle-orm";
import { readJson } from "@/lib/api/read-json";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";

export async function POST(req: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  if (ctx.role !== "admin") {
    return Response.json(
      { error: "Admin access required" },
      { status: 403 }
    );
  }

  const existingCredentials = await getHubSpotCredentials();
  if (existingCredentials) {
    return Response.json(
      { error: "HubSpot credentials are already configured" },
      { status: 409 }
    );
  }

  const body = await readJson(req);
  if (body instanceof NextResponse) return body;
  const { clientId, clientSecret } = body as {
    clientId?: string;
    clientSecret?: string;
  };

  if (!clientId?.trim() || !clientSecret?.trim()) {
    return Response.json(
      { error: "clientId and clientSecret are required" },
      { status: 400 }
    );
  }

  await db
    .insert(appConfig)
    .values([
      { key: "hubspot_client_id", value: encrypt(clientId.trim()) },
      { key: "hubspot_client_secret", value: encrypt(clientSecret.trim()) },
    ])
    .onConflictDoUpdate({
      target: appConfig.key,
      set: {
        value: sql`excluded.value`,
        updatedAt: sql`now()`,
      },
    });

  invalidateCredentialsCache();

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS.HUBSPOT_CREDENTIALS_CREATE,
    entityType: "hubspot_credentials",
    changes: { credentials: { before: null, after: { configured: true } } },
    request: req,
  });

  return Response.json({ success: true });
}
