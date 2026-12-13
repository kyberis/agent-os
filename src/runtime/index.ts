export {
  DEFAULT_GATEWAY_ENV_KEYS,
  VERCEL_AI_GATEWAY_BASE,
  VERCEL_OIDC_REQUEST_HEADER,
  fetchGatewayChatCompletions,
  hasGatewayKeyInEnv,
  hasLlmConfigInEnv,
  resolveLlmEndpoint,
  resolveLlmProvider,
  toProviderModelId,
  resolveGatewayApiKey,
  resolveGatewayApiKeySync,
  toGatewayModelId,
} from "./gateway.js";
export type {
  GatewayChatCompletionsBody,
  GatewayFetchOptions,
  LlmEndpoint,
  LlmProvider,
  ResolveGatewayKeyOptions,
  ResolveLlmEndpointOptions,
} from "./gateway.js";

export {
  MODEL_CATALOG,
  estimateTurnCostUsd,
  getModelOption,
  listModelsByProvider,
} from "./model-catalog.js";
export type { ModelOption, ModelProvider } from "./model-catalog.js";

export { hashToBucket, pickRolloutArm } from "./rollout.js";
export type { RolloutConfig } from "./rollout.js";

export {
  consumeQuota,
  getQuotaResetAtUtc,
  getUtcDay,
  peekQuota,
} from "./quota.js";
export type { QuotaPort, QuotaUsage, QuotaVerdict } from "./quota.js";
