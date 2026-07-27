import { describe, expect, it } from "vitest";

import {
  advanceMission,
  cancelMission,
  isMissionComplete,
  nextActionableStep,
  recomputeMissionSteps,
  type Mission,
  type MissionStep,
} from "./mission.js";

function step(overrides: Partial<MissionStep> & { step: number }): MissionStep {
  return {
    agent: "warren",
    agentLabel: "Warren",
    action: "do the thing",
    kind: "generic",
    status: "pending",
    ...overrides,
  };
}

function mission(steps: MissionStep[]): Mission {
  return {
    id: "m1",
    userId: "u1",
    title: "Free savings then buy",
    description: "",
    status: "active",
    steps,
    createdAt: "2026-07-27T10:00:00.000Z",
    updatedAt: "2026-07-27T10:00:00.000Z",
  };
}

describe("recomputeMissionSteps", () => {
  it("marks an independent step ready", () => {
    const [first] = recomputeMissionSteps([step({ step: 1 })]);
    expect(first?.status).toBe("ready");
  });

  it("blocks a step whose dependency has not completed", () => {
    const steps = recomputeMissionSteps([step({ step: 1 }), step({ step: 2, requiresStep: 1 })]);
    expect(steps[0]?.status).toBe("ready");
    expect(steps[1]?.status).toBe("blocked");
  });

  it("unblocks once the dependency is done", () => {
    const steps = recomputeMissionSteps([
      step({ step: 1, status: "done" }),
      step({ step: 2, requiresStep: 1 }),
    ]);
    expect(steps[1]?.status).toBe("ready");
  });

  it("treats a skipped dependency as satisfied", () => {
    const steps = recomputeMissionSteps([
      step({ step: 1, status: "skipped" }),
      step({ step: 2, requiresStep: 1 }),
    ]);
    expect(steps[1]?.status).toBe("ready");
  });

  it("keeps a cancelled dependency blocking", () => {
    const steps = recomputeMissionSteps([
      step({ step: 1, status: "cancelled" }),
      step({ step: 2, requiresStep: 1 }),
    ]);
    expect(steps[1]?.status).toBe("blocked");
  });

  it("blocks on a dependency that does not exist", () => {
    const steps = recomputeMissionSteps([step({ step: 1, requiresStep: 99 })]);
    expect(steps[0]?.status).toBe("blocked");
  });

  it("leaves settled steps untouched", () => {
    const steps = recomputeMissionSteps([step({ step: 1, status: "done" })]);
    expect(steps[0]?.status).toBe("done");
  });
});

describe("nextActionableStep", () => {
  it("returns the first ready step in order", () => {
    const next = nextActionableStep(
      mission([
        step({ step: 1, status: "done" }),
        step({ step: 2, requiresStep: 1 }),
        step({ step: 3, requiresStep: 2 }),
      ]),
    );
    expect(next?.step).toBe(2);
  });

  it("returns nothing when every step is blocked behind a cancellation", () => {
    const next = nextActionableStep(
      mission([step({ step: 1, status: "cancelled" }), step({ step: 2, requiresStep: 1 })]),
    );
    expect(next).toBeNull();
  });

  it("returns nothing for a mission that is not active", () => {
    const m = { ...mission([step({ step: 1 })]), status: "completed" as const };
    expect(nextActionableStep(m)).toBeNull();
  });
});

describe("advanceMission", () => {
  it("unblocks the dependent step when the first completes", () => {
    const before = mission([step({ step: 1 }), step({ step: 2, requiresStep: 1 })]);
    const after = advanceMission(before, 1, "done");
    expect(after.steps[0]?.status).toBe("done");
    expect(after.steps[1]?.status).toBe("ready");
    expect(after.status).toBe("active");
  });

  it("completes the mission when the last step settles", () => {
    const before = mission([step({ step: 1, status: "done" }), step({ step: 2, requiresStep: 1 })]);
    const after = advanceMission(before, 2, "done");
    expect(after.status).toBe("completed");
    expect(isMissionComplete(after)).toBe(true);
  });

  it("does not mutate the input", () => {
    const before = mission([step({ step: 1 })]);
    advanceMission(before, 1, "done");
    expect(before.steps[0]?.status).toBe("pending");
  });

  it("stamps the update time", () => {
    const after = advanceMission(mission([step({ step: 1 })]), 1, "done", new Date("2026-07-27T12:00:00Z"));
    expect(after.updatedAt).toBe("2026-07-27T12:00:00.000Z");
  });
});

describe("cancelMission", () => {
  it("cancels the mission and every unsettled step but preserves finished work", () => {
    const after = cancelMission(
      mission([step({ step: 1, status: "done" }), step({ step: 2, requiresStep: 1 })]),
    );
    expect(after.status).toBe("cancelled");
    expect(after.steps[0]?.status).toBe("done");
    expect(after.steps[1]?.status).toBe("cancelled");
  });
});
