'use strict';

var crypto = require('crypto');

// src/safety/proposal.ts
var PROPOSAL_TTL_MS = 15 * 60 * 1e3;
var CALLBACK_PREFIX = "p";
function encodeProposalCallback(id, decision) {
  return `${CALLBACK_PREFIX}:${id}:${decision === "confirm" ? "y" : "n"}`;
}
function decodeProposalCallback(data) {
  if (!data) return null;
  const parts = data.split(":");
  if (parts.length !== 3 || parts[0] !== CALLBACK_PREFIX) return null;
  const [, id, flag] = parts;
  if (!id) return null;
  if (flag !== "y" && flag !== "n") return null;
  return { id, decision: flag === "y" ? "confirm" : "cancel" };
}
function renderProposal(proposal, labels) {
  const lines = [];
  lines.push(`${proposal.destructive ? "\u26A0\uFE0F" : "\u{1F4DD}"} **${proposal.title}**`);
  if (proposal.summary) lines.push(proposal.summary);
  if (proposal.rows.length > 0) {
    lines.push("");
    for (const row of proposal.rows) lines.push(`- **${row.label}**: ${row.value}`);
  }
  const confirmLabel = proposal.destructive ? labels.destructive ?? labels.confirm : labels.confirm;
  return {
    text: lines.join("\n"),
    choices: [
      { label: confirmLabel, callbackData: encodeProposalCallback(proposal.id, "confirm") },
      { label: labels.cancel, callbackData: encodeProposalCallback(proposal.id, "cancel") }
    ]
  };
}
function isProposalExpired(record, now = /* @__PURE__ */ new Date()) {
  return new Date(record.expiresAt).getTime() <= now.getTime();
}

// src/safety/store.ts
var MemoryProposalStore = class {
  records = /* @__PURE__ */ new Map();
  async save(input) {
    const record = {
      ...input,
      status: "pending",
      createdAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    this.records.set(record.id, record);
    return record;
  }
  async get(id) {
    return this.records.get(id) ?? null;
  }
  async updateStatus(id, status) {
    const record = this.records.get(id);
    if (record) this.records.set(id, { ...record, status });
  }
  async purgeExpired() {
    const now = Date.now();
    for (const [id, record] of this.records) {
      if (new Date(record.expiresAt).getTime() <= now) this.records.delete(id);
    }
  }
};
function generateProposalId() {
  return crypto.randomBytes(8).toString("base64url");
}
var ProposalRegistry = class {
  handlers = /* @__PURE__ */ new Map();
  register(kind, handler) {
    this.handlers.set(kind, handler);
    return this;
  }
  has(kind) {
    return this.handlers.has(kind);
  }
  kinds() {
    return [...this.handlers.keys()];
  }
  /**
   * Validate a model-proposed write and persist it as pending. Returns `null`
   * when the payload does not validate, which the caller should surface to the
   * model as a tool error so it can correct itself.
   */
  async propose(input) {
    const handler = this.handlers.get(input.kind);
    if (!handler) return null;
    const data = handler.parse(input.raw);
    if (data === null || data === void 0) return null;
    const described = handler.describe(data);
    const id = generateProposalId();
    const now = input.now ?? /* @__PURE__ */ new Date();
    const expiresAt = new Date(now.getTime() + (input.ttlMs ?? PROPOSAL_TTL_MS)).toISOString();
    await input.store.save({
      id,
      userId: input.userId,
      conversationExternalId: input.conversationExternalId,
      kind: input.kind,
      dataJson: JSON.stringify(data),
      summary: described.summary.slice(0, 500),
      expiresAt
    });
    return {
      id,
      kind: input.kind,
      title: described.title,
      summary: described.summary,
      rows: described.rows,
      destructive: handler.destructive,
      data
    };
  }
  /**
   * Apply a stored proposal after the user tapped confirm.
   *
   * Ownership, conversation, status and expiry are all re-checked here rather
   * than trusted from the callback: `callback_data` is client-supplied and a
   * proposal id is guessable in principle.
   */
  async confirm(input) {
    const record = await input.store.get(input.proposalId);
    if (!record) return { status: "not_found", httpStatus: 404 };
    if (record.userId !== input.userId) return { status: "forbidden", httpStatus: 403 };
    if (input.conversationExternalId !== void 0 && record.conversationExternalId !== input.conversationExternalId) {
      return { status: "forbidden", httpStatus: 403 };
    }
    if (record.status !== "pending") {
      return record.status === "confirmed" ? { status: "applied", message: void 0 } : { status: record.status === "expired" ? "expired" : "cancelled" };
    }
    if (isProposalExpired(record, input.now)) {
      await input.store.updateStatus(record.id, "expired");
      return { status: "expired", httpStatus: 410 };
    }
    const handler = this.handlers.get(record.kind);
    if (!handler) {
      return { status: "failed", error: "Unknown proposal kind", httpStatus: 400 };
    }
    let parsed;
    try {
      parsed = JSON.parse(record.dataJson);
    } catch {
      return { status: "failed", error: "Corrupt proposal payload", httpStatus: 400 };
    }
    const data = handler.parse(parsed);
    if (data === null || data === void 0) {
      return { status: "failed", error: "Invalid proposal payload", httpStatus: 400 };
    }
    const result = await handler.execute(input.userId, data);
    if (!result.ok) {
      return {
        status: "failed",
        error: result.error,
        httpStatus: result.status
      };
    }
    await input.store.updateStatus(record.id, "confirmed");
    return { status: "applied", message: result.message, entityId: result.entityId };
  }
  /** Mark a pending proposal cancelled. Idempotent. */
  async cancel(input) {
    const record = await input.store.get(input.proposalId);
    if (!record) return { status: "not_found", httpStatus: 404 };
    if (record.userId !== input.userId) return { status: "forbidden", httpStatus: 403 };
    if (record.status === "pending") {
      await input.store.updateStatus(record.id, "cancelled");
    }
    return { status: "cancelled" };
  }
};

// src/safety/mission.ts
var TERMINAL = /* @__PURE__ */ new Set([
  "done",
  "skipped",
  "cancelled"
]);
function dependencyMet(step, byNumber) {
  if (step.requiresStep === void 0) return true;
  const required = byNumber.get(step.requiresStep);
  if (!required) return false;
  return required.status === "done" || required.status === "skipped";
}
function recomputeMissionSteps(steps) {
  const byNumber = new Map(steps.map((s) => [s.step, s]));
  return steps.map((step) => {
    if (TERMINAL.has(step.status)) return step;
    const ready = dependencyMet(step, byNumber);
    return { ...step, status: ready ? "ready" : "blocked" };
  });
}
function nextActionableStep(mission) {
  if (mission.status !== "active") return null;
  const recomputed = recomputeMissionSteps(mission.steps);
  return recomputed.find((step) => step.status === "ready") ?? null;
}
function isMissionComplete(mission) {
  return recomputeMissionSteps(mission.steps).every((step) => TERMINAL.has(step.status));
}
function advanceMission(mission, stepNumber, outcome, now = /* @__PURE__ */ new Date()) {
  const touched = mission.steps.map(
    (step) => step.step === stepNumber ? { ...step, status: outcome } : step
  );
  const steps = recomputeMissionSteps(touched);
  const complete = steps.every((step) => TERMINAL.has(step.status));
  return {
    ...mission,
    steps,
    status: complete ? "completed" : mission.status,
    updatedAt: now.toISOString()
  };
}
function cancelMission(mission, now = /* @__PURE__ */ new Date()) {
  return {
    ...mission,
    status: "cancelled",
    steps: mission.steps.map(
      (step) => TERMINAL.has(step.status) ? step : { ...step, status: "cancelled" }
    ),
    updatedAt: now.toISOString()
  };
}

exports.MemoryProposalStore = MemoryProposalStore;
exports.PROPOSAL_TTL_MS = PROPOSAL_TTL_MS;
exports.ProposalRegistry = ProposalRegistry;
exports.advanceMission = advanceMission;
exports.cancelMission = cancelMission;
exports.decodeProposalCallback = decodeProposalCallback;
exports.encodeProposalCallback = encodeProposalCallback;
exports.generateProposalId = generateProposalId;
exports.isMissionComplete = isMissionComplete;
exports.isProposalExpired = isProposalExpired;
exports.nextActionableStep = nextActionableStep;
exports.recomputeMissionSteps = recomputeMissionSteps;
exports.renderProposal = renderProposal;
//# sourceMappingURL=index.cjs.map
//# sourceMappingURL=index.cjs.map