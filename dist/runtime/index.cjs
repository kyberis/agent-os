'use strict';

// src/runtime/gateway.ts
var VERCEL_AI_GATEWAY_BASE = "https://ai-gateway.vercel.sh/v1";
var VERCEL_OIDC_REQUEST_HEADER = "x-vercel-oidc-token";
var DEFAULT_GATEWAY_ENV_KEYS = [
  "AI_GATEWAY_API_KEY",
  "VERCEL_OIDC_TOKEN",
  "OPENAI_API_KEY"
];
function firstNonEmpty(env, keys) {
  for (const key of keys) {
    const value = env[key]?.trim();
    if (value) return value;
  }
  return null;
}
function resolveGatewayApiKeySync(options = {}) {
  const env = options.env ?? process.env;
  const keys = options.envKeys ?? DEFAULT_GATEWAY_ENV_KEYS;
  const [primary, ...rest] = keys;
  if (primary) {
    const explicit = env[primary]?.trim();
    if (explicit) return explicit;
  }
  const fromRequest = options.headers?.get(VERCEL_OIDC_REQUEST_HEADER)?.trim();
  if (fromRequest) return fromRequest;
  return firstNonEmpty(env, rest);
}
async function resolveGatewayApiKey(options = {}) {
  const sync = resolveGatewayApiKeySync(options);
  if (sync) return sync;
  if (!options.fallback) return null;
  const value = (await options.fallback())?.trim();
  return value || null;
}
function hasGatewayKeyInEnv(options = {}) {
  return resolveGatewayApiKeySync(options) !== null;
}
function toGatewayModelId(model, fallback = "openai/gpt-4o-mini") {
  const trimmed = model.trim();
  if (!trimmed) return fallback;
  if (trimmed.includes("/")) return trimmed;
  return `openai/${trimmed}`;
}
function envValue(env, key) {
  const v = env[key]?.trim();
  return v ? v : null;
}
function resolveLlmProvider(env = process.env) {
  const explicit = envValue(env, "AI_PROVIDER")?.toLowerCase();
  if (explicit === "gateway" || explicit === "vercel") return "gateway";
  if (explicit === "openai-compatible" || explicit === "openai" || explicit === "custom") {
    return "openai-compatible";
  }
  return envValue(env, "AI_BASE_URL") ? "openai-compatible" : "gateway";
}
async function resolveLlmEndpoint(options = {}) {
  const env = options.env ?? process.env;
  const provider = resolveLlmProvider(env);
  const forcedModel = envValue(env, "AI_MODEL");
  if (provider === "openai-compatible") {
    const baseUrl = (envValue(env, "AI_BASE_URL") ?? "https://api.openai.com/v1").replace(/\/+$/, "");
    const apiKey = envValue(env, "AI_API_KEY") ?? envValue(env, "OPENAI_API_KEY");
    return { provider, baseUrl, apiKey, forcedModel };
  }
  return {
    provider,
    baseUrl: (options.baseUrl ?? VERCEL_AI_GATEWAY_BASE).replace(/\/+$/, ""),
    apiKey: await resolveGatewayApiKey(options),
    forcedModel
  };
}
function hasLlmConfigInEnv(options = {}) {
  const env = options.env ?? process.env;
  if (resolveLlmProvider(env) === "openai-compatible") return true;
  return resolveGatewayApiKeySync(options) !== null;
}
function toProviderModelId(model, endpoint) {
  if (endpoint.forcedModel) return endpoint.forcedModel;
  if (endpoint.provider === "gateway") return toGatewayModelId(model);
  const trimmed = model.trim() || "gpt-4o-mini";
  return trimmed.startsWith("openai/") ? trimmed.slice("openai/".length) : trimmed;
}
async function fetchGatewayChatCompletions(body, options = {}) {
  const endpoint = await resolveLlmEndpoint(options);
  if (endpoint.provider === "gateway" && !endpoint.apiKey) {
    return new Response(
      JSON.stringify({ error: { message: "AI Gateway not configured" } }),
      { status: 401, headers: { "Content-Type": "application/json" } }
    );
  }
  const doFetch = options.fetchImpl ?? fetch;
  const headers = { "Content-Type": "application/json" };
  if (endpoint.apiKey) headers.Authorization = `Bearer ${endpoint.apiKey}`;
  return doFetch(`${endpoint.baseUrl}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify({ ...body, model: toProviderModelId(body.model, endpoint) })
  });
}

// src/runtime/model-catalog.ts
var MODEL_CATALOG = [
  {
    id: "openai/gpt-4o-mini",
    provider: "OpenAI",
    shortName: "gpt-4o-mini",
    inputUsdPerMillion: 0.15,
    outputUsdPerMillion: 0.6
  },
  {
    id: "openai/gpt-4.1-mini",
    provider: "OpenAI",
    shortName: "gpt-4.1-mini",
    inputUsdPerMillion: 0.4,
    outputUsdPerMillion: 1.6
  },
  {
    id: "openai/gpt-4.1",
    provider: "OpenAI",
    shortName: "gpt-4.1",
    inputUsdPerMillion: 2,
    outputUsdPerMillion: 8
  },
  {
    id: "openai/gpt-4o",
    provider: "OpenAI",
    shortName: "gpt-4o",
    inputUsdPerMillion: 2.5,
    outputUsdPerMillion: 10
  },
  {
    id: "anthropic/claude-3.5-haiku",
    provider: "Anthropic",
    shortName: "claude-3.5-haiku",
    inputUsdPerMillion: 0.8,
    outputUsdPerMillion: 4
  },
  {
    id: "anthropic/claude-sonnet-4",
    provider: "Anthropic",
    shortName: "claude-sonnet-4",
    inputUsdPerMillion: 3,
    outputUsdPerMillion: 15
  },
  {
    id: "google/gemini-2.5-flash",
    provider: "Google",
    shortName: "gemini-2.5-flash",
    inputUsdPerMillion: 0.15,
    outputUsdPerMillion: 0.6
  },
  {
    id: "google/gemini-2.5-pro",
    provider: "Google",
    shortName: "gemini-2.5-pro",
    inputUsdPerMillion: 1.25,
    outputUsdPerMillion: 10
  }
];
var BY_ID = new Map(MODEL_CATALOG.map((option) => [option.id, option]));
function getModelOption(modelId) {
  return BY_ID.get(modelId);
}
function listModelsByProvider() {
  return MODEL_CATALOG.reduce(
    (acc, option) => {
      (acc[option.provider] ??= []).push(option.id);
      return acc;
    },
    {}
  );
}
function estimateTurnCostUsd(modelId, usage) {
  const option = BY_ID.get(modelId);
  if (!option) return null;
  const input = (usage.inputTokens ?? 0) / 1e6 * option.inputUsdPerMillion;
  const output = (usage.outputTokens ?? 0) / 1e6 * option.outputUsdPerMillion;
  return input + output;
}

// src/runtime/rollout.ts
function hashToBucket(value, buckets = 100) {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash % buckets;
}
function pickRolloutArm(subjectId, config) {
  const percent = Math.max(0, Math.min(100, config.candidatePercent ?? 0));
  if (config.candidate && percent > 0 && hashToBucket(subjectId) < percent) {
    return config.candidate;
  }
  return config.stable;
}

// src/runtime/quota.ts
function getUtcDay(now = /* @__PURE__ */ new Date()) {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  );
}
function getQuotaResetAtUtc(now = /* @__PURE__ */ new Date()) {
  return new Date(getUtcDay(now).getTime() + 24 * 60 * 60 * 1e3).toISOString();
}
function verdict(count, limit, now) {
  return {
    ok: count <= limit,
    count,
    limit,
    remaining: Math.max(0, limit - count),
    resetAtUtc: getQuotaResetAtUtc(now)
  };
}
async function peekQuota(port, userId, now = /* @__PURE__ */ new Date()) {
  const day = getUtcDay(now);
  const [limit, count] = await Promise.all([
    port.getLimit(userId),
    port.getCount(userId, day)
  ]);
  return verdict(count, limit, now);
}
async function consumeQuota(port, userId, now = /* @__PURE__ */ new Date()) {
  const day = getUtcDay(now);
  const limit = await port.getLimit(userId);
  const count = await port.increment(userId, day);
  return verdict(count, limit, now);
}

exports.DEFAULT_GATEWAY_ENV_KEYS = DEFAULT_GATEWAY_ENV_KEYS;
exports.MODEL_CATALOG = MODEL_CATALOG;
exports.VERCEL_AI_GATEWAY_BASE = VERCEL_AI_GATEWAY_BASE;
exports.VERCEL_OIDC_REQUEST_HEADER = VERCEL_OIDC_REQUEST_HEADER;
exports.consumeQuota = consumeQuota;
exports.estimateTurnCostUsd = estimateTurnCostUsd;
exports.fetchGatewayChatCompletions = fetchGatewayChatCompletions;
exports.getModelOption = getModelOption;
exports.getQuotaResetAtUtc = getQuotaResetAtUtc;
exports.getUtcDay = getUtcDay;
exports.hasGatewayKeyInEnv = hasGatewayKeyInEnv;
exports.hasLlmConfigInEnv = hasLlmConfigInEnv;
exports.hashToBucket = hashToBucket;
exports.listModelsByProvider = listModelsByProvider;
exports.peekQuota = peekQuota;
exports.pickRolloutArm = pickRolloutArm;
exports.resolveGatewayApiKey = resolveGatewayApiKey;
exports.resolveGatewayApiKeySync = resolveGatewayApiKeySync;
exports.resolveLlmEndpoint = resolveLlmEndpoint;
exports.resolveLlmProvider = resolveLlmProvider;
exports.toGatewayModelId = toGatewayModelId;
exports.toProviderModelId = toProviderModelId;
//# sourceMappingURL=index.cjs.map
//# sourceMappingURL=index.cjs.map