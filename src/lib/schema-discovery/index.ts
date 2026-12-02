import { HubSpotClient } from "@/lib/hubspot/client";
import type { SchemaSnapshot, PropertyMapping } from "@/types";

/**
 * Schema Discovery Engine
 *
 * Runs on initial connect and daily thereafter.
 * Discovers everything about the connected HubSpot account:
 * 1. Available objects
 * 2. Properties per object
 * 3. Pipelines & stages
 * 4. Association definitions
 * 5. Owners
 * 6. Account info
 * 7. Auto-detect property mappings
 */
export async function discoverSchema(
  client: HubSpotClient
): Promise<SchemaSnapshot> {
  // 1. Fetch available CRM object types
  const schemas = await client.getObjectSchemas();
  const objectTypes = schemas.results.map((s) => s.name);

  // Standard objects always present
  const standardObjects = [
    "deals",
    "contacts",
    "companies",
    "tickets",
    "line_items",
    "products",
  ];
  const allObjects = [
    ...new Set([...standardObjects, ...objectTypes]),
  ];

  // 2. Fetch properties per object
  const properties: Record<string, SchemaSnapshot["properties"][string]> = {};
  for (const objType of allObjects) {
    try {
      const propsResponse = await client.getProperties(objType);
      properties[objType] = propsResponse.results.map((p) => ({
        name: p.name,
        label: p.label,
        type: p.type,
        fieldType: p.fieldType,
        groupName: p.groupName,
        options: p.options,
      }));
    } catch {
      // Object type may not be accessible
    }
  }

  // 3. Fetch pipelines (for deals and tickets)
  const pipelines: SchemaSnapshot["pipelines"] = [];
  for (const objType of ["deals", "tickets"]) {
    try {
      const pipelinesResponse = await client.getPipelines(objType);
      for (const pipeline of pipelinesResponse.results) {
        pipelines.push({
          id: pipeline.id,
          label: pipeline.label,
          stages: pipeline.stages.map((s) => ({
            id: s.id,
            label: s.label,
            displayOrder: s.displayOrder,
            probability: parseFloat(s.metadata?.probability ?? "0"),
            pipelineId: pipeline.id,
          })),
        });
      }
    } catch {
      // Pipeline fetch may fail for some object types
    }
  }

  // 4. Fetch owners
  const ownersResponse = await client.getOwners();
  const owners = ownersResponse.results.map((o) => ({
    id: o.id,
    email: o.email,
    firstName: o.firstName,
    lastName: o.lastName,
  }));

  // 5. Fetch account info
  const accountInfo = await client.getAccountInfo();

  return {
    objects: allObjects,
    pipelines,
    properties,
    associations: [], // TODO: fetch association definitions
    owners,
    accountInfo: accountInfo as unknown as Record<string, unknown>,
    discoveredAt: new Date().toISOString(),
  };
}

/**
 * Auto-detect property mappings for semantic keys.
 * Maps well-known concepts to actual HubSpot property names.
 */
export function autoDetectPropertyMappings(
  snapshot: SchemaSnapshot
): PropertyMapping[] {
  const mappings: PropertyMapping[] = [];

  const semanticRules: {
    key: string;
    objectType: string;
    candidates: string[];
  }[] = [
    { key: "deal_amount", objectType: "deals", candidates: ["amount", "hs_acv", "deal_amount"] },
    { key: "deal_close_date", objectType: "deals", candidates: ["closedate", "close_date"] },
    { key: "deal_stage", objectType: "deals", candidates: ["dealstage"] },
    { key: "deal_pipeline", objectType: "deals", candidates: ["pipeline"] },
    { key: "deal_name", objectType: "deals", candidates: ["dealname"] },
    { key: "deal_owner", objectType: "deals", candidates: ["hubspot_owner_id"] },
    { key: "deal_create_date", objectType: "deals", candidates: ["createdate"] },
    { key: "forecast_category", objectType: "deals", candidates: ["hs_forecast_category", "forecast_category"] },
    { key: "forecast_probability", objectType: "deals", candidates: ["hs_forecast_probability"] },
    { key: "contact_email", objectType: "contacts", candidates: ["email"] },
    { key: "contact_name", objectType: "contacts", candidates: ["firstname", "lastname"] },
    { key: "contact_lifecycle", objectType: "contacts", candidates: ["lifecyclestage"] },
    { key: "company_name", objectType: "companies", candidates: ["name"] },
    { key: "company_industry", objectType: "companies", candidates: ["industry"] },
    { key: "company_revenue", objectType: "companies", candidates: ["annualrevenue"] },
  ];

  for (const rule of semanticRules) {
    const objectProps = snapshot.properties[rule.objectType] ?? [];
    const propNames = objectProps.map((p) => p.name);

    for (const candidate of rule.candidates) {
      if (propNames.includes(candidate)) {
        mappings.push({
          semanticKey: rule.key,
          objectType: rule.objectType,
          propertyName: candidate,
          confidence: "auto",
        });
        break;
      }
    }
  }

  return mappings;
}
