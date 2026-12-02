import { describe, expect, it } from "vitest";
import { builderEntityId, quotingNotificationHref } from "./notification-links";
import { entityUrl } from "@/lib/notifications/dispatcher";

const BUILD = "0b6f2c1e-3a4d-4e5f-8a9b-1c2d3e4f5a6b";
const QUOTE = "7d1c9a22-5b3e-4f60-9c8d-2e3f4a5b6c7d";

describe("quotingNotificationHref", () => {
  it("opens the review page for submitted and stale-approval alerts", () => {
    expect(quotingNotificationHref("quote_submitted", BUILD)).toBe(`/quoting/review/${BUILD}`);
    expect(quotingNotificationHref("quote_stale_approval", BUILD)).toBe(`/quoting/review/${BUILD}`);
  });

  it("opens the builder for approved and rejected quotes from the encoded deal and quote ids", () => {
    const entityId = builderEntityId("123456", QUOTE);
    expect(quotingNotificationHref("quote_approved", entityId)).toBe(`/quoting/build?dealId=123456&quoteId=${QUOTE}`);
    expect(quotingNotificationHref("quote_rejected", entityId)).toBe(`/quoting/build?dealId=123456&quoteId=${QUOTE}`);
  });

  it("returns null rather than a broken link when the builder ids are missing or malformed", () => {
    expect(quotingNotificationHref("quote_approved", BUILD)).toBeNull();
    expect(quotingNotificationHref("quote_rejected", "abc:../../x")).toBeNull();
    expect(quotingNotificationHref("quote_submitted", "not a uuid")).toBeNull();
    expect(quotingNotificationHref("quote_expired", BUILD)).toBeNull();
    expect(quotingNotificationHref("deal_new", BUILD)).toBeNull();
  });

  it("falls back to the build id when a build has no quote to open", () => {
    expect(builderEntityId("123456", null, BUILD)).toBe(BUILD);
  });
});

describe("dispatcher entityUrl for quoting events", () => {
  it("maps quotes notifications through the shared mapper and leaves other types alone", () => {
    expect(entityUrl("quotes", BUILD, "quote_submitted")).toBe(`/quoting/review/${BUILD}`);
    expect(entityUrl("quotes", builderEntityId("9", QUOTE), "quote_rejected")).toBe(`/quoting/build?dealId=9&quoteId=${QUOTE}`);
    expect(entityUrl("quotes", BUILD, "quote_expired")).toBe("/quoting");
    expect(entityUrl("deals", "1")).toBe("/pipeline");
  });
});
