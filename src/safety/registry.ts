import { randomBytes } from "node:crypto";

import {
  PROPOSAL_TTL_MS,
  isProposalExpired,
  type Proposal,
  type ProposalRow,
} from "./proposal.js";
import type { ProposalStore } from "./store.js";

/**
 * The registry binds a proposal kind to the code that validates and performs
 * it. Keeping validation next to execution is what stops a stored payload from
 * being replayed into a writer that no longer expects that shape — the JSON in
 * the store may be days old and was produced by a model.
 */

export type DispatchResult =
  | { ok: true; entityId?: string; message: string }
  | { ok: false; status: number; error: string; reason?: string };

export interface ProposalHandler<Data> {
  /**
   * Validate the payload. Return `null` to reject. Apps plug in their own
   * validator (typically `schema.safeParse(raw).data ?? null`) so the package
   * carries no schema-library dependency and no version constraint.
   */
  parse(raw: unknown): Data | null;
  /** Human-readable card contents. */
  describe(data: Data): { title: string; summary: string; rows: ProposalRow[] };
  /** Perform the write. Only ever called after an explicit user confirmation. */
  execute(userId: string, data: Data): Promise<DispatchResult>;
  destructive?: boolean;
}

// The handler map is heterogeneous by design — each kind has its own payload —
// so the registry stores handlers behind `unknown` and each `register` call
// keeps the precise type at the boundary.
export type ProposalHandlerMap<Kind extends string> = Record<
  Kind,
  ProposalHandler<never>
>;

/** 11 characters of base64url — inside Telegram's 64-byte callback budget. */
export function generateProposalId(): string {
  return randomBytes(8).toString("base64url");
}

export interface ConfirmOutcome {
  status: "applied" | "cancelled" | "expired" | "not_found" | "forbidden" | "failed";
  message?: string;
  entityId?: string;
  error?: string;
  httpStatus?: number;
}

export class ProposalRegistry<Kind extends string = string> {
  private readonly handlers = new Map<Kind, ProposalHandler<unknown>>();

  register<Data>(kind: Kind, handler: ProposalHandler<Data>): this {
    this.handlers.set(kind, handler as ProposalHandler<unknown>);
    return this;
  }

  has(kind: string): boolean {
    return this.handlers.has(kind as Kind);
  }

  kinds(): Kind[] {
    return [...this.handlers.keys()];
  }

  /**
   * Validate a model-proposed write and persist it as pending. Returns `null`
   * when the payload does not validate, which the caller should surface to the
   * model as a tool error so it can correct itself.
   */
  async propose(input: {
    store: ProposalStore;
    userId: string;
    conversationExternalId: string;
    kind: Kind;
    raw: unknown;
    ttlMs?: number;
    now?: Date;
  }): Promise<Proposal<Kind> | null> {
    const handler = this.handlers.get(input.kind);
    if (!handler) return null;

    const data = handler.parse(input.raw);
    if (data === null || data === undefined) return null;

    const described = handler.describe(data);
    const id = generateProposalId();
    const now = input.now ?? new Date();
    const expiresAt = new Date(now.getTime() + (input.ttlMs ?? PROPOSAL_TTL_MS)).toISOString();

    await input.store.save({
      id,
      userId: input.userId,
      conversationExternalId: input.conversationExternalId,
      kind: input.kind,
      dataJson: JSON.stringify(data),
      summary: described.summary.slice(0, 500),
      expiresAt,
    });

    return {
      id,
      kind: input.kind,
      title: described.title,
      summary: described.summary,
      rows: described.rows,
      destructive: handler.destructive,
      data,
    };
  }

  /**
   * Apply a stored proposal after the user tapped confirm.
   *
   * Ownership, conversation, status and expiry are all re-checked here rather
   * than trusted from the callback: `callback_data` is client-supplied and a
   * proposal id is guessable in principle.
   */
  async confirm(input: {
    store: ProposalStore;
    proposalId: string;
    userId: string;
    conversationExternalId?: string;
    now?: Date;
  }): Promise<ConfirmOutcome> {
    const record = await input.store.get(input.proposalId);
    if (!record) return { status: "not_found", httpStatus: 404 };
    if (record.userId !== input.userId) return { status: "forbidden", httpStatus: 403 };
    if (
      input.conversationExternalId !== undefined &&
      record.conversationExternalId !== input.conversationExternalId
    ) {
      return { status: "forbidden", httpStatus: 403 };
    }
    if (record.status !== "pending") {
      return record.status === "confirmed"
        ? { status: "applied", message: undefined }
        : { status: record.status === "expired" ? "expired" : "cancelled" };
    }
    if (isProposalExpired(record, input.now)) {
      await input.store.updateStatus(record.id, "expired");
      return { status: "expired", httpStatus: 410 };
    }

    const handler = this.handlers.get(record.kind as Kind);
    if (!handler) {
      return { status: "failed", error: "Unknown proposal kind", httpStatus: 400 };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(record.dataJson);
    } catch {
      return { status: "failed", error: "Corrupt proposal payload", httpStatus: 400 };
    }

    const data = handler.parse(parsed);
    if (data === null || data === undefined) {
      return { status: "failed", error: "Invalid proposal payload", httpStatus: 400 };
    }

    const result = await handler.execute(input.userId, data);
    if (!result.ok) {
      return {
        status: "failed",
        error: result.error,
        httpStatus: result.status,
      };
    }

    await input.store.updateStatus(record.id, "confirmed");
    return { status: "applied", message: result.message, entityId: result.entityId };
  }

  /** Mark a pending proposal cancelled. Idempotent. */
  async cancel(input: {
    store: ProposalStore;
    proposalId: string;
    userId: string;
  }): Promise<ConfirmOutcome> {
    const record = await input.store.get(input.proposalId);
    if (!record) return { status: "not_found", httpStatus: 404 };
    if (record.userId !== input.userId) return { status: "forbidden", httpStatus: 403 };
    if (record.status === "pending") {
      await input.store.updateStatus(record.id, "cancelled");
    }
    return { status: "cancelled" };
  }
}
