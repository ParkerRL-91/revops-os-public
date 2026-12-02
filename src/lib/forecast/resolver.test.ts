import { describe, it, expect } from "vitest";
import { resolveDealData, resolveLineItemData, getEffectiveFieldMappings } from "./resolver";

describe("getEffectiveFieldMappings", () => {
  it("synthesizes a default mapping for every model field with a non-empty defaultProperty when there are no explicit rows", () => {
    const effective = getEffectiveFieldMappings([]);
    const map = new Map(effective.map((m) => [m.modelField, m]));

    expect(map.get("deal_amount")?.crmPropertyName).toBe("amount");
    expect(map.get("deal_arr")?.crmPropertyName).toBe("hs_arr");
    expect(map.get("close_date")?.crmPropertyName).toBe("closedate");
    expect(map.get("deal_stage")?.crmPropertyName).toBe("dealstage");
    expect(map.get("pipeline")?.crmPropertyName).toBe("pipeline");
  });

  it("does not synthesize a mapping for model fields with an empty defaultProperty", () => {
    const effective = getEffectiveFieldMappings([]);
    const map = new Map(effective.map((m) => [m.modelField, m]));

    expect(map.has("product_type")).toBe(false);
    expect(map.has("billing_start_date")).toBe(false);
    expect(map.has("market_segment")).toBe(false);
  });

  it("lets an explicit user-configured mapping take precedence over the default", () => {
    const effective = getEffectiveFieldMappings([
      {
        modelField: "deal_amount",
        crmObjectType: "deals",
        crmPropertyName: "custom_amount_field",
        transformExpression: null,
      },
    ]);
    const map = new Map(effective.map((m) => [m.modelField, m]));

    expect(map.get("deal_amount")?.crmPropertyName).toBe("custom_amount_field");
  });

  it("marks synthesized rows as defaulted and explicit rows as explicit", () => {
    const effective = getEffectiveFieldMappings([
      {
        modelField: "deal_amount",
        crmObjectType: "deals",
        crmPropertyName: "custom_amount_field",
        transformExpression: null,
      },
    ]);
    const map = new Map(effective.map((m) => [m.modelField, m]));

    expect(map.get("deal_amount")?.isDefault).toBe(false);
    expect(map.get("deal_arr")?.isDefault).toBe(true);
  });
});

describe("resolveDealData with zero explicit mappings", () => {
  it("resolves deal_amount, deal_arr, close_date, deal_stage, and pipeline from HubSpot's standard default properties", async () => {
    const deal = await resolveDealData(
      "org-1",
      {
        hubspotId: "1",
        properties: {
          amount: "5000",
          hs_arr: "60000",
          closedate: "2026-03-15",
          dealstage: "closedwon",
          pipeline: "default",
        },
      },
      []
    );

    expect(deal.dealAmount).toBe(5000);
    expect(deal.dealARR).toBe(60000);
    expect(deal.closeDate).toBe("2026-03-15");
    expect(deal.dealStage).toBe("closedwon");
    expect(deal.pipeline).toBe("default");
  });

  it("still resolves isClosedWon via hs_is_closed_won and stage-name fallback with zero explicit mappings", async () => {
    const deal = await resolveDealData(
      "org-1",
      {
        hubspotId: "2",
        properties: {
          amount: "1000",
          dealstage: "closedwon",
          hs_is_closed_won: true,
        },
      },
      []
    );

    expect(deal.isClosedWon).toBe(true);
    expect(deal.isClosed).toBe(true);
  });

  it("leaves genuinely-unconfigurable fields (market_segment) at their hardcoded fallback with zero explicit mappings", async () => {
    const deal = await resolveDealData(
      "org-1",
      {
        hubspotId: "3",
        properties: { amount: "1000" },
      },
      []
    );

    expect(deal.marketSegment).toBe("default");
  });

  it("still lets an explicit mapping override the default property for the same model field", async () => {
    const deal = await resolveDealData(
      "org-1",
      {
        hubspotId: "4",
        properties: {
          amount: "1000",
          custom_amount_field: "9999",
        },
      },
      [
        {
          modelField: "deal_amount",
          crmObjectType: "deals",
          crmPropertyName: "custom_amount_field",
          transformExpression: null,
        },
      ]
    );

    expect(deal.dealAmount).toBe(9999);
  });

  // ── Guard 1: backward-compat (stageClassification) ──
  it("with no stageClassification argument, isClosedWon/isClosed resolve identically to before", async () => {
    const props = { amount: "1000", dealstage: "closedwon" };
    const before = await resolveDealData("org-1", { hubspotId: "5", properties: props }, []);
    const after = await resolveDealData("org-1", { hubspotId: "5", properties: props }, [], undefined);

    expect(after.isClosedWon).toBe(before.isClosedWon);
    expect(after.isClosed).toBe(before.isClosed);
    expect(after.isClosedWon).toBe(true);
  });

  it("resolver precedence is unchanged: hs_is_closed_won still wins over a stageClassification override", async () => {
    // hs_is_closed_won=true short-circuits before stage classification is
    // ever consulted — an override classifying this stage as "lost" must
    // not flip isClosedWon back to false.
    const deal = await resolveDealData(
      "org-1",
      {
        hubspotId: "6",
        properties: { amount: "1000", dealstage: "some_custom_stage", hs_is_closed_won: true },
      },
      [],
      { overrides: { some_custom_stage: "lost" } }
    );

    expect(deal.isClosedWon).toBe(true);
  });

  it("a stageClassification override is consulted only as the last fallback, after mapping and hs_is_closed_won", async () => {
    const deal = await resolveDealData(
      "org-1",
      {
        hubspotId: "7",
        properties: { amount: "1000", dealstage: "custom_won_stage" },
      },
      [],
      { overrides: { custom_won_stage: "won" } }
    );

    expect(deal.isClosedWon).toBe(true);
    expect(deal.isClosed).toBe(true);
  });

  it("an override cannot classify a stage as won when neither mapping nor hs_is_closed_won nor the override say so", async () => {
    const deal = await resolveDealData(
      "org-1",
      {
        hubspotId: "8",
        properties: { amount: "1000", dealstage: "open_stage" },
      },
      [],
      { overrides: { open_stage: "open" } }
    );

    expect(deal.isClosedWon).toBe(false);
  });
});

describe("resolveLineItemData with zero explicit mappings", () => {
  it("resolves billing_terms and annual_contract_value from HubSpot's standard default properties", async () => {
    const lineItem = await resolveLineItemData(
      "org-1",
      {
        hubspotId: "li-1",
        properties: {
          hs_recurring_billing_period: "P12M",
          amount: "1200",
          price: "100",
          quantity: "12",
          name: "Widget Plan",
        },
      },
      []
    );

    expect(lineItem.billingTerms).toBe("P12M");
    expect(lineItem.annualContractValue).toBe(1200);
    expect(lineItem.price).toBe(100);
    expect(lineItem.quantity).toBe(12);
    expect(lineItem.name).toBe("Widget Plan");
  });

  it("leaves product_type (no defaultProperty) unresolved with zero explicit mappings", async () => {
    const lineItem = await resolveLineItemData(
      "org-1",
      { hubspotId: "li-2", properties: { amount: "500" } },
      []
    );

    expect(lineItem.productType).toBe("");
  });
});
