import { describe, expect, it } from "vitest";

import {
  MODEL_CATALOG,
  estimateTurnCostUsd,
  getModelOption,
  listModelsByProvider,
} from "./model-catalog.js";

describe("model catalogue", () => {
  it("uses fully-qualified gateway ids everywhere", () => {
    for (const option of MODEL_CATALOG) {
      expect(option.id).toContain("/");
      expect(option.id.endsWith(option.shortName)).toBe(true);
    }
  });

  it("has no duplicate ids", () => {
    const ids = MODEL_CATALOG.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("prices output at or above input for every model", () => {
    for (const option of MODEL_CATALOG) {
      expect(option.outputUsdPerMillion).toBeGreaterThanOrEqual(option.inputUsdPerMillion);
    }
  });

  it("groups by provider", () => {
    const byProvider = listModelsByProvider();
    expect(byProvider.OpenAI).toContain("openai/gpt-4o-mini");
    expect(byProvider.Anthropic).toContain("anthropic/claude-sonnet-4");
    expect(byProvider.Google).toContain("google/gemini-2.5-flash");
  });

  it("looks a model up by id", () => {
    expect(getModelOption("openai/gpt-4o")?.shortName).toBe("gpt-4o");
    expect(getModelOption("openai/nope")).toBeUndefined();
  });
});

describe("estimateTurnCostUsd", () => {
  it("prices a turn from the catalogue rates", () => {
    // gpt-4o-mini: 0.15 in / 0.60 out per 1M.
    const cost = estimateTurnCostUsd("openai/gpt-4o-mini", {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
    });
    expect(cost).toBeCloseTo(0.75, 10);
  });

  it("treats missing usage as zero", () => {
    expect(estimateTurnCostUsd("openai/gpt-4o-mini", {})).toBe(0);
  });

  it("returns null for a model outside the catalogue", () => {
    expect(estimateTurnCostUsd("openai/unknown", { inputTokens: 10 })).toBeNull();
  });
});
