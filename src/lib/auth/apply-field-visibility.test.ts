import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

vi.mock("@/lib/db", () => ({
  db: {
    query: {
      organizations: {
        findFirst: vi.fn(),
      },
    },
  },
  schema: {
    organizations: { id: "organizations.id" },
  },
}));

import { db } from "@/lib/db";
import {
  DEAL_FIELD_ALIASES,
  COMPANY_FIELD_ALIASES,
  getScopedFieldVisibility,
  getScopedVisibilityMap,
  hiddenFieldsForRole,
  redactRecord,
  redactRecords,
} from "./apply-field-visibility";

const mockFindFirst = db.query.organizations.findFirst as ReturnType<typeof vi.fn>;

describe("hiddenFieldsForRole", () => {
  const config = {
    amount: "manager" as const,
    commission: "admin" as const,
  };

  it("hides manager+ fields from viewers", () => {
    const hidden = hiddenFieldsForRole(config, "viewer");
    expect(hidden.has("amount")).toBe(true);
    expect(hidden.has("commission")).toBe(true);
  });

  it("hides nothing from admins", () => {
    expect(hiddenFieldsForRole(config, "admin").size).toBe(0);
  });
});

describe("redactRecords", () => {
  // Regression fixture for routes like /api/pipeline/risks return
  // per-deal rows with RENAMED keys (dealName/amount/closeDate). Before the
  // shared helper existed, these rows reached viewer-scoped callers with
  // restricted fields intact because filterFieldsByRole only matched raw
  // property names. This fixture fails against that pre-fix behavior.
  const dealRows = [
    {
      hubspotId: "1",
      dealName: "Acme Renewal",
      amount: 120000,
      weightedAmount: 60000,
      stage: "negotiation",
      closeDate: "2026-09-30",
      flags: ["stale"],
    },
  ];
  const config = { amount: "admin" as const, dealname: "admin" as const };

  it("strips restricted fields from renamed per-record keys for a viewer", () => {
    const hidden = hiddenFieldsForRole(config, "viewer");
    const [row] = redactRecords(dealRows, hidden, DEAL_FIELD_ALIASES);

    expect(row.dealName).toBeUndefined();
    expect(row.amount).toBeUndefined();
    // Derived per-record money fields follow the deals.amount rule
    expect(row.weightedAmount).toBeUndefined();
    // Unrestricted fields survive
    expect(row.stage).toBe("negotiation");
    expect(row.closeDate).toBe("2026-09-30");
    expect(row.flags).toEqual(["stale"]);
  });

  it("returns rows unchanged for an admin", () => {
    const hidden = hiddenFieldsForRole(config, "admin");
    const [row] = redactRecords(dealRows, hidden, DEAL_FIELD_ALIASES);
    expect(row).toEqual(dealRows[0]);
  });

  it("filters nested raw properties objects key-by-key", () => {
    const rows = [
      {
        hubspot_id: "9",
        properties: { dealname: "Acme", amount: "5000", pipeline: "default" },
      },
    ];
    const hidden = new Set(["amount"]);
    const [row] = redactRecords(rows, hidden);
    expect(row.properties).toEqual({ dealname: "Acme", pipeline: "default" });
  });

  it("applies company aliases against the companies scope", () => {
    const rows = [{ hubspotId: "c1", companyName: "Globex", totalArr: 90000 }];
    const hidden = new Set(["name"]);
    const [row] = redactRecords(rows, hidden, COMPANY_FIELD_ALIASES);
    expect(row.companyName).toBeUndefined();
    expect(row.totalArr).toBe(90000);
  });

  it("is a no-op when nothing is hidden", () => {
    const rows = [{ dealName: "Acme", amount: 1 }];
    expect(redactRecords(rows, new Set())).toBe(rows);
  });
});

describe("redactRecord", () => {
  it("does not mutate the input record", () => {
    const record = { dealName: "Acme", amount: 100 };
    const hidden = new Set(["amount"]);
    const result = redactRecord(record, hidden, DEAL_FIELD_ALIASES);
    expect(result.amount).toBeUndefined();
    expect(record.amount).toBe(100);
  });
});

describe("getScopedFieldVisibility / getScopedVisibilityMap", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("loads and scopes the org config per object type", async () => {
    mockFindFirst.mockResolvedValue({
      orgConfig: {
        fieldVisibility: {
          "deals.amount": "admin",
          "companies.name": "manager",
        },
      },
    });

    const map = await getScopedVisibilityMap("org-1", ["deals", "companies"]);
    expect(map.deals).toEqual({ amount: "admin" });
    expect(map.companies).toEqual({ name: "manager" });
    expect(mockFindFirst).toHaveBeenCalledTimes(1);
  });

  it("returns an empty config when the org has no fieldVisibility", async () => {
    mockFindFirst.mockResolvedValue({ orgConfig: {} });
    const config = await getScopedFieldVisibility("org-1", "deals");
    expect(config).toEqual({});
  });
});

describe("field-visibility route enforcement guard", () => {
  // Every route that returns raw per-record CRM property values must import
  // and call the shared enforcement helper. If a route edit drops the
  // import or the hiddenFieldsForRole call, this test fails in CI.
  // Aggregate-only routes are intentionally absent.
  const ENFORCED_ROUTES = [
    "src/app/api/activity/cold-deals/route.ts",
    "src/app/api/activity/top-engaged/route.ts",
    "src/app/api/dashboard/changes/route.ts",
    "src/app/api/pipeline/anomalies/route.ts",
    "src/app/api/pipeline/bubble-data/route.ts",
    "src/app/api/pipeline/coverage/route.ts",
    "src/app/api/pipeline/deal-health/route.ts",
    "src/app/api/pipeline/risk-scores/route.ts",
    "src/app/api/pipeline/risks/route.ts",
    "src/app/api/pipeline/slipping-deals/route.ts",
    "src/app/api/pipeline/snapshots/route.ts",
    "src/app/api/pipeline/waterfall/route.ts",
    "src/app/api/renewals/history/route.ts",
    "src/app/api/renewals/preview/route.ts",
    "src/app/api/rev-rec/leakage/route.ts",
    "src/app/api/rev-rec/schedules/route.ts",
    "src/app/api/revenue-intelligence/route.ts",
    "src/app/api/revenue-intelligence/account-health/route.ts",
    "src/app/api/schema/properties/route.ts",
    "src/app/api/subscriptions/arr/route.ts",
  ];

  it.each(ENFORCED_ROUTES)("%s imports and calls the enforcement helper", (routePath) => {
    const source = readFileSync(join(process.cwd(), routePath), "utf8");
    expect(source).toContain('from "@/lib/auth/apply-field-visibility"');
    expect(source).toContain("hiddenFieldsForRole(");
  });

  it("the CRM query route keeps its original field-visibility enforcement", () => {
    const source = readFileSync(
      join(process.cwd(), "src/app/api/crm/query/route.ts"),
      "utf8"
    );
    expect(source).toContain("filterFieldsByRole");
  });
});
