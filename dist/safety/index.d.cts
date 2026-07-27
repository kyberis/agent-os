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
type ProposalStatus = "pending" | "confirmed" | "cancelled" | "expired";
/** One `label: value` line in the confirmation card. */
interface ProposalRow {
    label: string;
    value: string;
}
interface Proposal<Kind extends string = string, Data = unknown> {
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
interface ProposalRecord<Kind extends string = string> {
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
declare const PROPOSAL_TTL_MS: number;
type ProposalDecision = "confirm" | "cancel";
/**
 * Encode a decision as transport `callback_data`. Kept to `p:<id>:y|n` because
 * Telegram caps `callback_data` at 64 bytes and ids are already 11 characters.
 */
declare function encodeProposalCallback(id: string, decision: ProposalDecision): string;
/** Inverse of {@link encodeProposalCallback}. Returns `null` for foreign payloads. */
declare function decodeProposalCallback(data: string | undefined | null): {
    id: string;
    decision: ProposalDecision;
} | null;
interface ConfirmLabels {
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
declare function renderProposal(proposal: Proposal, labels: ConfirmLabels): {
    text: string;
    choices: {
        label: string;
        callbackData: string;
    }[];
};
declare function isProposalExpired(record: ProposalRecord, now?: Date): boolean;

/**
 * Persistence port for pending proposals. Warren backs this with Turso, Will
 * and Clara with Prisma; the confirmation flow only needs these four calls.
 */
interface ProposalStore {
    save(input: {
        id: string;
        userId: string;
        conversationExternalId: string;
        kind: string;
        dataJson: string;
        summary: string;
        expiresAt: string;
    }): Promise<ProposalRecord>;
    get(id: string): Promise<ProposalRecord | null>;
    updateStatus(id: string, status: ProposalStatus): Promise<void>;
    /** Housekeeping for the cron that clears abandoned proposals. */
    purgeExpired(): Promise<void>;
}
/**
 * In-memory store for tests and local development. Not safe across processes —
 * a serverless deployment must supply a database-backed store.
 */
declare class MemoryProposalStore implements ProposalStore {
    private readonly records;
    save(input: {
        id: string;
        userId: string;
        conversationExternalId: string;
        kind: string;
        dataJson: string;
        summary: string;
        expiresAt: string;
    }): Promise<ProposalRecord>;
    get(id: string): Promise<ProposalRecord | null>;
    updateStatus(id: string, status: ProposalStatus): Promise<void>;
    purgeExpired(): Promise<void>;
}

/**
 * The registry binds a proposal kind to the code that validates and performs
 * it. Keeping validation next to execution is what stops a stored payload from
 * being replayed into a writer that no longer expects that shape — the JSON in
 * the store may be days old and was produced by a model.
 */
type DispatchResult = {
    ok: true;
    entityId?: string;
    message: string;
} | {
    ok: false;
    status: number;
    error: string;
    reason?: string;
};
interface ProposalHandler<Data> {
    /**
     * Validate the payload. Return `null` to reject. Apps plug in their own
     * validator (typically `schema.safeParse(raw).data ?? null`) so the package
     * carries no schema-library dependency and no version constraint.
     */
    parse(raw: unknown): Data | null;
    /** Human-readable card contents. */
    describe(data: Data): {
        title: string;
        summary: string;
        rows: ProposalRow[];
    };
    /** Perform the write. Only ever called after an explicit user confirmation. */
    execute(userId: string, data: Data): Promise<DispatchResult>;
    destructive?: boolean;
}
type ProposalHandlerMap<Kind extends string> = Record<Kind, ProposalHandler<never>>;
/** 11 characters of base64url — inside Telegram's 64-byte callback budget. */
declare function generateProposalId(): string;
interface ConfirmOutcome {
    status: "applied" | "cancelled" | "expired" | "not_found" | "forbidden" | "failed";
    message?: string;
    entityId?: string;
    error?: string;
    httpStatus?: number;
}
declare class ProposalRegistry<Kind extends string = string> {
    private readonly handlers;
    register<Data>(kind: Kind, handler: ProposalHandler<Data>): this;
    has(kind: string): boolean;
    kinds(): Kind[];
    /**
     * Validate a model-proposed write and persist it as pending. Returns `null`
     * when the payload does not validate, which the caller should surface to the
     * model as a tool error so it can correct itself.
     */
    propose(input: {
        store: ProposalStore;
        userId: string;
        conversationExternalId: string;
        kind: Kind;
        raw: unknown;
        ttlMs?: number;
        now?: Date;
    }): Promise<Proposal<Kind> | null>;
    /**
     * Apply a stored proposal after the user tapped confirm.
     *
     * Ownership, conversation, status and expiry are all re-checked here rather
     * than trusted from the callback: `callback_data` is client-supplied and a
     * proposal id is guessable in principle.
     */
    confirm(input: {
        store: ProposalStore;
        proposalId: string;
        userId: string;
        conversationExternalId?: string;
        now?: Date;
    }): Promise<ConfirmOutcome>;
    /** Mark a pending proposal cancelled. Idempotent. */
    cancel(input: {
        store: ProposalStore;
        proposalId: string;
        userId: string;
    }): Promise<ConfirmOutcome>;
}

/**
 * Multi-agent mission state machine.
 *
 * Lifted from trefolio's Office, where Warren, Clara and Will cooperate on a
 * plan such as "free up savings, then buy the ETF, then note why". The rule
 * that matters is the dependency edge: a step is only offered to the user once
 * the step it depends on is done, so a partially-approved plan can never apply
 * out of order.
 */
type MissionStepStatus = "pending" | "ready" | "done" | "skipped" | "blocked" | "cancelled";
type MissionStatus = "active" | "completed" | "cancelled";
interface MissionStep<AgentId extends string = string, Kind extends string = string> {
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
interface Mission<AgentId extends string = string, Kind extends string = string> {
    id: string;
    userId: string;
    title: string;
    description: string;
    status: MissionStatus;
    steps: MissionStep<AgentId, Kind>[];
    createdAt: string;
    updatedAt: string;
}
/**
 * Recompute every step's readiness. Terminal steps keep their status; the rest
 * become `ready` when their dependency is satisfied and `blocked` when not.
 */
declare function recomputeMissionSteps<A extends string, K extends string>(steps: MissionStep<A, K>[]): MissionStep<A, K>[];
/** The next step the user should be asked about, or `null` when none is actionable. */
declare function nextActionableStep<A extends string, K extends string>(mission: Mission<A, K>): MissionStep<A, K> | null;
/** A mission is complete once no step can still move. */
declare function isMissionComplete<A extends string, K extends string>(mission: Mission<A, K>): boolean;
/**
 * Apply an outcome to one step and return the updated mission. Readiness is
 * recomputed and the mission is closed when nothing is left, so callers never
 * have to reason about the cascade themselves.
 */
declare function advanceMission<A extends string, K extends string>(mission: Mission<A, K>, stepNumber: number, outcome: "done" | "skipped" | "cancelled", now?: Date): Mission<A, K>;
/** Cancel the mission and every step that has not already settled. */
declare function cancelMission<A extends string, K extends string>(mission: Mission<A, K>, now?: Date): Mission<A, K>;

export { type ConfirmLabels, type ConfirmOutcome, type DispatchResult, MemoryProposalStore, type Mission, type MissionStatus, type MissionStep, type MissionStepStatus, PROPOSAL_TTL_MS, type Proposal, type ProposalDecision, type ProposalHandler, type ProposalHandlerMap, type ProposalRecord, ProposalRegistry, type ProposalRow, type ProposalStatus, type ProposalStore, advanceMission, cancelMission, decodeProposalCallback, encodeProposalCallback, generateProposalId, isMissionComplete, isProposalExpired, nextActionableStep, recomputeMissionSteps, renderProposal };
