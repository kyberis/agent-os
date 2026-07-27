import { describe, expect, it } from "vitest";

import {
  decodeProposalCallback,
  encodeProposalCallback,
  isProposalExpired,
  renderProposal,
  type ProposalRecord,
} from "./proposal.js";

describe("callback encoding", () => {
  it("round-trips a confirm", () => {
    expect(decodeProposalCallback(encodeProposalCallback("abc123", "confirm"))).toEqual({
      id: "abc123",
      decision: "confirm",
    });
  });

  it("round-trips a cancel", () => {
    expect(decodeProposalCallback(encodeProposalCallback("abc123", "cancel"))).toEqual({
      id: "abc123",
      decision: "cancel",
    });
  });

  it("stays inside Telegram's 64-byte callback budget", () => {
    expect(encodeProposalCallback("a".repeat(16), "confirm").length).toBeLessThanOrEqual(64);
  });

  it("ignores payloads from other features", () => {
    expect(decodeProposalCallback("menu:settings")).toBeNull();
    expect(decodeProposalCallback("p:abc")).toBeNull();
    expect(decodeProposalCallback("p:abc:maybe")).toBeNull();
    expect(decodeProposalCallback("p::y")).toBeNull();
    expect(decodeProposalCallback(undefined)).toBeNull();
    expect(decodeProposalCallback("")).toBeNull();
  });
});

describe("renderProposal", () => {
  const base = {
    id: "p1",
    kind: "deleteNote" as const,
    title: "Delete note",
    summary: "This cannot be undone.",
    rows: [{ label: "Note", value: "buy milk" }],
    data: {},
  };

  it("renders the card with both buttons", () => {
    const out = renderProposal(base, { confirm: "Confirm", cancel: "Cancel" });
    expect(out.text).toContain("**Delete note**");
    expect(out.text).toContain("- **Note**: buy milk");
    expect(out.choices).toEqual([
      { label: "Confirm", callbackData: "p:p1:y" },
      { label: "Cancel", callbackData: "p:p1:n" },
    ]);
  });

  it("uses the destructive label and marker when the write is irreversible", () => {
    const out = renderProposal(
      { ...base, destructive: true },
      { confirm: "Confirm", cancel: "Cancel", destructive: "Delete" },
    );
    expect(out.text.startsWith("⚠️")).toBe(true);
    expect(out.choices[0]?.label).toBe("Delete");
  });

  it("falls back to the plain confirm label when no destructive label is given", () => {
    const out = renderProposal({ ...base, destructive: true }, { confirm: "OK", cancel: "No" });
    expect(out.choices[0]?.label).toBe("OK");
  });
});

describe("isProposalExpired", () => {
  const record = (expiresAt: string): ProposalRecord => ({
    id: "p1",
    userId: "u1",
    conversationExternalId: "42",
    kind: "deleteNote",
    dataJson: "{}",
    summary: "",
    status: "pending",
    createdAt: "2026-07-27T10:00:00.000Z",
    expiresAt,
  });

  it("is false before the deadline", () => {
    expect(
      isProposalExpired(record("2026-07-27T10:15:00.000Z"), new Date("2026-07-27T10:14:59Z")),
    ).toBe(false);
  });

  it("is true at and after the deadline", () => {
    expect(
      isProposalExpired(record("2026-07-27T10:15:00.000Z"), new Date("2026-07-27T10:15:00Z")),
    ).toBe(true);
  });
});
