import { describe, expect, it } from "vitest";

import { hashToBucket, pickRolloutArm } from "./rollout.js";

describe("hashToBucket", () => {
  it("is deterministic", () => {
    expect(hashToBucket("conversation-1")).toBe(hashToBucket("conversation-1"));
  });

  it("stays inside the bucket range", () => {
    for (let i = 0; i < 500; i++) {
      const bucket = hashToBucket(`subject-${i}`);
      expect(bucket).toBeGreaterThanOrEqual(0);
      expect(bucket).toBeLessThan(100);
    }
  });

  it("spreads a population roughly evenly", () => {
    const half = Array.from({ length: 2000 }, (_, i) => hashToBucket(`user-${i}`)).filter(
      (b) => b < 50,
    ).length;
    expect(half).toBeGreaterThan(800);
    expect(half).toBeLessThan(1200);
  });
});

describe("pickRolloutArm", () => {
  it("returns stable when there is no candidate", () => {
    expect(pickRolloutArm("x", { stable: "openai/gpt-4o-mini" })).toBe("openai/gpt-4o-mini");
  });

  it("returns stable at 0 percent", () => {
    expect(
      pickRolloutArm("x", { stable: "a", candidate: "b", candidatePercent: 0 }),
    ).toBe("a");
  });

  it("returns the candidate for everyone at 100 percent", () => {
    for (let i = 0; i < 50; i++) {
      expect(
        pickRolloutArm(`subject-${i}`, { stable: "a", candidate: "b", candidatePercent: 100 }),
      ).toBe("b");
    }
  });

  it("is sticky per subject", () => {
    const config = { stable: "a", candidate: "b", candidatePercent: 50 } as const;
    const first = pickRolloutArm("subject-42", config);
    for (let i = 0; i < 10; i++) {
      expect(pickRolloutArm("subject-42", config)).toBe(first);
    }
  });

  it("clamps out-of-range percentages", () => {
    expect(
      pickRolloutArm("x", { stable: "a", candidate: "b", candidatePercent: -10 }),
    ).toBe("a");
    expect(
      pickRolloutArm("x", { stable: "a", candidate: "b", candidatePercent: 999 }),
    ).toBe("b");
  });

  it("splits the population near the configured share", () => {
    const onCandidate = Array.from({ length: 2000 }, (_, i) =>
      pickRolloutArm(`user-${i}`, { stable: "a", candidate: "b", candidatePercent: 25 }),
    ).filter((arm) => arm === "b").length;
    expect(onCandidate).toBeGreaterThan(350);
    expect(onCandidate).toBeLessThan(650);
  });
});
