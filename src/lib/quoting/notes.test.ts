import { describe, expect, it } from "vitest";
import { DEFAULT_NOTE_COLOR, NOTE_BODY_MAX_LENGTH, toNoteSummary, validateNoteInput } from "./notes";

function row(over: Record<string, unknown> = {}) {
  return {
    id: "n1",
    orgId: "o1",
    userId: "u1",
    body: "remember to follow up",
    color: "neutral",
    dealId: null,
    dealName: null,
    createdAt: new Date("2026-07-14T10:00:00.000Z"),
    updatedAt: new Date("2026-07-14T11:00:00.000Z"),
    ...over,
  };
}

describe("validateNoteInput", () => {
  it("rejects an empty note", () => {
    const { errors } = validateNoteInput({ body: "   " });
    expect(errors.body).toBeTruthy();
  });

  it("enforces the length cap", () => {
    const { errors } = validateNoteInput({ body: "x".repeat(NOTE_BODY_MAX_LENGTH + 1) });
    expect(errors.body?.[0]).toContain(String(NOTE_BODY_MAX_LENGTH));
  });

  it("accepts a note at the cap", () => {
    const { value, errors } = validateNoteInput({ body: "y".repeat(NOTE_BODY_MAX_LENGTH) });
    expect(errors.body).toBeUndefined();
    expect(value?.body.length).toBe(NOTE_BODY_MAX_LENGTH);
  });

  it("coerces the body to plain text (strips markup)", () => {
    const { value } = validateNoteInput({ body: "hello <script>alert(1)</script> <b>world</b>" });
    expect(value?.body).not.toContain("<");
    expect(value?.body).toContain("hello");
    expect(value?.body).toContain("world");
  });

  it("defaults the color and rejects an unknown one", () => {
    expect(validateNoteInput({ body: "n" }).value?.color).toBe(DEFAULT_NOTE_COLOR);
    expect(validateNoteInput({ body: "n", color: "amber" }).errors.color).toBeTruthy();
    expect(validateNoteInput({ body: "n", color: "good" }).value?.color).toBe("good");
  });

  it("keeps the deal tag and its label only when a dealId is given", () => {
    const tagged = validateNoteInput({ body: "n", dealId: "9001", dealName: "Globex renewal" });
    expect(tagged.value?.dealId).toBe("9001");
    expect(tagged.value?.dealName).toBe("Globex renewal");

    // A dealName without a dealId is a general note — the orphan label is dropped.
    const general = validateNoteInput({ body: "n", dealName: "Globex renewal" });
    expect(general.value?.dealId).toBeNull();
    expect(general.value?.dealName).toBeNull();
  });
});

describe("toNoteSummary", () => {
  it("serializes dates to ISO and falls back to the default color", () => {
    const summary = toNoteSummary(row({ color: "bogus" }) as never);
    expect(summary.color).toBe(DEFAULT_NOTE_COLOR);
    expect(summary.createdAt).toBe("2026-07-14T10:00:00.000Z");
  });
});
