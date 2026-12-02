import { describe, it, expect } from "vitest";
import { resolveFieldLabel, autoLabel, FIELD_LABEL_MAP } from "./field-labels";

describe("autoLabel", () => {
  it("converts snake_case to Title Case", () => {
    expect(autoLabel("custom_field_name")).toBe("Custom Field Name");
  });

  it("strips hs_ prefix", () => {
    expect(autoLabel("hs_recurring_billing_period")).toBe("Recurring Billing Period");
  });

  it("handles single word", () => {
    expect(autoLabel("amount")).toBe("Amount");
  });

  it("handles already clean names", () => {
    expect(autoLabel("dealname")).toBe("Dealname");
  });
});

describe("resolveFieldLabel", () => {
  it("returns static label for known fields", () => {
    expect(resolveFieldLabel("dealname")).toBe("Deal Name");
    expect(resolveFieldLabel("closedate")).toBe("Close Date");
    expect(resolveFieldLabel("hubspot_owner_id")).toBe("Owner");
    expect(resolveFieldLabel("hs_arr")).toBe("ARR");
  });

  it("falls back to autoLabel for unknown fields", () => {
    expect(resolveFieldLabel("hs_custom_thing")).toBe("Custom Thing");
    expect(resolveFieldLabel("my_field")).toBe("My Field");
  });

  it("prefers schema labels over static map", () => {
    const schemaLabels = { dealname: "Custom Deal Label" };
    expect(resolveFieldLabel("dealname", schemaLabels)).toBe("Custom Deal Label");
  });

  it("falls back to static map when schema has no entry", () => {
    const schemaLabels = { other_field: "Other" };
    expect(resolveFieldLabel("dealname", schemaLabels)).toBe("Deal Name");
  });

  it("covers deal, contact, company, and ticket fields", () => {
    // Deals
    expect(FIELD_LABEL_MAP["amount"]).toBe("Amount");
    expect(FIELD_LABEL_MAP["dealstage"]).toBe("Deal Stage");
    expect(FIELD_LABEL_MAP["pipeline"]).toBe("Pipeline");

    // Contacts
    expect(FIELD_LABEL_MAP["email"]).toBe("Email");
    expect(FIELD_LABEL_MAP["firstname"]).toBe("First Name");
    expect(FIELD_LABEL_MAP["lifecyclestage"]).toBe("Lifecycle Stage");

    // Companies
    expect(FIELD_LABEL_MAP["name"]).toBe("Company Name");
    expect(FIELD_LABEL_MAP["industry"]).toBe("Industry");
    expect(FIELD_LABEL_MAP["domain"]).toBe("Domain");

    // Tickets
    expect(FIELD_LABEL_MAP["subject"]).toBe("Subject");
    expect(FIELD_LABEL_MAP["hs_pipeline_stage"]).toBe("Pipeline Stage");
    expect(FIELD_LABEL_MAP["hs_ticket_priority"]).toBe("Priority");
  });
});
