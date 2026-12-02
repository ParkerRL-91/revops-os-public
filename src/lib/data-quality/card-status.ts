export type CheckCardStatus = "check_failed" | "passing" | "failing";

// A check that returned no records and a zero score did not run; one with no failures passed. Only a
// failing check shows its severity, because the severity says how much a failure matters, not that one happened.
export function checkCardStatus(r: { totalRecords: number; score: number; failed: number }): CheckCardStatus {
  if (r.totalRecords === 0 && r.score === 0) return "check_failed";
  return r.failed > 0 ? "failing" : "passing";
}

export const SEVERITY_PRIORITY: Record<string, string> = {
  error: "High priority",
  warning: "Medium priority",
  info: "Low priority",
};
