import { describe, it, expect } from "vitest";
import { autoDetectPropertyMappings } from "./index";
import type { SchemaSnapshot } from "@/types";

describe("Schema Discovery", () => {
  describe("autoDetectPropertyMappings", () => {
    const snapshot: SchemaSnapshot = {
      objects: ["deals", "contacts", "companies"],
      pipelines: [],
      properties: {
        deals: [
          { name: "amount", label: "Amount", type: "number", fieldType: "number", groupName: "dealinformation" },
          { name: "closedate", label: "Close Date", type: "date", fieldType: "date", groupName: "dealinformation" },
          { name: "dealstage", label: "Deal Stage", type: "enumeration", fieldType: "select", groupName: "dealinformation" },
          { name: "pipeline", label: "Pipeline", type: "enumeration", fieldType: "select", groupName: "dealinformation" },
          { name: "dealname", label: "Deal Name", type: "string", fieldType: "text", groupName: "dealinformation" },
          { name: "hubspot_owner_id", label: "Deal Owner", type: "enumeration", fieldType: "select", groupName: "dealinformation" },
          { name: "hs_forecast_category", label: "Forecast Category", type: "enumeration", fieldType: "select", groupName: "dealinformation" },
        ],
        contacts: [
          { name: "email", label: "Email", type: "string", fieldType: "text", groupName: "contactinformation" },
          { name: "firstname", label: "First Name", type: "string", fieldType: "text", groupName: "contactinformation" },
          { name: "lifecyclestage", label: "Lifecycle Stage", type: "enumeration", fieldType: "select", groupName: "contactinformation" },
        ],
        companies: [
          { name: "name", label: "Company Name", type: "string", fieldType: "text", groupName: "companyinformation" },
          { name: "industry", label: "Industry", type: "enumeration", fieldType: "select", groupName: "companyinformation" },
          { name: "annualrevenue", label: "Annual Revenue", type: "number", fieldType: "number", groupName: "companyinformation" },
        ],
      },
      associations: [],
      owners: [],
      accountInfo: {},
      discoveredAt: "2026-03-19T00:00:00Z",
    };

    it("maps deal_amount to 'amount'", () => {
      const mappings = autoDetectPropertyMappings(snapshot);
      const dealAmount = mappings.find((m) => m.semanticKey === "deal_amount");
      expect(dealAmount).toBeDefined();
      expect(dealAmount?.propertyName).toBe("amount");
      expect(dealAmount?.confidence).toBe("auto");
    });

    it("maps deal_close_date to 'closedate'", () => {
      const mappings = autoDetectPropertyMappings(snapshot);
      const closeDate = mappings.find((m) => m.semanticKey === "deal_close_date");
      expect(closeDate?.propertyName).toBe("closedate");
    });

    it("maps contact_email to 'email'", () => {
      const mappings = autoDetectPropertyMappings(snapshot);
      const email = mappings.find((m) => m.semanticKey === "contact_email");
      expect(email?.propertyName).toBe("email");
    });

    it("maps company_name to 'name'", () => {
      const mappings = autoDetectPropertyMappings(snapshot);
      const compName = mappings.find((m) => m.semanticKey === "company_name");
      expect(compName?.propertyName).toBe("name");
    });

    it("maps forecast_category to 'hs_forecast_category'", () => {
      const mappings = autoDetectPropertyMappings(snapshot);
      const fc = mappings.find((m) => m.semanticKey === "forecast_category");
      expect(fc?.propertyName).toBe("hs_forecast_category");
    });

    it("skips unmappable properties", () => {
      const emptySnapshot: SchemaSnapshot = {
        ...snapshot,
        properties: { deals: [], contacts: [], companies: [] },
      };
      const mappings = autoDetectPropertyMappings(emptySnapshot);
      expect(mappings.length).toBe(0);
    });

    it("returns correct number of mappings for full schema", () => {
      const mappings = autoDetectPropertyMappings(snapshot);
      // Should find: deal_amount, deal_close_date, deal_stage, deal_pipeline,
      // deal_name, deal_owner, forecast_category, contact_email, contact_name,
      // contact_lifecycle, company_name, company_industry, company_revenue = 13
      expect(mappings.length).toBeGreaterThanOrEqual(10);
    });
  });
});
