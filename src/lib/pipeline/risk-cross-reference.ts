/**
 * Cross-reference for the Pipeline page's four "at risk" surfaces (Risks tab,
 * Deal Health tab, Slipping tab, AI Insights panel).
 *
 * P2.1 gave Risks and Deal Health a shared headline verdict
 * (computeRiskVerdict in risk-verdict.ts) built from their existing signals
 * (stale-vs-benchmark, close date passed/missing/pushed, health score band).
 * Slipping and AI Insights keep their own detail lenses (push-history detail
 * and the AI risk-scorer's model-driven score respectively) — this module
 * still answers "which other panels also flagged this deal?" so the UI can
 * show a lightweight "also flagged by X" note, but with the canonical
 * verdict behind two of the four lenses, cross-flags now mostly indicate
 * lens agreement rather than surfacing genuine disagreement.
 */

export type RiskPanelId = "risks" | "dealHealth" | "slipping" | "aiInsights";

export const RISK_PANEL_LABELS: Record<RiskPanelId, string> = {
  risks: "Risks",
  dealHealth: "Deal Health",
  slipping: "Slipping",
  aiInsights: "AI Insights",
};

/** Deal IDs currently flagged as "at risk" by each panel. */
export type RiskPanelFlaggedIds = Partial<Record<RiskPanelId, Set<string>>>;

/**
 * For a given panel, returns the list of OTHER panels that also flag this deal,
 * in a stable display order. Empty array when no other panel flags it.
 */
export function otherPanelsFlagging(
  dealId: string,
  currentPanel: RiskPanelId,
  flaggedByPanel: RiskPanelFlaggedIds
): RiskPanelId[] {
  const order: RiskPanelId[] = ["risks", "dealHealth", "slipping", "aiInsights"];
  return order.filter(
    (panel) => panel !== currentPanel && flaggedByPanel[panel]?.has(dealId)
  );
}

/** Human-readable "also flagged by X, Y" string, or null if no cross-flags. */
export function crossFlagLabel(
  dealId: string,
  currentPanel: RiskPanelId,
  flaggedByPanel: RiskPanelFlaggedIds
): string | null {
  const others = otherPanelsFlagging(dealId, currentPanel, flaggedByPanel);
  if (others.length === 0) return null;
  return `Also flagged by ${others.map((p) => RISK_PANEL_LABELS[p]).join(", ")}`;
}
