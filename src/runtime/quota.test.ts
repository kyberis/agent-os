import { describe, expect, it } from "vitest";

import {
  consumeQuota,
  getQuotaResetAtUtc,
  getUtcDay,
  peekQuota,
  type QuotaPort,
} from "./quota.js";

function memoryPort(limit: number, seed: Record<string, number> = {}): QuotaPort & {
  counts: Record<string, number>;
} {
  const counts: Record<string, number> = { ...seed };
  return {
    counts,
    async getLimit() {
      return limit;
    },
    async getCount(userId, day) {
      return counts[`${userId}:${day.toISOString()}`] ?? 0;
    },
    async increment(userId, day) {
      const key = `${userId}:${day.toISOString()}`;
      counts[key] = (counts[key] ?? 0) + 1;
      return counts[key];
    },
  };
}

describe("day boundaries", () => {
  it("buckets by UTC midnight regardless of local time", () => {
    const day = getUtcDay(new Date("2026-07-27T23:59:59.999Z"));
    expect(day.toISOString()).toBe("2026-07-27T00:00:00.000Z");
  });

  it("resets at the next UTC midnight", () => {
    expect(getQuotaResetAtUtc(new Date("2026-07-27T10:00:00Z"))).toBe(
      "2026-07-28T00:00:00.000Z",
    );
  });
});

describe("consumeQuota", () => {
  it("allows the message that lands exactly on the limit", async () => {
    const port = memoryPort(3);
    const now = new Date("2026-07-27T10:00:00Z");
    await consumeQuota(port, "u1", now);
    await consumeQuota(port, "u1", now);
    const third = await consumeQuota(port, "u1", now);
    expect(third).toMatchObject({ ok: true, count: 3, limit: 3, remaining: 0 });
  });

  it("refuses the message after the limit", async () => {
    const port = memoryPort(1);
    const now = new Date("2026-07-27T10:00:00Z");
    await consumeQuota(port, "u1", now);
    const over = await consumeQuota(port, "u1", now);
    expect(over.ok).toBe(false);
    expect(over.count).toBe(2);
    expect(over.remaining).toBe(0);
  });

  it("keeps counting past the limit so retries stay refused", async () => {
    const port = memoryPort(1);
    const now = new Date("2026-07-27T10:00:00Z");
    await consumeQuota(port, "u1", now);
    await consumeQuota(port, "u1", now);
    const third = await consumeQuota(port, "u1", now);
    expect(third.ok).toBe(false);
    expect(third.count).toBe(3);
  });

  it("starts a fresh bucket the next UTC day", async () => {
    const port = memoryPort(1);
    await consumeQuota(port, "u1", new Date("2026-07-27T23:00:00Z"));
    const nextDay = await consumeQuota(port, "u1", new Date("2026-07-28T00:30:00Z"));
    expect(nextDay).toMatchObject({ ok: true, count: 1 });
  });

  it("keeps users independent", async () => {
    const port = memoryPort(1);
    const now = new Date("2026-07-27T10:00:00Z");
    await consumeQuota(port, "u1", now);
    const other = await consumeQuota(port, "u2", now);
    expect(other.ok).toBe(true);
  });
});

describe("peekQuota", () => {
  it("does not increment", async () => {
    const port = memoryPort(5);
    const now = new Date("2026-07-27T10:00:00Z");
    await consumeQuota(port, "u1", now);
    const first = await peekQuota(port, "u1", now);
    const second = await peekQuota(port, "u1", now);
    expect(first.count).toBe(1);
    expect(second.count).toBe(1);
    expect(second.remaining).toBe(4);
  });
});
