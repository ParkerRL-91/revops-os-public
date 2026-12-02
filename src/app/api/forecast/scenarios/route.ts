import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db } from "@/lib/db";
import {
  forecastScenarios,
  forecastAssumptions,
  forecastSegments,
  forecastRoles,
  forecastPerformanceTargets,
} from "@/lib/db/forecast-schema";
import { eq, and } from "drizzle-orm";
import { DEFAULT_SEGMENTS, DEFAULT_ROLES } from "@/lib/forecast/types";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import { readJson } from "@/lib/api/read-json";

// GET /api/forecast/scenarios — list scenarios
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const scenarios = await db
    .select()
    .from(forecastScenarios)
    .where(eq(forecastScenarios.orgId, ctx.orgId))
    .orderBy(forecastScenarios.createdAt);

  return NextResponse.json({ scenarios });
}

// POST /api/forecast/scenarios — create scenario with defaults
export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  if (ctx.role === "viewer") {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const { name, description } = body;

  if (!name) {
    return NextResponse.json({ error: "Name is required" }, { status: 400 });
  }

  // Check max 10 scenarios
  const existing = await db
    .select()
    .from(forecastScenarios)
    .where(eq(forecastScenarios.orgId, ctx.orgId));

  if (existing.length >= 10) {
    return NextResponse.json({ error: "Maximum 10 scenarios allowed" }, { status: 400 });
  }

  const isFirst = existing.length === 0;

  try {
    // Ensure segments exist (seed defaults if first scenario)
    let segments = await db
      .select()
      .from(forecastSegments)
      .where(eq(forecastSegments.orgId, ctx.orgId));

    if (segments.length === 0) {
      await db.insert(forecastSegments).values(
        DEFAULT_SEGMENTS.map((s) => ({ orgId: ctx.orgId, ...s }))
      );
      segments = await db
        .select()
        .from(forecastSegments)
        .where(eq(forecastSegments.orgId, ctx.orgId));
    }

    // Ensure roles exist (seed defaults if first scenario)
    let roles = await db
      .select()
      .from(forecastRoles)
      .where(eq(forecastRoles.orgId, ctx.orgId));

    if (roles.length === 0) {
      await db.insert(forecastRoles).values(
        DEFAULT_ROLES.map((r) => ({ orgId: ctx.orgId, ...r }))
      );
      roles = await db
        .select()
        .from(forecastRoles)
        .where(eq(forecastRoles.orgId, ctx.orgId));
    }

    // Create scenario
    const [scenario] = await db
      .insert(forecastScenarios)
      .values({
        orgId: ctx.orgId,
        name,
        description: description || null,
        status: "active",
        isBaseline: isFirst, // First scenario is baseline
        createdBy: ctx.userId,
      })
      .returning();

    // Create default assumptions for each segment
    await db.insert(forecastAssumptions).values(
      segments.map((s) => ({
        scenarioId: scenario.id,
        segmentKey: s.key,
      }))
    );

    // Create default performance targets for each role × segment
    const perfValues = [];
    for (const role of roles) {
      for (const segment of segments) {
        perfValues.push({
          scenarioId: scenario.id,
          roleKey: role.key,
          segmentKey: segment.key,
          dealsPerMonth: role.key === "sdr" ? 3 : role.key === "account_executive" ? 1 : 0,
        });
      }
    }
    if (perfValues.length > 0) {
      await db.insert(forecastPerformanceTargets).values(perfValues);
    }

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.FORECAST_SCENARIO_CREATE,
      entityType: "forecast_scenario",
      entityId: scenario.id,
      changes: { scenario: { before: null, after: { name: scenario.name, isBaseline: scenario.isBaseline } } },
      request,
    });

    return NextResponse.json({ scenario, created: true });
  } catch (e) {
    console.error("Failed to create scenario:", e);
    return NextResponse.json({ error: "Failed to create scenario" }, { status: 500 });
  }
}
