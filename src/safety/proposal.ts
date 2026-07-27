/**
 * Confirm-before-write primitives.
 *
 * The rule across the fleet: an agent never mutates user data straight from a
 * tool call. It emits a {@link Proposal} describing the write, the user
 * approves it, and only then does the write run. Warren shipped the complete
 * version of this; Will only had a `confirm: true` argument on `deleteNote`,
 * which the model can set on its own and therefore is not a confirmation at
 * all. This module is Warren's design with the trefolio-specific parts removed.
 */

export type ProposalStatus = "pending" | "confirmed" | "cancelled" | "expired";

/** One `label: value` line in the confirmation card. */
export interface ProposalRow {
  label: string;
  value: string;
}

export interface Proposal<Kind extends string = string, Data = unknown> {
  /** Short id — it has to fit inside Telegram's 64-byte `callback_data`. */
  id: string;
  kind: Kind;
  title: string;
  summary: string;
  rows: ProposalRow[];
  /** Irreversible writes get a distinct confirm label and a warning marker. */
  destructive?: boolean;
  data: Data;
}

export interface ProposalRecord<Kind extends string = string> {
  id: string;
  userId: string;
  /** Conversation the proposal was raised in, so a tap in another chat cannot confirm it. */
  conversationExternalId: string;
  kind: Kind;
  /** Serialised payload — stores keep this opaque. */
  dataJson: string;
  summary: string;
  status: ProposalStatus;
  createdAt: string;
  expiresAt: string;
}

/** Default time-to-live for a pending proposal. */
export const PROPOSAL_TTL_MS = 15 * 60 * 1000;

const CALLBACK_PREFIX = "p";

export type ProposalDecision = "confirm" | "cancel";

/**
 * Encode a decision as transport `callback_data`. Kept to `p:<id>:y|n` because
 * Telegram caps `callback_data` at 64 bytes and ids are already 11 characters.
 */
export function encodeProposalCallback(id: string, decision: ProposalDecision): string {
  return `${CALLBACK_PREFIX}:${id}:${decision === "confirm" ? "y" : "n"}`;
}

/** Inverse of {@link encodeProposalCallback}. Returns `null` for foreign payloads. */
export function decodeProposalCallback(
  data: string | undefined | null,
): { id: string; decision: ProposalDecision } | null {
  if (!data) return null;
  const parts = data.split(":");
  if (parts.length !== 3 || parts[0] !== CALLBACK_PREFIX) return null;
  const [, id, flag] = parts;
  if (!id) return null;
  if (flag !== "y" && flag !== "n") return null;
  return { id, decision: flag === "y" ? "confirm" : "cancel" };
}

export interface ConfirmLabels {
  confirm: string;
  cancel: string;
  /** Confirm label for destructive proposals ("Delete"). Falls back to `confirm`. */
  destructive?: string;
}

/**
 * Render a proposal as CommonMark plus the two button definitions. The caller
 * hands the result to a channel adapter, which converts the text for its own
 * transport — the safety module never emits transport-specific markup.
 */
export function renderProposal(
  proposal: Proposal,
  labels: ConfirmLabels,
): { text: string; choices: { label: string; callbackData: string }[] } {
  const lines: string[] = [];
  lines.push(`${proposal.destructive ? "⚠️" : "📝"} **${proposal.title}**`);
  if (proposal.summary) lines.push(proposal.summary);
  if (proposal.rows.length > 0) {
    lines.push("");
    for (const row of proposal.rows) lines.push(`- **${row.label}**: ${row.value}`);
  }

  const confirmLabel = proposal.destructive
    ? (labels.destructive ?? labels.confirm)
    : labels.confirm;

  return {
    text: lines.join("\n"),
    choices: [
      { label: confirmLabel, callbackData: encodeProposalCallback(proposal.id, "confirm") },
      { label: labels.cancel, callbackData: encodeProposalCallback(proposal.id, "cancel") },
    ],
  };
}

export function isProposalExpired(record: ProposalRecord, now: Date = new Date()): boolean {
  return new Date(record.expiresAt).getTime() <= now.getTime();
}
