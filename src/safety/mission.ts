/**
 * Multi-agent mission state machine.
 *
 * Lifted from trefolio's Office, where Warren, Clara and Will cooperate on a
 * plan such as "free up savings, then buy the ETF, then note why". The rule
 * that matters is the dependency edge: a step is only offered to the user once
 * the step it depends on is done, so a partially-approved plan can never apply
 * out of order.
 */

export type MissionStepStatus =
  | "pending"
  | "ready"
  | "done"
  | "skipped"
  | "blocked"
  | "cancelled";

export type MissionStatus = "active" | "completed" | "cancelled";

export interface MissionStep<AgentId extends string = string, Kind extends string = string> {
  step: number;
  agent: AgentId;
  agentLabel: string;
  action: string;
  kind: Kind;
  status: MissionStepStatus;
  /** Step number that must be `done` before this one can become `ready`. */
  requiresStep?: number;
  payload?: Record<string, unknown>;
}

export interface Mission<AgentId extends string = string, Kind extends string = string> {
  id: string;
  userId: string;
  title: string;
  description: string;
  status: MissionStatus;
  steps: MissionStep<AgentId, Kind>[];
  createdAt: string;
  updatedAt: string;
}

const TERMINAL: ReadonlySet<MissionStepStatus> = new Set([
  "done",
  "skipped",
  "cancelled",
]);

function dependencyMet<A extends string, K extends string>(
  step: MissionStep<A, K>,
  byNumber: Map<number, MissionStep<A, K>>,
): boolean {
  if (step.requiresStep === undefined) return true;
  const required = byNumber.get(step.requiresStep);
  // A dangling dependency blocks rather than unblocks: a plan referring to a
  // step that does not exist is a bug, and the safe reading is "not ready".
  if (!required) return false;
  return required.status === "done" || required.status === "skipped";
}

/**
 * Recompute every step's readiness. Terminal steps keep their status; the rest
 * become `ready` when their dependency is satisfied and `blocked` when not.
 */
export function recomputeMissionSteps<A extends string, K extends string>(
  steps: MissionStep<A, K>[],
): MissionStep<A, K>[] {
  const byNumber = new Map(steps.map((s) => [s.step, s]));
  return steps.map((step) => {
    if (TERMINAL.has(step.status)) return step;
    const ready = dependencyMet(step, byNumber);
    return { ...step, status: ready ? "ready" : "blocked" };
  });
}

/** The next step the user should be asked about, or `null` when none is actionable. */
export function nextActionableStep<A extends string, K extends string>(
  mission: Mission<A, K>,
): MissionStep<A, K> | null {
  if (mission.status !== "active") return null;
  const recomputed = recomputeMissionSteps(mission.steps);
  return recomputed.find((step) => step.status === "ready") ?? null;
}

/** A mission is complete once no step can still move. */
export function isMissionComplete<A extends string, K extends string>(
  mission: Mission<A, K>,
): boolean {
  return recomputeMissionSteps(mission.steps).every((step) => TERMINAL.has(step.status));
}

/**
 * Apply an outcome to one step and return the updated mission. Readiness is
 * recomputed and the mission is closed when nothing is left, so callers never
 * have to reason about the cascade themselves.
 */
export function advanceMission<A extends string, K extends string>(
  mission: Mission<A, K>,
  stepNumber: number,
  outcome: "done" | "skipped" | "cancelled",
  now: Date = new Date(),
): Mission<A, K> {
  const touched = mission.steps.map((step) =>
    step.step === stepNumber ? { ...step, status: outcome } : step,
  );
  const steps = recomputeMissionSteps(touched);
  const complete = steps.every((step) => TERMINAL.has(step.status));
  return {
    ...mission,
    steps,
    status: complete ? "completed" : mission.status,
    updatedAt: now.toISOString(),
  };
}

/** Cancel the mission and every step that has not already settled. */
export function cancelMission<A extends string, K extends string>(
  mission: Mission<A, K>,
  now: Date = new Date(),
): Mission<A, K> {
  return {
    ...mission,
    status: "cancelled",
    steps: mission.steps.map((step) =>
      TERMINAL.has(step.status) ? step : { ...step, status: "cancelled" as const },
    ),
    updatedAt: now.toISOString(),
  };
}
