import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db } from "@/lib/db";
import { appConfig, organizations } from "@/lib/db/schema";
import { eq, sql } from "drizzle-orm";
import { decrypt } from "@/lib/crypto";
import { HubSpotClient, HubSpotAuthError } from "@/lib/hubspot/client";
import { encrypt } from "@/lib/crypto";
import { client as pgClient } from "@/lib/db";

export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  // 1. Check if we have cached pipeline data
  const [row] = await db
    .select()
    .from(appConfig)
    .where(eq(appConfig.key, "hubspot_pipelines"))
    .limit(1);

  if (row) {
    try {
      const parsed = JSON.parse(row.value);
      // Only use cache if it has real pipeline data (not empty from a failed attempt)
      if (parsed.pipelines?.length > 0 && parsed.pipelines[0]?.label) {
        return NextResponse.json(parsed);
      }
    } catch {}
  }

  // 2. Try the HubSpot pipelines API first
  try {
    const [org] = await db
      .select()
      .from(organizations)
      .where(eq(organizations.id, ctx.orgId))
      .limit(1);
    if (!org?.accessTokenEncrypted) {
      return NextResponse.json({ pipelines: [] });
    }

    const accessToken = decrypt(org.accessTokenEncrypted);
    let hsClient = new HubSpotClient(accessToken);

    // Refresh token if expired
    try {
      await hsClient.getPipelines("deals"); // probe
    } catch (probeErr) {
      if (probeErr instanceof HubSpotAuthError && org.refreshTokenEncrypted) {
        const refreshToken = decrypt(org.refreshTokenEncrypted);
        const newTokens = await HubSpotClient.refreshToken(refreshToken);
        hsClient = new HubSpotClient(newTokens.access_token);
        await db
          .update(organizations)
          .set({ accessTokenEncrypted: encrypt(newTokens.access_token) })
          .where(eq(organizations.id, org.id));
      }
      // Fall through — getPipelines will be retried below with refreshed client
    }

    try {
      const dealPipelines = await hsClient.getPipelines("deals");
      const pipelines = dealPipelines.results.map((p) => ({
        id: p.id,
        label: p.label,
        stages: p.stages
          .sort((a, b) => a.displayOrder - b.displayOrder)
          .map((s) => ({ id: s.id, label: s.label })),
      }));

      const value = JSON.stringify({ pipelines });
      await db
        .insert(appConfig)
        .values({ key: "hubspot_pipelines", value, updatedAt: new Date() })
        .onConflictDoUpdate({
          target: appConfig.key,
          set: { value, updatedAt: sql`now()` },
        });

      return NextResponse.json({ pipelines });
    } catch (pipelineErr) {
      // Pipelines API requires scopes we may not have — fall through
    }

    // 3. Fallback: build pipeline/stage list from synced deal data.
    //    Resolve labels via the HubSpot properties API (pipeline + dealstage
    //    are enumeration properties whose options carry the human labels).
    const pipelineRows = await pgClient.unsafe(
      `SELECT DISTINCT properties->>'pipeline' AS pipeline_id
       FROM crm_objects
       WHERE object_type = 'deals' AND org_id = $1
         AND properties->>'pipeline' IS NOT NULL`,
      [org.id]
    );

    const stageRows = await pgClient.unsafe(
      `SELECT DISTINCT properties->>'pipeline' AS pipeline_id,
              properties->>'dealstage' AS stage_id
       FROM crm_objects
       WHERE object_type = 'deals' AND org_id = $1
         AND properties->>'dealstage' IS NOT NULL`,
      [org.id]
    );

    // Resolve pipeline + stage labels from HubSpot property options
    const pipelineLabelMap = new Map<string, string>();
    const stageLabelMap = new Map<string, string>();
    try {
      const propsResult = await hsClient.getProperties("deals");
      for (const prop of propsResult.results) {
        if (prop.name === "pipeline" && prop.options) {
          for (const opt of prop.options) {
            pipelineLabelMap.set(String(opt.value), opt.label);
          }
        }
        if (prop.name === "dealstage" && prop.options) {
          for (const opt of prop.options) {
            stageLabelMap.set(String(opt.value), opt.label);
          }
        }
      }
    } catch {
      // Properties API also failed — labels will fall back to IDs
    }

    const stagesByPipeline = new Map<string, string[]>();
    for (const r of stageRows) {
      const pid = String(r.pipeline_id);
      const sid = String(r.stage_id);
      if (!stagesByPipeline.has(pid)) stagesByPipeline.set(pid, []);
      stagesByPipeline.get(pid)!.push(sid);
    }

    const pipelines = pipelineRows.map((r) => {
      const pid = String(r.pipeline_id);
      return {
        id: pid,
        label: pipelineLabelMap.get(pid) ?? `Pipeline ${pid}`,
        stages: (stagesByPipeline.get(pid) ?? []).map((sid) => ({
          id: sid,
          label: stageLabelMap.get(sid) ?? sid,
        })),
      };
    });

    // Do NOT cache the raw-ID fallback — so the HubSpot Pipelines API is retried
    // on the next request once crm.pipelines.deals.read scope is granted.
    return NextResponse.json({ pipelines });
  } catch (err) {
    console.error("[pipelines] Failed:", err instanceof Error ? err.message : err);
    return NextResponse.json({ pipelines: [] });
  }
}
