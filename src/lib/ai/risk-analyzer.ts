/**
 * LLM-Enhanced Risk Analyzer
 *
 * Takes rule-based risk scores and deal context, prompts the LLM for a
 * natural language summary and suggested actions. Graceful fallback when
 * no LLM is configured.
 */

import { getAIProvider, isAIEnabled, type AIResponse } from "./provider";
import type { RiskScore, DealData } from "./risk-scorer";

// ─── Types ──────────────────────────────────────────────────────

export interface AIRiskAnalysis {
  summary: string;
  actions: string[];
  aiGenerated: boolean;
}

// ─── Analyzer ───────────────────────────────────────────────────

/**
 * Generate AI-enhanced risk analysis for a deal.
 * Returns rule-based summary if no LLM configured.
 */
export async function analyzeRisk(
  deal: DealData,
  riskScore: RiskScore
): Promise<AIRiskAnalysis> {
  // Rule-based fallback
  if (!isAIEnabled()) {
    return buildRuleBasedAnalysis(riskScore);
  }

  try {
    const provider = getAIProvider();
    const prompt = buildRiskPrompt(deal, riskScore);
    const response = await provider.analyze({
      system: "You are a RevOps AI assistant. Analyze deal risk and suggest actions. Be concise and specific. Respond in JSON format: { \"summary\": \"...\", \"actions\": [\"...\", \"...\"] }",
      prompt,
      maxTokens: 512,
      temperature: 0.3,
    });

    return parseAIResponse(response);
  } catch {
    // LLM call failed — fall back to rule-based
    return buildRuleBasedAnalysis(riskScore);
  }
}

/**
 * Generate AI summary for top pipeline risks (batch).
 */
export async function analyzePipelineRisks(
  topRisks: Array<{ deal: DealData; score: RiskScore }>
): Promise<{ summary: string; aiGenerated: boolean }> {
  if (!isAIEnabled() || topRisks.length === 0) {
    const count = topRisks.length;
    const highCount = topRisks.filter((r) => r.score.level === "high").length;
    return {
      summary: count > 0
        ? `${count} at-risk deals identified: ${highCount} high risk. Top concern: ${topRisks[0]?.score.topRisk || "none"}.`
        : "No significant deal risks detected.",
      aiGenerated: false,
    };
  }

  try {
    const provider = getAIProvider();
    const dealSummaries = topRisks.slice(0, 5).map((r) =>
      `- ${r.deal.dealName} (${r.score.level} risk, score ${r.score.score}): ${r.score.topRisk}`
    ).join("\n");

    const response = await provider.analyze({
      system: "You are a RevOps AI assistant. Summarize pipeline risk in 2-3 sentences. Be specific about deal names and actions needed.",
      prompt: `Top pipeline risks:\n${dealSummaries}\n\nProvide a brief pipeline risk summary.`,
      maxTokens: 256,
      temperature: 0.3,
    });

    return { summary: response.text.trim(), aiGenerated: true };
  } catch {
    return {
      summary: `${topRisks.length} at-risk deals identified. Top concern: ${topRisks[0]?.score.topRisk || "none"}.`,
      aiGenerated: false,
    };
  }
}

// ─── Helpers ────────────────────────────────────────────────────

function buildRiskPrompt(deal: DealData, riskScore: RiskScore): string {
  const factors = riskScore.factors
    .filter((f) => f.score > 20)
    .map((f) => `- ${f.factor}: ${f.description} (risk contribution: ${f.score}%)`)
    .join("\n");

  return `Analyze this deal's risk:

Deal: ${deal.dealName}
Amount: ${deal.amount ? `$${deal.amount.toLocaleString()}` : "Not set"}
Stage: ${deal.stage || "Unknown"}
Close Date: ${deal.closeDate || "Not set"}
Risk Score: ${riskScore.score}/100 (${riskScore.level})

Risk Factors:
${factors || "No significant risk factors"}

Stage History: ${deal.stageHistory.length} changes
${deal.stageHistory.slice(0, 3).map((s) => `  ${s.fromStageLabel || "New"} → ${s.toStageLabel} (${new Date(s.changedAt).toLocaleDateString()})`).join("\n")}

Provide a 2-sentence summary and 1-2 specific actions. Respond in JSON: { "summary": "...", "actions": ["...", "..."] }`;
}

function parseAIResponse(response: AIResponse): AIRiskAnalysis {
  try {
    // Try to parse JSON from the response
    const jsonMatch = response.text.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]);
      return {
        summary: parsed.summary || response.text,
        actions: Array.isArray(parsed.actions) ? parsed.actions : [],
        aiGenerated: true,
      };
    }
  } catch {
    // JSON parsing failed
  }

  // Fallback: use raw text
  return {
    summary: response.text.slice(0, 500),
    actions: [],
    aiGenerated: true,
  };
}

function buildRuleBasedAnalysis(riskScore: RiskScore): AIRiskAnalysis {
  const highFactors = riskScore.factors
    .filter((f) => f.score > 40)
    .sort((a, b) => b.score * b.weight - a.score * a.weight);

  const summary = highFactors.length > 0
    ? `${riskScore.dealName} is ${riskScore.level} risk (${riskScore.score}/100). Key concerns: ${highFactors.map((f) => f.description).join("; ")}.`
    : `${riskScore.dealName} is ${riskScore.level} risk (${riskScore.score}/100). No major concerns identified.`;

  const actions: string[] = [];
  for (const f of highFactors) {
    switch (f.factor) {
      case "staleness":
        actions.push(`Follow up on ${riskScore.dealName} — ${f.description}`);
        break;
      case "close_date":
        actions.push(`Review close date for ${riskScore.dealName} — ${f.description}`);
        break;
      case "completeness":
        actions.push(`Update missing fields: ${f.description}`);
        break;
      case "stage_direction":
        actions.push(`Investigate stage regression on ${riskScore.dealName}`);
        break;
      case "velocity":
        actions.push(`Check progress on ${riskScore.dealName} — ${f.description}`);
        break;
    }
  }

  return { summary, actions: actions.slice(0, 3), aiGenerated: false };
}
