/**
 * AI Provider Abstraction
 *
 * Provider-agnostic interface for LLM calls. Supports:
 * - Claude (Anthropic API)
 * - OpenAI-compatible (GPT-4o, Ollama, etc.)
 * - Disabled (no-op, graceful fallback)
 *
 * Selected via AI_PROVIDER env var. All AI features gracefully degrade
 * when provider is "disabled" or unconfigured.
 */

import { env } from "@/lib/env";

// ─── Types ──────────────────────────────────────────────────────

export interface AIRequest {
  system?: string;
  prompt: string;
  maxTokens?: number;
  temperature?: number;
}

export interface AIResponse {
  text: string;
  provider: string;
  model: string;
  tokensUsed?: number;
}

export interface AIProvider {
  name: string;
  enabled: boolean;
  analyze(request: AIRequest): Promise<AIResponse>;
}

// ─── Disabled Provider ──────────────────────────────────────────

const disabledProvider: AIProvider = {
  name: "disabled",
  enabled: false,
  async analyze(): Promise<AIResponse> {
    return { text: "", provider: "disabled", model: "none" };
  },
};

// ─── Claude Provider ────────────────────────────────────────────

function createClaudeProvider(): AIProvider {
  const apiKey = env.AI_API_KEY;
  const model = env.AI_MODEL || "claude-sonnet-4-20250514";

  return {
    name: "claude",
    enabled: !!apiKey,
    async analyze(request: AIRequest): Promise<AIResponse> {
      if (!apiKey) return disabledProvider.analyze(request);

      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model,
          max_tokens: request.maxTokens || 1024,
          ...(request.system ? { system: request.system } : {}),
          messages: [{ role: "user", content: request.prompt }],
          temperature: request.temperature ?? 0.3,
        }),
        signal: AbortSignal.timeout(15000),
      });

      if (!res.ok) {
        const err = await res.text().catch(() => "");
        throw new Error(`Claude API error ${res.status}: ${err}`);
      }

      const data = await res.json();
      const text = data.content?.[0]?.text || "";
      return {
        text,
        provider: "claude",
        model,
        tokensUsed: (data.usage?.input_tokens || 0) + (data.usage?.output_tokens || 0),
      };
    },
  };
}

// ─── OpenAI-Compatible Provider ─────────────────────────────────

function createOpenAIProvider(): AIProvider {
  const apiKey = env.AI_API_KEY;
  const model = env.AI_MODEL || "gpt-4o";
  const baseUrl = env.AI_BASE_URL || "https://api.openai.com/v1";

  return {
    name: "openai",
    enabled: !!apiKey,
    async analyze(request: AIRequest): Promise<AIResponse> {
      if (!apiKey) return disabledProvider.analyze(request);

      const messages = [];
      if (request.system) messages.push({ role: "system", content: request.system });
      messages.push({ role: "user", content: request.prompt });

      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages,
          max_tokens: request.maxTokens || 1024,
          temperature: request.temperature ?? 0.3,
        }),
        signal: AbortSignal.timeout(15000),
      });

      if (!res.ok) {
        const err = await res.text().catch(() => "");
        throw new Error(`OpenAI API error ${res.status}: ${err}`);
      }

      const data = await res.json();
      const text = data.choices?.[0]?.message?.content || "";
      return {
        text,
        provider: "openai",
        model,
        tokensUsed: data.usage?.total_tokens,
      };
    },
  };
}

// ─── Provider Factory ───────────────────────────────────────────

let cachedProvider: AIProvider | null = null;

export function getAIProvider(): AIProvider {
  if (cachedProvider) return cachedProvider;

  switch (env.AI_PROVIDER) {
    case "claude":
      cachedProvider = createClaudeProvider();
      break;
    case "openai":
      cachedProvider = createOpenAIProvider();
      break;
    default:
      cachedProvider = disabledProvider;
  }

  return cachedProvider;
}

/**
 * Check if AI features are available.
 */
export function isAIEnabled(): boolean {
  return getAIProvider().enabled;
}

/**
 * Reset provider cache (for testing).
 */
export function resetProviderCache(): void {
  cachedProvider = null;
}
