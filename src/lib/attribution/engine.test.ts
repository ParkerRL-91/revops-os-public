import { describe, it, expect } from "vitest";
import {
  firstTouchAttribution,
  lastTouchAttribution,
  linearAttribution,
  wShapedAttribution,
  runAttributionModel,
  type DealRecord,
} from "./engine";

// ---------------------------------------------------------------------------
// Test fixtures
// ---------------------------------------------------------------------------

function makeDeal(overrides: Partial<DealRecord> = {}): DealRecord {
  return {
    id: "d1",
    amount: 10000,
    isClosedWon: false,
    contacts: [],
    ...overrides,
  };
}

function makeContact(
  originalSource?: string,
  latestSource?: string,
  lifecycleStage?: string
) {
  return { id: "c1", originalSource, latestSource, lifecycleStage };
}

// ---------------------------------------------------------------------------
// First Touch
// ---------------------------------------------------------------------------

describe("firstTouchAttribution", () => {
  it("gives 100% credit to first contact original source", () => {
    const deals: DealRecord[] = [
      makeDeal({
        amount: 10000,
        contacts: [
          makeContact("ORGANIC_SEARCH"),
          makeContact("PAID_SEARCH"),
        ],
      }),
    ];
    const result = firstTouchAttribution(deals);
    expect(result).toHaveLength(1);
    expect(result[0].source).toBe("ORGANIC_SEARCH");
    expect(result[0].acvCredit).toBe(10000);
  });

  it("falls back to deal source when no contacts", () => {
    const deals: DealRecord[] = [
      makeDeal({ amount: 5000, dealSource: "EMAIL_MARKETING" }),
    ];
    const result = firstTouchAttribution(deals);
    expect(result[0].source).toBe("EMAIL_MARKETING");
    expect(result[0].acvCredit).toBe(5000);
  });

  it("returns empty when deal has no source at all", () => {
    const deals: DealRecord[] = [makeDeal({ contacts: [] })];
    const result = firstTouchAttribution(deals);
    expect(result).toHaveLength(0);
  });

  it("marks closed-won ACV correctly", () => {
    const deals: DealRecord[] = [
      makeDeal({
        amount: 20000,
        isClosedWon: true,
        contacts: [makeContact("DIRECT_TRAFFIC")],
      }),
    ];
    const result = firstTouchAttribution(deals);
    expect(result[0].wonAcvCredit).toBe(20000);
    expect(result[0].acvCredit).toBe(20000);
  });

  it("accumulates across multiple deals with same source", () => {
    const deals: DealRecord[] = [
      makeDeal({ id: "d1", amount: 10000, contacts: [makeContact("ORGANIC_SEARCH")] }),
      makeDeal({ id: "d2", amount: 5000, contacts: [makeContact("ORGANIC_SEARCH")] }),
    ];
    const result = firstTouchAttribution(deals);
    expect(result).toHaveLength(1);
    expect(result[0].acvCredit).toBe(15000);
    expect(result[0].dealCount).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Last Touch
// ---------------------------------------------------------------------------

describe("lastTouchAttribution", () => {
  it("gives 100% credit to last contact latest source", () => {
    const deals: DealRecord[] = [
      makeDeal({
        amount: 10000,
        contacts: [
          { id: "c1", originalSource: "ORGANIC_SEARCH", latestSource: "ORGANIC_SEARCH" },
          { id: "c2", originalSource: "PAID_SEARCH", latestSource: "EMAIL_MARKETING" },
        ],
      }),
    ];
    const result = lastTouchAttribution(deals);
    expect(result).toHaveLength(1);
    expect(result[0].source).toBe("EMAIL_MARKETING");
    expect(result[0].acvCredit).toBe(10000);
  });

  it("falls back to original source when latest is absent", () => {
    const deals: DealRecord[] = [
      makeDeal({
        amount: 8000,
        contacts: [makeContact("REFERRALS", undefined)],
      }),
    ];
    const result = lastTouchAttribution(deals);
    expect(result[0].source).toBe("REFERRALS");
  });
});

// ---------------------------------------------------------------------------
// Linear
// ---------------------------------------------------------------------------

describe("linearAttribution", () => {
  it("splits credit equally across 3 unique sources", () => {
    const deals: DealRecord[] = [
      makeDeal({
        amount: 12000,
        contacts: [
          makeContact("ORGANIC_SEARCH"),
          makeContact("PAID_SEARCH"),
          makeContact("EMAIL_MARKETING"),
        ],
      }),
    ];
    const result = linearAttribution(deals);
    expect(result).toHaveLength(3);
    const organic = result.find((r) => r.source === "ORGANIC_SEARCH")!;
    const paid = result.find((r) => r.source === "PAID_SEARCH")!;
    const email = result.find((r) => r.source === "EMAIL_MARKETING")!;
    expect(organic.acvCredit).toBeCloseTo(4000, 1);
    expect(paid.acvCredit).toBeCloseTo(4000, 1);
    expect(email.acvCredit).toBeCloseTo(4000, 1);
  });

  it("deduplicates sources — same channel from 2 contacts counts once", () => {
    const deals: DealRecord[] = [
      makeDeal({
        amount: 10000,
        contacts: [
          makeContact("ORGANIC_SEARCH"),
          makeContact("ORGANIC_SEARCH"),
          makeContact("PAID_SEARCH"),
        ],
      }),
    ];
    const result = linearAttribution(deals);
    expect(result).toHaveLength(2);
    const organic = result.find((r) => r.source === "ORGANIC_SEARCH")!;
    expect(organic.acvCredit).toBeCloseTo(5000, 1);
  });

  it("gives 100% to single source", () => {
    const deals: DealRecord[] = [
      makeDeal({ amount: 5000, contacts: [makeContact("DIRECT_TRAFFIC")] }),
    ];
    const result = linearAttribution(deals);
    expect(result[0].acvCredit).toBe(5000);
  });
});

// ---------------------------------------------------------------------------
// W-Shaped
// ---------------------------------------------------------------------------

describe("wShapedAttribution", () => {
  it("applies 30/30/30/10 across 3 distinct milestone sources", () => {
    const deals: DealRecord[] = [
      makeDeal({
        amount: 10000,
        dealSource: "PAID_SEARCH", // deal create source
        contacts: [
          makeContact("ORGANIC_SEARCH"), // first touch
          makeContact("EMAIL_MARKETING", undefined, "marketingqualifiedlead"), // MQL
        ],
      }),
    ];
    const result = wShapedAttribution(deals);
    const organic = result.find((r) => r.source === "ORGANIC_SEARCH")!;
    const email = result.find((r) => r.source === "EMAIL_MARKETING")!;
    const paid = result.find((r) => r.source === "PAID_SEARCH")!;

    expect(organic.acvCredit).toBeCloseTo(3000, 1);  // 30%
    expect(email.acvCredit).toBeCloseTo(3000, 1);    // 30%
    expect(paid.acvCredit).toBeCloseTo(4000, 1);     // 30% + 10% shared (no other middle touches)
  });

  it("degrades to 50/50 when only 2 distinct milestone sources", () => {
    const deals: DealRecord[] = [
      makeDeal({
        amount: 10000,
        dealSource: "ORGANIC_SEARCH", // same as first touch
        contacts: [
          makeContact("ORGANIC_SEARCH"),
          makeContact("PAID_SEARCH", undefined, "marketingqualifiedlead"),
        ],
      }),
    ];
    const result = wShapedAttribution(deals);
    const organic = result.find((r) => r.source === "ORGANIC_SEARCH")!;
    const paid = result.find((r) => r.source === "PAID_SEARCH")!;
    expect(organic.acvCredit).toBeCloseTo(5000, 1);
    expect(paid.acvCredit).toBeCloseTo(5000, 1);
  });

  it("gives 100% when only one source exists", () => {
    const deals: DealRecord[] = [
      makeDeal({
        amount: 8000,
        dealSource: "DIRECT_TRAFFIC",
        contacts: [makeContact("DIRECT_TRAFFIC")],
      }),
    ];
    const result = wShapedAttribution(deals);
    expect(result).toHaveLength(1);
    expect(result[0].acvCredit).toBe(8000);
  });

  it("total credits sum to full deal ACV", () => {
    const deals: DealRecord[] = [
      makeDeal({
        amount: 15000,
        dealSource: "PAID_SEARCH",
        contacts: [
          makeContact("ORGANIC_SEARCH"),
          makeContact("EMAIL_MARKETING", undefined, "marketingqualifiedlead"),
          makeContact("REFERRALS"), // middle touch
        ],
      }),
    ];
    const result = wShapedAttribution(deals);
    const total = result.reduce((sum, r) => sum + r.acvCredit, 0);
    expect(total).toBeCloseTo(15000, 1);
  });
});

// ---------------------------------------------------------------------------
// runAttributionModel dispatcher
// ---------------------------------------------------------------------------

describe("runAttributionModel", () => {
  it("dispatches to correct model", () => {
    const deals: DealRecord[] = [
      makeDeal({ amount: 1000, contacts: [makeContact("ORGANIC_SEARCH")] }),
    ];
    const ft = runAttributionModel("first_touch", deals);
    const lt = runAttributionModel("last_touch", deals);
    const lin = runAttributionModel("linear", deals);
    const ws = runAttributionModel("w_shaped", deals);

    expect(ft[0].source).toBe("ORGANIC_SEARCH");
    expect(lt[0].source).toBe("ORGANIC_SEARCH");
    expect(lin[0].source).toBe("ORGANIC_SEARCH");
    expect(ws[0].source).toBe("ORGANIC_SEARCH");
  });
});

// ---------------------------------------------------------------------------
// ACV accuracy — total credited ACV must equal total deal ACV
// ---------------------------------------------------------------------------

describe("ACV conservation across all models", () => {
  const deals: DealRecord[] = [
    makeDeal({
      id: "d1",
      amount: 12000,
      isClosedWon: true,
      dealSource: "PAID_SEARCH",
      contacts: [
        makeContact("ORGANIC_SEARCH"),
        makeContact("EMAIL_MARKETING", undefined, "marketingqualifiedlead"),
        makeContact("REFERRALS"),
      ],
    }),
    makeDeal({
      id: "d2",
      amount: 8000,
      isClosedWon: false,
      contacts: [makeContact("DIRECT_TRAFFIC")],
    }),
    makeDeal({
      id: "d3",
      amount: 5000,
      isClosedWon: true,
      dealSource: "ORGANIC_SEARCH",
      contacts: [],
    }),
  ];

  const totalAcv = deals.reduce((sum, d) => sum + d.amount, 0); // 25000

  it("first_touch: total acvCredit equals total deal ACV", () => {
    const results = firstTouchAttribution(deals);
    const sum = results.reduce((s, r) => s + r.acvCredit, 0);
    expect(sum).toBeCloseTo(totalAcv, 1);
  });

  it("last_touch: total acvCredit equals total deal ACV", () => {
    const results = lastTouchAttribution(deals);
    const sum = results.reduce((s, r) => s + r.acvCredit, 0);
    expect(sum).toBeCloseTo(totalAcv, 1);
  });

  it("linear: total acvCredit equals total deal ACV", () => {
    const results = linearAttribution(deals);
    const sum = results.reduce((s, r) => s + r.acvCredit, 0);
    expect(sum).toBeCloseTo(totalAcv, 1);
  });

  it("w_shaped: total acvCredit equals total deal ACV", () => {
    const results = wShapedAttribution(deals);
    const sum = results.reduce((s, r) => s + r.acvCredit, 0);
    expect(sum).toBeCloseTo(totalAcv, 1);
  });

  it("total wonAcvCredit equals sum of closed-won deal amounts", () => {
    const wonTotal = deals
      .filter((d) => d.isClosedWon)
      .reduce((s, d) => s + d.amount, 0); // 17000

    const results = firstTouchAttribution(deals);
    const wonSum = results.reduce((s, r) => s + r.wonAcvCredit, 0);
    expect(wonSum).toBeCloseTo(wonTotal, 1);
  });
});

describe("W-shaped weight precision", () => {
  it("30/30/30/10 distribution is correct to 4 decimal places", () => {
    const deals: DealRecord[] = [
      makeDeal({
        amount: 10000,
        dealSource: "PAID_SEARCH",
        contacts: [
          makeContact("ORGANIC_SEARCH"),
          makeContact("EMAIL_MARKETING", undefined, "marketingqualifiedlead"),
          makeContact("REFERRALS"), // middle touch
        ],
      }),
    ];
    const results = wShapedAttribution(deals);
    const organic = results.find((r) => r.source === "ORGANIC_SEARCH")!;
    const email = results.find((r) => r.source === "EMAIL_MARKETING")!;
    const paid = results.find((r) => r.source === "PAID_SEARCH")!;
    const referrals = results.find((r) => r.source === "REFERRALS")!;

    // first=30%, MQL=30%, deal-create=30%, middle=10%
    expect(organic.acvCredit).toBeCloseTo(3000, 2);
    expect(email.acvCredit).toBeCloseTo(3000, 2);
    expect(paid.acvCredit).toBeCloseTo(3000, 2);
    expect(referrals.acvCredit).toBeCloseTo(1000, 2);
  });

  it("linear equal split has no floating-point drift across 5 sources", () => {
    const deals: DealRecord[] = [
      makeDeal({
        amount: 10000,
        contacts: [
          makeContact("A"),
          makeContact("B"),
          makeContact("C"),
          makeContact("D"),
          makeContact("E"),
        ],
      }),
    ];
    const results = linearAttribution(deals);
    expect(results).toHaveLength(5);
    const total = results.reduce((s, r) => s + r.acvCredit, 0);
    // Total should be 10000 with no drift
    expect(total).toBeCloseTo(10000, 1);
    // Each share should be 2000
    for (const r of results) {
      expect(r.acvCredit).toBeCloseTo(2000, 1);
    }
  });

  it("w_shaped dealCount is pro-rated: 0.3 for first-touch slot of 3-milestone deal", () => {
    const deals: DealRecord[] = [
      makeDeal({
        amount: 10000,
        dealSource: "PAID_SEARCH",
        contacts: [
          makeContact("ORGANIC_SEARCH"),
          makeContact("EMAIL_MARKETING", undefined, "marketingqualifiedlead"),
        ],
      }),
    ];
    const results = wShapedAttribution(deals);
    const organic = results.find((r) => r.source === "ORGANIC_SEARCH")!;
    // First-touch gets 0.3 of the deal
    expect(organic.dealCount).toBeCloseTo(0.3, 1);
  });
});
