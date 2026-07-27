/**
 * Daily per-user message quota, shared across every channel an agent exposes.
 *
 * Storage stays in the app (Turso for Warren, Prisma for Clara and Will), so
 * this is a port plus the day-boundary and verdict arithmetic that all three
 * had reimplemented — including the off-by-one that decides whether the
 * message that hits the limit is served or refused.
 */

export interface QuotaUsage {
  /** Messages already counted for the current UTC day, after the increment. */
  count: number;
  limit: number;
}

export interface QuotaVerdict extends QuotaUsage {
  /** False once the user has spent their allowance for the day. */
  ok: boolean;
  remaining: number;
  /** ISO-8601 instant when the counter resets (next UTC midnight). */
  resetAtUtc: string;
}

/**
 * The store an app plugs in. `increment` must be atomic and return the count
 * *after* the write, otherwise two concurrent Telegram updates can both slip
 * past the limit.
 */
export interface QuotaPort {
  /** Per-user daily allowance. */
  getLimit(userId: string): Promise<number>;
  /** Current count for `day` without mutating it. */
  getCount(userId: string, day: Date): Promise<number>;
  /** Atomically add one to `day` and return the new count. */
  increment(userId: string, day: Date): Promise<number>;
}

/** Midnight UTC for the day containing `now` — the bucket key for all counters. */
export function getUtcDay(now: Date = new Date()): Date {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
}

/** Next UTC midnight, i.e. when the current bucket resets. */
export function getQuotaResetAtUtc(now: Date = new Date()): string {
  return new Date(getUtcDay(now).getTime() + 24 * 60 * 60 * 1000).toISOString();
}

function verdict(count: number, limit: number, now: Date): QuotaVerdict {
  return {
    ok: count <= limit,
    count,
    limit,
    remaining: Math.max(0, limit - count),
    resetAtUtc: getQuotaResetAtUtc(now),
  };
}

/** Read-only snapshot for usage badges and `/usage` endpoints. */
export async function peekQuota(
  port: QuotaPort,
  userId: string,
  now: Date = new Date(),
): Promise<QuotaVerdict> {
  const day = getUtcDay(now);
  const [limit, count] = await Promise.all([
    port.getLimit(userId),
    port.getCount(userId, day),
  ]);
  return verdict(count, limit, now);
}

/**
 * Spend one message. `ok: false` means this call went over the line and the
 * caller must refuse the turn — the counter is still incremented so repeated
 * attempts do not reset the verdict.
 */
export async function consumeQuota(
  port: QuotaPort,
  userId: string,
  now: Date = new Date(),
): Promise<QuotaVerdict> {
  const day = getUtcDay(now);
  const limit = await port.getLimit(userId);
  const count = await port.increment(userId, day);
  return verdict(count, limit, now);
}
