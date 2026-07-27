import { beforeEach, describe, expect, it, vi } from "vitest";

import { ProposalRegistry, generateProposalId, type DispatchResult } from "./registry.js";
import { MemoryProposalStore } from "./store.js";

type DeleteNote = { noteId: string };

function buildRegistry(execute: (userId: string, data: DeleteNote) => Promise<DispatchResult>) {
  return new ProposalRegistry<"deleteNote">().register<DeleteNote>("deleteNote", {
    destructive: true,
    parse: (raw) => {
      const value = raw as Partial<DeleteNote> | null;
      if (!value || typeof value.noteId !== "string" || value.noteId.length === 0) return null;
      return { noteId: value.noteId };
    },
    describe: (data) => ({
      title: "Delete note",
      summary: "This cannot be undone.",
      rows: [{ label: "Note", value: data.noteId }],
    }),
    execute,
  });
}

describe("generateProposalId", () => {
  it("is short enough for a callback payload and unique in practice", () => {
    const ids = new Set(Array.from({ length: 500 }, generateProposalId));
    expect(ids.size).toBe(500);
    for (const id of ids) expect(id.length).toBeLessThanOrEqual(16);
  });
});

describe("propose", () => {
  let store: MemoryProposalStore;

  beforeEach(() => {
    store = new MemoryProposalStore();
  });

  it("stores a pending proposal and returns the card contents", async () => {
    const registry = buildRegistry(async () => ({ ok: true, message: "gone" }));
    const proposal = await registry.propose({
      store,
      userId: "u1",
      conversationExternalId: "42",
      kind: "deleteNote",
      raw: { noteId: "n1" },
    });

    expect(proposal).toMatchObject({ kind: "deleteNote", destructive: true });
    const stored = await store.get(proposal!.id);
    expect(stored).toMatchObject({ status: "pending", userId: "u1", kind: "deleteNote" });
  });

  it("rejects a payload the handler cannot validate", async () => {
    const registry = buildRegistry(async () => ({ ok: true, message: "gone" }));
    const proposal = await registry.propose({
      store,
      userId: "u1",
      conversationExternalId: "42",
      kind: "deleteNote",
      raw: { noteId: 7 },
    });
    expect(proposal).toBeNull();
  });

  it("returns null for an unregistered kind", async () => {
    const registry = new ProposalRegistry<"deleteNote">();
    const proposal = await registry.propose({
      store,
      userId: "u1",
      conversationExternalId: "42",
      kind: "deleteNote",
      raw: {},
    });
    expect(proposal).toBeNull();
  });
});

describe("confirm", () => {
  let store: MemoryProposalStore;

  beforeEach(() => {
    store = new MemoryProposalStore();
  });

  async function seed(registry: ProposalRegistry<"deleteNote">, ttlMs?: number) {
    const proposal = await registry.propose({
      store,
      userId: "u1",
      conversationExternalId: "42",
      kind: "deleteNote",
      raw: { noteId: "n1" },
      ttlMs,
    });
    return proposal!;
  }

  it("runs the write exactly once and marks the proposal confirmed", async () => {
    const execute = vi.fn(async () => ({ ok: true as const, message: "Note deleted.", entityId: "n1" }));
    const registry = buildRegistry(execute);
    const proposal = await seed(registry);

    const first = await registry.confirm({
      store,
      proposalId: proposal.id,
      userId: "u1",
      conversationExternalId: "42",
    });
    expect(first).toMatchObject({ status: "applied", message: "Note deleted.", entityId: "n1" });

    const second = await registry.confirm({ store, proposalId: proposal.id, userId: "u1" });
    expect(second.status).toBe("applied");
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("never writes without a confirmation", async () => {
    const execute = vi.fn(async () => ({ ok: true as const, message: "gone" }));
    const registry = buildRegistry(execute);
    await seed(registry);
    expect(execute).not.toHaveBeenCalled();
  });

  it("refuses a confirmation from a different user", async () => {
    const execute = vi.fn(async () => ({ ok: true as const, message: "gone" }));
    const registry = buildRegistry(execute);
    const proposal = await seed(registry);

    const outcome = await registry.confirm({ store, proposalId: proposal.id, userId: "intruder" });
    expect(outcome).toMatchObject({ status: "forbidden", httpStatus: 403 });
    expect(execute).not.toHaveBeenCalled();
  });

  it("refuses a confirmation from a different conversation", async () => {
    const execute = vi.fn(async () => ({ ok: true as const, message: "gone" }));
    const registry = buildRegistry(execute);
    const proposal = await seed(registry);

    const outcome = await registry.confirm({
      store,
      proposalId: proposal.id,
      userId: "u1",
      conversationExternalId: "99",
    });
    expect(outcome).toMatchObject({ status: "forbidden" });
    expect(execute).not.toHaveBeenCalled();
  });

  it("expires instead of applying a stale proposal", async () => {
    const execute = vi.fn(async () => ({ ok: true as const, message: "gone" }));
    const registry = buildRegistry(execute);
    const proposal = await seed(registry, 1);

    const outcome = await registry.confirm({
      store,
      proposalId: proposal.id,
      userId: "u1",
      now: new Date(Date.now() + 60_000),
    });
    expect(outcome).toMatchObject({ status: "expired", httpStatus: 410 });
    expect(execute).not.toHaveBeenCalled();
    expect((await store.get(proposal.id))?.status).toBe("expired");
  });

  it("reports a missing proposal", async () => {
    const registry = buildRegistry(async () => ({ ok: true, message: "gone" }));
    const outcome = await registry.confirm({ store, proposalId: "nope", userId: "u1" });
    expect(outcome).toMatchObject({ status: "not_found", httpStatus: 404 });
  });

  it("surfaces a failing write and leaves the proposal pending", async () => {
    const registry = buildRegistry(async () => ({
      ok: false as const,
      status: 404,
      error: "Note not found.",
    }));
    const proposal = await seed(registry);

    const outcome = await registry.confirm({ store, proposalId: proposal.id, userId: "u1" });
    expect(outcome).toMatchObject({ status: "failed", error: "Note not found.", httpStatus: 404 });
    expect((await store.get(proposal.id))?.status).toBe("pending");
  });

  it("rejects a stored payload that no longer validates", async () => {
    const execute = vi.fn(async () => ({ ok: true as const, message: "gone" }));
    const registry = buildRegistry(execute);
    const proposal = await seed(registry);
    await store.save({
      id: proposal.id,
      userId: "u1",
      conversationExternalId: "42",
      kind: "deleteNote",
      dataJson: JSON.stringify({ noteId: 7 }),
      summary: "",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });

    const outcome = await registry.confirm({ store, proposalId: proposal.id, userId: "u1" });
    expect(outcome).toMatchObject({ status: "failed", error: "Invalid proposal payload" });
    expect(execute).not.toHaveBeenCalled();
  });
});

describe("cancel", () => {
  it("marks the proposal cancelled and blocks a later confirm", async () => {
    const store = new MemoryProposalStore();
    const execute = vi.fn(async () => ({ ok: true as const, message: "gone" }));
    const registry = buildRegistry(execute);
    const proposal = (await registry.propose({
      store,
      userId: "u1",
      conversationExternalId: "42",
      kind: "deleteNote",
      raw: { noteId: "n1" },
    }))!;

    await registry.cancel({ store, proposalId: proposal.id, userId: "u1" });
    expect((await store.get(proposal.id))?.status).toBe("cancelled");

    const outcome = await registry.confirm({ store, proposalId: proposal.id, userId: "u1" });
    expect(outcome.status).toBe("cancelled");
    expect(execute).not.toHaveBeenCalled();
  });
});

describe("MemoryProposalStore", () => {
  it("purges expired records", async () => {
    const store = new MemoryProposalStore();
    await store.save({
      id: "old",
      userId: "u1",
      conversationExternalId: "42",
      kind: "deleteNote",
      dataJson: "{}",
      summary: "",
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    });
    await store.purgeExpired();
    expect(await store.get("old")).toBeNull();
  });
});
