import { describe, it, expect } from "vitest";
import {
  scoreStageAge,
  scoreActivityRecency,
  scoreCloseDateStability,
  scoreContactEngagement,
  scoreStageMomentum,
  compositeScore,
  healthRating,
} from "./deal-health";

// ─── Stage Age ────────────────────────────────────────────────────

describe("scoreStageAge", () => {
  it("returns 100 when days <= benchmark", () => {
    const result = scoreStageAge(5, 10);
    expect(result.score).toBe(100);
  });

  it("returns 100 when days exactly equals benchmark", () => {
    const result = scoreStageAge(10, 10);
    expect(result.score).toBe(100);
  });

  it("returns 0 when days >= 3x benchmark", () => {
    const result = scoreStageAge(30, 10);
    expect(result.score).toBe(0);
  });

  it("returns 50 at 2x benchmark (midpoint)", () => {
    const result = scoreStageAge(20, 10);
    expect(result.score).toBe(50);
  });

  it("linearly interpolates between benchmark and 3x", () => {
    const result = scoreStageAge(15, 10);
    expect(result.score).toBe(75);
  });

  it("handles null benchmark with fallback to 14", () => {
    const result = scoreStageAge(14, null);
    expect(result.score).toBe(100);
  });

  it("handles 0 days in stage", () => {
    const result = scoreStageAge(0, 10);
    expect(result.score).toBe(100);
  });
});

// ─── Activity Recency ─────────────────────────────────────────────

describe("scoreActivityRecency", () => {
  it("returns 100 for activity within 7 days", () => {
    expect(scoreActivityRecency(3).score).toBe(100);
  });

  it("returns 75 for 14 days", () => {
    expect(scoreActivityRecency(14).score).toBe(75);
  });

  it("returns 50 for 21 days", () => {
    expect(scoreActivityRecency(21).score).toBe(50);
  });

  it("returns 25 for 30 days", () => {
    expect(scoreActivityRecency(30).score).toBe(25);
  });

  it("returns 0 for 45+ days", () => {
    expect(scoreActivityRecency(45).score).toBe(0);
    expect(scoreActivityRecency(60).score).toBe(0);
  });

  it("handles null (no activity data) as 30 days", () => {
    expect(scoreActivityRecency(null).score).toBe(25);
  });

  it("returns 100 for 0 days", () => {
    expect(scoreActivityRecency(0).score).toBe(100);
  });
});

// ─── Close Date Stability ─────────────────────────────────────────

describe("scoreCloseDateStability", () => {
  it("returns 100 for 0 pushes", () => {
    expect(scoreCloseDateStability(0).score).toBe(100);
  });

  it("returns 75 for 1 push", () => {
    expect(scoreCloseDateStability(1).score).toBe(75);
  });

  it("returns 50 for 2 pushes", () => {
    expect(scoreCloseDateStability(2).score).toBe(50);
  });

  it("returns 25 for 3 pushes", () => {
    expect(scoreCloseDateStability(3).score).toBe(25);
  });

  it("returns 0 for 4+ pushes", () => {
    expect(scoreCloseDateStability(4).score).toBe(0);
    expect(scoreCloseDateStability(10).score).toBe(0);
  });
});

// ─── Contact Engagement ───────────────────────────────────────────

describe("scoreContactEngagement", () => {
  it("returns 25 for 0 contacts", () => {
    expect(scoreContactEngagement(0).score).toBe(25);
  });

  it("returns 50 for 1 contact", () => {
    expect(scoreContactEngagement(1).score).toBe(50);
  });

  it("returns 75 for 2 contacts", () => {
    expect(scoreContactEngagement(2).score).toBe(75);
  });

  it("returns 100 for 3+ contacts", () => {
    expect(scoreContactEngagement(3).score).toBe(100);
    expect(scoreContactEngagement(10).score).toBe(100);
  });
});

// ─── Stage Momentum ───────────────────────────────────────────────

describe("scoreStageMomentum", () => {
  it("returns 100 for forward movement", () => {
    expect(scoreStageMomentum("forward").score).toBe(100);
  });

  it("returns 50 for static (no movement)", () => {
    expect(scoreStageMomentum("static").score).toBe(50);
  });

  it("returns 0 for backward movement", () => {
    expect(scoreStageMomentum("backward").score).toBe(0);
  });
});

// ─── Composite Score ──────────────────────────────────────────────

describe("compositeScore", () => {
  it("computes weighted sum of all components", () => {
    // All components score 100 → composite should be 100
    const components = [
      scoreStageAge(5, 10),       // 100 * 0.25 = 25
      scoreActivityRecency(3),     // 100 * 0.25 = 25
      scoreCloseDateStability(0),  // 100 * 0.20 = 20
      scoreContactEngagement(5),   // 100 * 0.20 = 20
      scoreStageMomentum("forward"), // 100 * 0.10 = 10
    ];
    expect(compositeScore(components)).toBe(100);
  });

  it("computes correct score for mixed components", () => {
    const components = [
      scoreStageAge(30, 10),       // 0 * 0.25 = 0
      scoreActivityRecency(45),     // 0 * 0.25 = 0
      scoreCloseDateStability(4),  // 0 * 0.20 = 0
      scoreContactEngagement(0),   // 25 * 0.20 = 5
      scoreStageMomentum("backward"), // 0 * 0.10 = 0
    ];
    expect(compositeScore(components)).toBe(5);
  });

  it("clamps to 0-100 range", () => {
    // Already naturally clamped but testing edge
    const components = [
      scoreStageAge(0, 10),        // 100 * 0.25 = 25
      scoreActivityRecency(0),      // 100 * 0.25 = 25
      scoreCloseDateStability(0),   // 100 * 0.20 = 20
      scoreContactEngagement(3),    // 100 * 0.20 = 20
      scoreStageMomentum("forward"), // 100 * 0.10 = 10
    ];
    expect(compositeScore(components)).toBeLessThanOrEqual(100);
    expect(compositeScore(components)).toBeGreaterThanOrEqual(0);
  });
});

// ─── Health Rating ────────────────────────────────────────────────

describe("healthRating", () => {
  it("returns green for score >= 70", () => {
    expect(healthRating(70)).toBe("green");
    expect(healthRating(100)).toBe("green");
  });

  it("returns amber for score 40-69", () => {
    expect(healthRating(40)).toBe("amber");
    expect(healthRating(69)).toBe("amber");
  });

  it("returns red for score < 40", () => {
    expect(healthRating(39)).toBe("red");
    expect(healthRating(0)).toBe("red");
  });
});

// ─── Evidence Strings ─────────────────────────────────────────────

describe("evidence strings", () => {
  it("stage age includes days and benchmark", () => {
    const result = scoreStageAge(23, 12);
    expect(result.evidence).toContain("23d in stage");
    expect(result.evidence).toContain("benchmark: 12d");
  });

  it("activity recency includes days", () => {
    const result = scoreActivityRecency(14);
    expect(result.evidence).toContain("14d ago");
  });

  it("close date stability includes push count", () => {
    const result = scoreCloseDateStability(2);
    expect(result.evidence).toContain("2 times");
  });

  it("contact engagement includes count", () => {
    const result = scoreContactEngagement(3);
    expect(result.evidence).toContain("3 contacts");
  });

  it("momentum includes direction text", () => {
    expect(scoreStageMomentum("forward").evidence).toContain("Advanced");
    expect(scoreStageMomentum("backward").evidence).toContain("backward");
  });
});
