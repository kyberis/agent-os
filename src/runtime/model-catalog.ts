/**
 * Model catalogue shared by the admin surfaces of every agent: which models
 * may be selected, and what a token costs. Prices are USD per million tokens,
 * list price from the provider (AI Gateway applies no markup).
 *
 * @see https://vercel.com/ai-gateway/models
 */

export type ModelProvider = "OpenAI" | "Anthropic" | "Google";

export interface ModelOption {
  /** Gateway id, always `provider/model`. */
  id: string;
  provider: ModelProvider;
  /** Name without the provider prefix, for compact UI. */
  shortName: string;
  inputUsdPerMillion: number;
  outputUsdPerMillion: number;
}

export const MODEL_CATALOG: readonly ModelOption[] = [
  {
    id: "openai/gpt-4o-mini",
    provider: "OpenAI",
    shortName: "gpt-4o-mini",
    inputUsdPerMillion: 0.15,
    outputUsdPerMillion: 0.6,
  },
  {
    id: "openai/gpt-4.1-mini",
    provider: "OpenAI",
    shortName: "gpt-4.1-mini",
    inputUsdPerMillion: 0.4,
    outputUsdPerMillion: 1.6,
  },
  {
    id: "openai/gpt-4.1",
    provider: "OpenAI",
    shortName: "gpt-4.1",
    inputUsdPerMillion: 2,
    outputUsdPerMillion: 8,
  },
  {
    id: "openai/gpt-4o",
    provider: "OpenAI",
    shortName: "gpt-4o",
    inputUsdPerMillion: 2.5,
    outputUsdPerMillion: 10,
  },
  {
    id: "anthropic/claude-3.5-haiku",
    provider: "Anthropic",
    shortName: "claude-3.5-haiku",
    inputUsdPerMillion: 0.8,
    outputUsdPerMillion: 4,
  },
  {
    id: "anthropic/claude-sonnet-4",
    provider: "Anthropic",
    shortName: "claude-sonnet-4",
    inputUsdPerMillion: 3,
    outputUsdPerMillion: 15,
  },
  {
    id: "google/gemini-2.5-flash",
    provider: "Google",
    shortName: "gemini-2.5-flash",
    inputUsdPerMillion: 0.15,
    outputUsdPerMillion: 0.6,
  },
  {
    id: "google/gemini-2.5-pro",
    provider: "Google",
    shortName: "gemini-2.5-pro",
    inputUsdPerMillion: 1.25,
    outputUsdPerMillion: 10,
  },
] as const;

const BY_ID = new Map(MODEL_CATALOG.map((option) => [option.id, option]));

export function getModelOption(modelId: string): ModelOption | undefined {
  return BY_ID.get(modelId);
}

export function listModelsByProvider(): Record<ModelProvider, string[]> {
  return MODEL_CATALOG.reduce(
    (acc, option) => {
      (acc[option.provider] ??= []).push(option.id);
      return acc;
    },
    {} as Record<ModelProvider, string[]>,
  );
}

/**
 * Cost of a completed turn in USD. Returns `null` for models outside the
 * catalogue so callers can show "unknown" rather than a misleading zero.
 */
export function estimateTurnCostUsd(
  modelId: string,
  usage: { inputTokens?: number; outputTokens?: number },
): number | null {
  const option = BY_ID.get(modelId);
  if (!option) return null;
  const input = ((usage.inputTokens ?? 0) / 1_000_000) * option.inputUsdPerMillion;
  const output = ((usage.outputTokens ?? 0) / 1_000_000) * option.outputUsdPerMillion;
  return input + output;
}
