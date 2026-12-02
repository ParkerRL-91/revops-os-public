import { describe, it, expect } from "vitest";
import {
  buildImmediateEmailHtml,
  buildImmediateEmailSubject,
  buildDigestEmailHtml,
  buildDigestEmailSubject,
} from "./email-templates";

describe("buildImmediateEmailHtml", () => {
  it("produces valid HTML with title and message", () => {
    const html = buildImmediateEmailHtml({
      title: "Deal Lost: Acme Corp",
      message: "Acme Corp was lost ($50,000)",
      severity: "error",
      eventType: "deal_lost",
      entityType: "deals",
      createdAt: "2026-03-15T10:00:00Z",
    });
    expect(html).toContain("Deal Lost: Acme Corp");
    expect(html).toContain("Acme Corp was lost");
    expect(html).toContain("[CRITICAL]");
    expect(html).toContain("#dc2626"); // error color
  });

  it("uses warning color for warning severity", () => {
    const html = buildImmediateEmailHtml({
      title: "Stale Deal",
      message: "No activity",
      severity: "warning",
      eventType: "deal_stale",
      entityType: "deals",
      createdAt: "2026-03-15T10:00:00Z",
    });
    expect(html).toContain("#f59e0b");
    expect(html).toContain("[WARNING]");
  });

  it("uses info color for info severity", () => {
    const html = buildImmediateEmailHtml({
      title: "New Deal",
      message: "New deal entered",
      severity: "info",
      eventType: "deal_new",
      entityType: "deals",
      createdAt: "2026-03-15T10:00:00Z",
    });
    expect(html).toContain("#3b82f6");
    expect(html).toContain("[INFO]");
  });

  it("escapes HTML in title and message", () => {
    const html = buildImmediateEmailHtml({
      title: 'Deal <script>alert("xss")</script>',
      message: "Message with & and <br>",
      severity: "info",
      eventType: "deal_new",
      entityType: "deals",
      createdAt: "2026-03-15T10:00:00Z",
    });
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&amp;");
  });
});

describe("buildImmediateEmailSubject", () => {
  it("includes severity label", () => {
    expect(buildImmediateEmailSubject({
      title: "Deal Lost",
      message: "",
      severity: "error",
      eventType: "deal_lost",
      entityType: "deals",
      createdAt: "",
    })).toBe("[CRITICAL] Deal Lost");
  });

  it("uses WARNING for warning severity", () => {
    expect(buildImmediateEmailSubject({
      title: "Stale Deal",
      message: "",
      severity: "warning",
      eventType: "deal_stale",
      entityType: "deals",
      createdAt: "",
    })).toBe("[WARNING] Stale Deal");
  });
});

describe("buildDigestEmailHtml", () => {
  it("produces HTML with all severity sections", () => {
    const events = [
      { title: "Deal Lost", message: "Lost", severity: "error", eventType: "deal_lost", entityType: "deals", createdAt: "2026-03-15T10:00:00Z" },
      { title: "Stale Deal", message: "Stale", severity: "warning", eventType: "deal_stale", entityType: "deals", createdAt: "2026-03-15T10:00:00Z" },
      { title: "New Deal", message: "New", severity: "info", eventType: "deal_new", entityType: "deals", createdAt: "2026-03-15T10:00:00Z" },
    ];
    const html = buildDigestEmailHtml(events);
    expect(html).toContain("Daily Digest");
    expect(html).toContain("Critical");
    expect(html).toContain("Warnings");
    expect(html).toContain("Info");
    expect(html).toContain("3 events");
  });

  it("includes org name when provided", () => {
    const html = buildDigestEmailHtml([], "Acme Corp");
    expect(html).toContain("Acme Corp");
  });

  it("omits severity sections with no events", () => {
    const events = [
      { title: "New Deal", message: "New", severity: "info", eventType: "deal_new", entityType: "deals", createdAt: "2026-03-15T10:00:00Z" },
    ];
    const html = buildDigestEmailHtml(events);
    expect(html).not.toContain("Critical (");
    expect(html).not.toContain("Warnings (");
    expect(html).toContain("Info (1)");
  });
});

describe("buildDigestEmailSubject", () => {
  it("pluralizes correctly for multiple events", () => {
    expect(buildDigestEmailSubject(5)).toBe("RevOps Daily Digest: 5 events today");
  });

  it("singular for 1 event", () => {
    expect(buildDigestEmailSubject(1)).toBe("RevOps Daily Digest: 1 event today");
  });
});
