import type { ProposalRecord, ProposalStatus } from "./proposal.js";

/**
 * Persistence port for pending proposals. Warren backs this with Turso, Will
 * and Clara with Prisma; the confirmation flow only needs these four calls.
 */
export interface ProposalStore {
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
export class MemoryProposalStore implements ProposalStore {
  private readonly records = new Map<string, ProposalRecord>();

  async save(input: {
    id: string;
    userId: string;
    conversationExternalId: string;
    kind: string;
    dataJson: string;
    summary: string;
    expiresAt: string;
  }): Promise<ProposalRecord> {
    const record: ProposalRecord = {
      ...input,
      status: "pending",
      createdAt: new Date().toISOString(),
    };
    this.records.set(record.id, record);
    return record;
  }

  async get(id: string): Promise<ProposalRecord | null> {
    return this.records.get(id) ?? null;
  }

  async updateStatus(id: string, status: ProposalStatus): Promise<void> {
    const record = this.records.get(id);
    if (record) this.records.set(id, { ...record, status });
  }

  async purgeExpired(): Promise<void> {
    const now = Date.now();
    for (const [id, record] of this.records) {
      if (new Date(record.expiresAt).getTime() <= now) this.records.delete(id);
    }
  }
}
