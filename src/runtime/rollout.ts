/**
 * Deterministic stable/candidate splitting for models and prompts.
 *
 * Lifted from Roxana, which is the only agent that ever shipped an A/B rollout.
 * The persistence half stayed behind (it is Drizzle-specific); what is shared
 * is the bucketing rule, so that a conversation lands in the same arm in every
 * agent and stays there across restarts without needing a stored assignment.
 */

/**
 * Stable, order-independent string hash (FNV-1a, 32-bit). The same input always
 * lands in the same bucket, which is what makes the split sticky before any pin
 * is persisted.
 */
export function hashToBucket(value: string, buckets = 100): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % buckets;
}

export interface RolloutConfig<T extends string = string> {
  stable: T;
  candidate?: T | null;
  /** 0-100. Values outside the range are clamped. */
  candidatePercent?: number;
}

/**
 * Pick the arm for a subject (conversation id, user id, chat id). Falls back to
 * `stable` whenever there is no candidate or the candidate share is zero.
 */
export function pickRolloutArm<T extends string>(
  subjectId: string,
  config: RolloutConfig<T>,
): T {
  const percent = Math.max(0, Math.min(100, config.candidatePercent ?? 0));
  if (config.candidate && percent > 0 && hashToBucket(subjectId) < percent) {
    return config.candidate;
  }
  return config.stable;
}
