import type { MultiMethodWindow } from "./types";

export interface ResolvedWindow {
  start: Date;
  end: Date;
  /** "YYYY-MM" months fully contained in [start, end], inclusive. */
  months: string[];
}

/**
 * Resolve a named window to a concrete date range + month list, anchored at
 * `now`. "current_quarter" reproduces the pre-registry route's exact
 * hardcoded computation (`Math.floor(month / 3) * 3` quarter boundaries)
 * the registry's default window — so an org with no configured window
 * computes an identical range to before this module existed.
 */
export function resolveWindow(window: MultiMethodWindow, now: Date = new Date()): ResolvedWindow {
  let start: Date;
  let end: Date;

  if (window === "current_month") {
    start = new Date(now.getFullYear(), now.getMonth(), 1);
    end = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  } else if (window === "current_year") {
    start = new Date(now.getFullYear(), 0, 1);
    end = new Date(now.getFullYear(), 12, 0);
  } else {
    start = new Date(now.getFullYear(), Math.floor(now.getMonth() / 3) * 3, 1);
    end = new Date(start.getFullYear(), start.getMonth() + 3, 0);
  }

  const months: string[] = [];
  const cursor = new Date(start.getFullYear(), start.getMonth(), 1);
  while (cursor <= end) {
    months.push(`${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, "0")}`);
    cursor.setMonth(cursor.getMonth() + 1);
  }

  return { start, end, months };
}
