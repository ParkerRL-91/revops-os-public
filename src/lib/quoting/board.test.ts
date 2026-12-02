/**
 * Quote board — the pure buildBoard grouping. Covers column mapping per
 * approval state (incl. REJECTED and FAILED landing in Draft), quote-vs-build
 * merge/dedupe, the role-aware default views and toggle, waiting-on-me
 * computation, the staleness flag against a configurable threshold, and card
 * click targets.
 */
import { describe, it, expect } from "vitest";
import {
  buildBoard,
  resolveView,
  viewsForRole,
  type BoardBuildInput,
  type BoardQuoteInput,
  type BoardStepInput,
} from "./board";

const NOW = new Date("2026-07-13T12:00:00Z");
const HOUR = 60 * 60 * 1000;

function step(o: Partial<BoardStepInput> = {}): BoardStepInput {
  return {
    stepOrder: 0,
    approverUserId: null,
    approverGroup: null,
    state: "PENDING",
    reason: null,
    createdAt: NOW,
    ...o,
  };
}

function build(o: Partial<BoardBuildInput> = {}): BoardBuildInput {
  return {
    id: o.id ?? "b1",
    buildId: o.buildId ?? "client-b1",
    dealId: o.dealId ?? "9001",
    parentQuoteId: o.parentQuoteId ?? null,
    title: o.title ?? "Acme quote",
    status: o.status ?? "PENDING",
    approvalState: o.approvalState ?? "DRAFT",
    createdByUserId: o.createdByUserId ?? "rep1",
    approvedSnapshot: o.approvedSnapshot ?? null,
    attachError: o.attachError ?? null,
    pdfUrl: o.pdfUrl ?? null,
    exportVersion: o.exportVersion ?? null,
    exportSuperseded: o.exportSuperseded ?? false,
    createdAt: o.createdAt ?? NOW,
    updatedAt: o.updatedAt ?? NOW,
    approvals: o.approvals ?? [],
  };
}

function quote(o: Partial<BoardQuoteInput> = {}): BoardQuoteInput {
  return {
    id: o.id ?? "q1",
    dealId: o.dealId ?? "8001",
    createdByUserId: o.createdByUserId ?? "rep1",
    name: o.name ?? "Quote",
    isPrimary: o.isPrimary ?? false,
    payload: o.payload ?? {},
    createdAt: o.createdAt ?? NOW,
    updatedAt: o.updatedAt ?? NOW,
  };
}

const names = new Map([
  ["rep1", "Rep One"],
  ["rep2", "Rep Two"],
  ["appr1", "Approver One"],
  ["appr2", "Approver Two"],
]);

function run(
  builds: BoardBuildInput[],
  quotes: BoardQuoteInput[],
  session: { userId: string; role: "REP" | "APPROVER" | "ADMIN" },
  requestedView?: string | null,
  staleHours = 48,
) {
  return buildBoard({ builds, quotes, names, session, requestedView, staleHours, now: NOW });
}

const ADMIN = { userId: "admin1", role: "ADMIN" as const };

// ── Column mapping ────────────────────────────────────────────────────────────

describe("buildBoard — column mapping", () => {
  it("maps each approvalState to its column", () => {
    const board = run(
      [
        build({ id: "d", approvalState: "DRAFT", buildId: "c-d" }),
        build({ id: "p", approvalState: "PENDING_APPROVAL", buildId: "c-p", approvals: [step({ approverUserId: "appr1" })] }),
        build({ id: "a", approvalState: "APPROVED", buildId: "c-a" }),
        build({ id: "e", approvalState: "EXPORTED", buildId: "c-e", status: "CREATED" }),
      ],
      [],
      ADMIN,
    );
    expect(board.columns.draft.map((c) => c.id)).toEqual(["d"]);
    expect(board.columns.awaiting.map((c) => c.id)).toEqual(["p"]);
    expect(board.columns.approved.map((c) => c.id)).toEqual(["a"]);
    expect(board.columns.exported.map((c) => c.id)).toEqual(["e"]);
    expect(board.counts).toEqual({ draft: 1, awaiting: 1, approved: 1, exported: 1 });
  });

  it("renders a REJECTED build in Draft with the rejection reason", () => {
    const board = run(
      [
        build({
          id: "r",
          approvalState: "REJECTED",
          buildId: "c-r",
          approvals: [step({ state: "REJECTED", reason: "Discount too high" })],
        }),
      ],
      [],
      ADMIN,
    );
    expect(board.columns.draft).toHaveLength(1);
    expect(board.columns.draft[0].rejectionReason).toBe("Discount too high");
    expect(board.columns.draft[0].href).toBe("/quoting/build?dealId=9001");
  });

  it("renders a FAILED build in Draft with an error note regardless of approvalState", () => {
    const board = run(
      [build({ id: "f", status: "FAILED", approvalState: "PENDING_APPROVAL", buildId: "c-f" })],
      [],
      ADMIN,
    );
    expect(board.columns.draft).toHaveLength(1);
    expect(board.columns.awaiting).toHaveLength(0);
    expect(board.columns.draft[0].errorNote).toContain("failed");
  });
});

// ── Quote/build merge ─────────────────────────────────────────────────────────

describe("buildBoard — quote/build merge", () => {
  it("shows a not-yet-built quote in Draft", () => {
    const board = run([], [quote({ id: "q1", dealId: "8001" })], ADMIN);
    expect(board.columns.draft).toHaveLength(1);
    expect(board.columns.draft[0].source).toBe("quote");
    expect(board.columns.draft[0].href).toBe("/quoting/build?dealId=8001&quoteId=q1");
  });

  it("drops a quote once a build points at it via parentQuoteId", () => {
    const board = run(
      [build({ id: "b1", parentQuoteId: "q1" })],
      [quote({ id: "q1" })],
      ADMIN,
    );
    expect(board.columns.draft.filter((c) => c.source === "quote")).toHaveLength(0);
    expect(board.columns.draft.filter((c) => c.source === "build")).toHaveLength(1);
  });

  it("carries the owning quote's name and primary flag onto its build card", () => {
    const board = run(
      [build({ id: "b1", parentQuoteId: "q1" })],
      [quote({ id: "q1", name: "Enterprise plan", isPrimary: true })],
      ADMIN,
    );
    const card = board.columns.draft.find((c) => c.source === "build")!;
    expect(card.quoteName).toBe("Enterprise plan");
    expect(card.isPrimary).toBe(true);
  });

  it("a legacy quote-less build falls back to its title with no primary flag", () => {
    const board = run([build({ id: "b1", title: "Acme quote" })], [], ADMIN);
    const card = board.columns.draft[0];
    expect(card.quoteName).toBe("Acme quote");
    expect(card.isPrimary).toBe(false);
  });

  it("counts edits + custom sections from the quote payload as the stitch badge", () => {
    const board = run(
      [],
      [quote({ payload: { edits: { s1: "<p>x</p>" }, customSections: { c1: { id: "c1", name: "n", html: "" } } } })],
      ADMIN,
    );
    expect(board.columns.draft[0].customCount).toBe(2);
  });

  it("renders two quotes on one deal as two cards with exactly one primary", () => {
    const board = run(
      [build({ id: "b1", dealId: "8001", parentQuoteId: "qa" })],
      [
        quote({ id: "qa", dealId: "8001", name: "Primary quote", isPrimary: true }),
        quote({ id: "qb", dealId: "8001", name: "Alternative quote", isPrimary: false }),
      ],
      ADMIN,
    );
    // qa is represented by its build card; qb renders as its own quote card.
    const dealCards = board.columns.draft.filter((c) => c.dealId === "8001");
    expect(dealCards).toHaveLength(2);
    expect(dealCards.filter((c) => c.isPrimary)).toHaveLength(1);
    expect(dealCards.find((c) => c.source === "build")!.quoteName).toBe("Primary quote");
    expect(dealCards.find((c) => c.source === "quote")!.quoteName).toBe("Alternative quote");
  });

  it("counts edited/custom snapshot sections from a build as the stitch badge", () => {
    const board = run(
      [
        build({
          approvedSnapshot: {
            sections: [{ edited: true }, { custom: true }, { edited: false, custom: false }],
          },
        }),
      ],
      [],
      ADMIN,
    );
    expect(board.columns.draft[0].customCount).toBe(2);
  });
});

// ── Role defaults + views ─────────────────────────────────────────────────────

describe("role defaults and available views", () => {
  it("reps default to Mine with Mine/All available", () => {
    expect(viewsForRole("REP")).toEqual({ default: "mine", available: ["mine", "all"] });
  });
  it("approvers default to Waiting on me with all three views", () => {
    expect(viewsForRole("APPROVER")).toEqual({ default: "waiting", available: ["mine", "waiting", "all"] });
  });
  it("admins default to All with all three views", () => {
    expect(viewsForRole("ADMIN")).toEqual({ default: "all", available: ["mine", "waiting", "all"] });
  });
  it("resolveView falls back to the role default when the request is not allowed", () => {
    expect(resolveView("waiting", "REP")).toBe("mine"); // reps cannot request waiting
    expect(resolveView("all", "REP")).toBe("all");
    expect(resolveView(null, "ADMIN")).toBe("all");
  });
});

describe("buildBoard — view filtering", () => {
  const mine = build({ id: "mine", buildId: "c-mine", createdByUserId: "rep1" });
  const theirs = build({ id: "theirs", buildId: "c-theirs", createdByUserId: "rep2" });

  it("Mine shows only the caller's own builds and quotes", () => {
    const board = run(
      [mine, theirs],
      [quote({ id: "qm", createdByUserId: "rep1" }), quote({ id: "qt", createdByUserId: "rep2" })],
      { userId: "rep1", role: "REP" },
      "mine",
    );
    const ids = board.columns.draft.map((c) => c.id).sort();
    expect(ids).toEqual(["mine", "quote-qm"]);
  });

  it("All shows every quote for a rep (internal tool, no secrecy)", () => {
    const board = run([mine, theirs], [], { userId: "rep1", role: "REP" }, "all");
    expect(board.columns.draft.map((c) => c.id).sort()).toEqual(["mine", "theirs"]);
  });

  it("Waiting on me filters Awaiting to the caller's steps but keeps other columns as context", () => {
    const waitingOnMe = build({
      id: "wom",
      buildId: "c-wom",
      approvalState: "PENDING_APPROVAL",
      approvals: [step({ approverUserId: "appr1" })],
    });
    const waitingOnOther = build({
      id: "woo",
      buildId: "c-woo",
      approvalState: "PENDING_APPROVAL",
      approvals: [step({ approverUserId: "appr2" })],
    });
    const someoneElsesDraftBuild = build({ id: "ctx", buildId: "c-ctx", approvalState: "DRAFT", createdByUserId: "rep2" });
    const board = run(
      [waitingOnMe, waitingOnOther, someoneElsesDraftBuild],
      [],
      { userId: "appr1", role: "APPROVER" },
      "waiting",
    );
    expect(board.columns.awaiting.map((c) => c.id)).toEqual(["wom"]);
    // Draft column still shows others' quotes for context
    expect(board.columns.draft.map((c) => c.id)).toEqual(["ctx"]);
  });
});

// ── Waiting-on-me: single + any-of ────────────────────────────────────────────

describe("waiting-on-me computation", () => {
  it("includes an any-of step that names the caller", () => {
    const b = build({
      id: "anyof",
      approvalState: "PENDING_APPROVAL",
      approvals: [step({ approverUserId: null, approverGroup: ["appr1", "appr2"] })],
    });
    const board = run([b], [], { userId: "appr2", role: "APPROVER" }, "waiting");
    expect(board.columns.awaiting.map((c) => c.id)).toEqual(["anyof"]);
  });

  it("only considers the first still-pending step", () => {
    const b = build({
      id: "chain",
      approvalState: "PENDING_APPROVAL",
      approvals: [
        step({ stepOrder: 0, state: "APPROVED", approverUserId: "appr1" }),
        step({ stepOrder: 1, state: "PENDING", approverUserId: "appr2" }),
      ],
    });
    // appr1 already decided step 0; the current step is appr2's
    expect(run([b], [], { userId: "appr1", role: "APPROVER" }, "waiting").columns.awaiting).toHaveLength(0);
    expect(run([b], [], { userId: "appr2", role: "APPROVER" }, "waiting").columns.awaiting).toHaveLength(1);
  });
});

// ── Staleness ─────────────────────────────────────────────────────────────────

describe("staleness flag", () => {
  function awaiting(stepAgeHours: number) {
    return build({
      id: "s",
      approvalState: "PENDING_APPROVAL",
      approvals: [step({ approverUserId: "appr1", createdAt: new Date(NOW.getTime() - stepAgeHours * HOUR) })],
    });
  }

  it("flags an awaiting card older than the threshold", () => {
    expect(run([awaiting(50)], [], ADMIN, "all", 48).columns.awaiting[0].stale).toBe(true);
  });
  it("does not flag under the threshold", () => {
    expect(run([awaiting(10)], [], ADMIN, "all", 48).columns.awaiting[0].stale).toBe(false);
  });
  it("respects a changed staleApprovalHours setting", () => {
    expect(run([awaiting(50)], [], ADMIN, "all", 72).columns.awaiting[0].stale).toBe(false);
    expect(run([awaiting(50)], [], ADMIN, "all", 24).columns.awaiting[0].stale).toBe(true);
  });
});

// ── Card click targets ────────────────────────────────────────────────────────

describe("card click targets", () => {
  it("awaiting cards deep-link an approver to the review page", () => {
    const b = build({ id: "rev", approvalState: "PENDING_APPROVAL", approvals: [step({ approverUserId: "appr1" })] });
    const board = run([b], [], { userId: "appr1", role: "APPROVER" }, "all");
    expect(board.columns.awaiting[0].href).toBe("/quoting/review/rev");
    expect(board.columns.awaiting[0].pendingOn).toEqual(["Approver One"]);
  });

  it("awaiting cards link a rep to the builder (reps cannot review)", () => {
    const b = build({ id: "rev", approvalState: "PENDING_APPROVAL", approvals: [step({ approverUserId: "appr1" })] });
    const board = run([b], [], { userId: "rep1", role: "REP" }, "all");
    expect(board.columns.awaiting[0].href).toBe("/quoting/build?dealId=9001");
  });

  it("an exported card with a PDF and no attach error links to the PDF", () => {
    const b = build({ id: "e", approvalState: "EXPORTED", status: "CREATED", pdfUrl: "https://files/x.pdf" });
    expect(run([b], [], ADMIN, "all").columns.exported[0].href).toBe("https://files/x.pdf");
  });

  it("an exported card with an attach error links to the builder to retry", () => {
    const b = build({
      id: "e",
      approvalState: "EXPORTED",
      status: "CREATED",
      pdfUrl: "https://files/x.pdf",
      attachError: "upload failed",
    });
    const card = run([b], [], ADMIN, "all").columns.exported[0];
    expect(card.href).toBe("/quoting/build?dealId=9001");
    expect(card.attachError).toBe("upload failed");
  });

  it("approved cards link to the builder to export", () => {
    const b = build({ id: "a", approvalState: "APPROVED" });
    expect(run([b], [], ADMIN, "all").columns.approved[0].href).toBe("/quoting/build?dealId=9001");
  });
});

describe("buildBoard — deal labels", () => {
  const dealLabels = new Map([
    ["8001", { name: "Acme renewal", amount: 5000, currency: "USD" }],
    ["9001", { name: "Globex expansion", amount: 7000, currency: "EUR" }],
  ]);

  it("names and prices a draft quote card from the synced deal", () => {
    const board = buildBoard({ builds: [], quotes: [quote()], names, session: ADMIN, staleHours: 48, now: NOW, dealLabels });
    expect(board.columns.draft[0]).toMatchObject({ dealName: "Acme renewal", amount: 5000, currency: "USD" });
  });

  it("falls back to the synced deal for a build without a snapshot, and prefers the submitted snapshot", () => {
    const bare = build({ id: "bare", approvalState: "PENDING_APPROVAL", approvals: [step({ approverUserId: "appr1" })] });
    const snap = build({
      id: "snap",
      approvalState: "PENDING_APPROVAL",
      approvals: [step({ approverUserId: "appr1" })],
      approvedSnapshot: { dealName: "Globex (quoted)", amount: 6400, currency: "EUR" },
    });
    const board = buildBoard({ builds: [bare, snap], quotes: [], names, session: ADMIN, staleHours: 48, now: NOW, dealLabels });
    const byId = Object.fromEntries(board.columns.awaiting.map((c) => [c.id, c]));
    expect(byId.bare).toMatchObject({ dealName: "Globex expansion", amount: 7000, currency: "EUR" });
    expect(byId.snap).toMatchObject({ dealName: "Globex (quoted)", amount: 6400, currency: "EUR" });
  });

  it("keeps the deal id only when the deal is not synced", () => {
    const board = buildBoard({ builds: [], quotes: [quote({ dealId: "404" })], names, session: ADMIN, staleHours: 48, now: NOW, dealLabels });
    expect(board.columns.draft[0]).toMatchObject({ dealName: "Deal 404", amount: null });
  });
});

