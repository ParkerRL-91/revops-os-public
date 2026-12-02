import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { entityHref } from "./notification-bell";

const BUILD = "0b6f2c1e-3a4d-4e5f-8a9b-1c2d3e4f5a6b";
const QUOTE = "7d1c9a22-5b3e-4f60-9c8d-2e3f4a5b6c7d";

describe("notification bell entityHref", () => {
  it("opens the approver review page for a submitted quote", () => {
    expect(entityHref({ entityType: "quotes", sourceType: "quote_submitted", entityId: BUILD })).toBe(`/quoting/review/${BUILD}`);
  });

  it("opens the builder for an approved or rejected quote", () => {
    const entityId = `123456:${QUOTE}`;
    expect(entityHref({ entityType: "quotes", sourceType: "quote_approved", entityId })).toBe(`/quoting/build?dealId=123456&quoteId=${QUOTE}`);
    expect(entityHref({ entityType: "quotes", sourceType: "quote_rejected", entityId })).toBe(`/quoting/build?dealId=123456&quoteId=${QUOTE}`);
  });

  it("falls back to the approvals queue when a quoting alert has no link", () => {
    expect(entityHref({ entityType: "quotes", sourceType: "quote_expired", entityId: BUILD })).toBe("/quoting/approvals");
    expect(entityHref({ entityType: "quotes", sourceType: "quote_approved", entityId: null })).toBe("/quoting/approvals");
  });

  it("keeps the other entity types unchanged", () => {
    expect(entityHref({ entityType: "deals", sourceType: "deal_stage_change", entityId: "1" })).toBe("/pipeline");
    expect(entityHref({ entityType: null, sourceType: "system", entityId: null })).toBe("/notifications");
  });
});

describe("notifications page shares the bell mapping", () => {
  const page = readFileSync(join(process.cwd(), "src/app/(dashboard)/notifications/page.tsx"), "utf8");

  it("imports entityHref from the bell and defines no copy of its own", () => {
    expect(page).toMatch(/import\s*\{[^}]*\bentityHref\b[^}]*\}\s*from\s*"@\/components\/notifications\/notification-bell"/);
    expect(page).not.toMatch(/function\s+entityHref\b/);
  });

  it("passes the whole notification and navigates for every href", () => {
    expect(page).toMatch(/entityHref\(n\)/);
    expect(page).not.toMatch(/!==\s*"\/notifications"/);
  });
});
