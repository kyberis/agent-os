/**
 * Vercel AI Gateway credential + model-id resolution.
 *
 * Every Kyberis agent reached the Gateway through its own copy of this logic
 * with a slightly different env fallback chain, which meant a working key in
 * one app could be invisible to another. The chain is now data, not code: an
 * app declares the env var names it accepts and the order it accepts them in.
 *
 * @see https://vercel.com/docs/ai-gateway
 */
declare const VERCEL_AI_GATEWAY_BASE = "https://ai-gateway.vercel.sh/v1";
/** Request header where Vercel injects a short-lived OIDC JWT for AI Gateway. */
declare const VERCEL_OIDC_REQUEST_HEADER = "x-vercel-oidc-token";
/**
 * Env var names tried in order by every agent. Apps append their own legacy
 * names (Warren still honours `STOCKTRACKER_OPENAI_API_KEY`) rather than
 * redefining the whole chain.
 */
declare const DEFAULT_GATEWAY_ENV_KEYS: readonly ["AI_GATEWAY_API_KEY", "VERCEL_OIDC_TOKEN", "OPENAI_API_KEY"];
interface ResolveGatewayKeyOptions {
    /** Env var names in priority order. Defaults to {@link DEFAULT_GATEWAY_ENV_KEYS}. */
    envKeys?: readonly string[];
    /** Env bag to read from. Defaults to `process.env`. */
    env?: Record<string, string | undefined>;
    /**
     * Request headers from a Vercel Function. Checked after an explicit
     * `AI_GATEWAY_API_KEY` but before the remaining env vars, matching how the
     * Functions runtime injects a per-request OIDC token.
     */
    headers?: {
        get(name: string): string | null;
    };
    /**
     * Last-resort async lookup — Warren stores an admin-managed key in the
     * `platform_settings` table. Only called when nothing else matched.
     */
    fallback?: () => Promise<string | null>;
}
/**
 * Synchronous resolution across env vars and (optionally) request headers.
 * Returns `null` when the agent has no way to reach the Gateway.
 */
declare function resolveGatewayApiKeySync(options?: ResolveGatewayKeyOptions): string | null;
/** Async resolution: {@link resolveGatewayApiKeySync} plus the optional store-backed fallback. */
declare function resolveGatewayApiKey(options?: ResolveGatewayKeyOptions): Promise<string | null>;
/** True when a key is reachable without touching the async fallback. */
declare function hasGatewayKeyInEnv(options?: ResolveGatewayKeyOptions): boolean;
/**
 * Normalise a bare model id (`gpt-4o-mini`) into the `provider/model` form the
 * Gateway expects. Ids that already carry a provider pass through untouched.
 */
declare function toGatewayModelId(model: string, fallback?: string): string;
type GatewayChatCompletionsBody = {
    model: string;
    stream?: boolean;
    stream_options?: {
        include_usage?: boolean;
    };
    max_tokens?: number;
    temperature?: number;
    messages?: unknown[];
    response_format?: unknown;
    [key: string]: unknown;
};
/**
 * Which backend serves LLM calls.
 *
 * - `gateway` (default): Vercel AI Gateway, model ids in `provider/model` form.
 * - `openai-compatible`: any server that speaks the OpenAI REST API — OpenAI
 *   itself, OpenRouter, Ollama, LM Studio, vLLM, LiteLLM, Azure OpenAI proxies.
 *   Configure with `AI_BASE_URL` (e.g. `http://localhost:11434/v1`),
 *   optional `AI_API_KEY`, and optional `AI_MODEL` to force one model for
 *   every flow (local servers rarely host the catalogue's model names).
 */
type LlmProvider = "gateway" | "openai-compatible";
interface LlmEndpoint {
    provider: LlmProvider;
    /** Base URL without trailing slash, ending in the API version (`.../v1`). */
    baseUrl: string;
    /** Bearer credential; `null` for keyless local servers. */
    apiKey: string | null;
    /** When set, replaces every requested model id. */
    forcedModel: string | null;
}
interface ResolveLlmEndpointOptions extends ResolveGatewayKeyOptions {
    /** Override the Gateway base URL (tests, self-hosted proxies). */
    baseUrl?: string;
}
/**
 * Reads `AI_PROVIDER`, `AI_BASE_URL`, `AI_API_KEY` and `AI_MODEL`.
 * `AI_BASE_URL` on its own selects `openai-compatible`; `AI_PROVIDER=gateway`
 * forces the Gateway even when a base URL is present.
 */
declare function resolveLlmProvider(env?: Record<string, string | undefined>): LlmProvider;
/** Resolve where to send a chat completion and with which credential. */
declare function resolveLlmEndpoint(options?: ResolveLlmEndpointOptions): Promise<LlmEndpoint>;
/** True when LLM calls can be attempted without touching an async fallback. */
declare function hasLlmConfigInEnv(options?: ResolveGatewayKeyOptions): boolean;
/**
 * The model id to put on the wire. The Gateway wants `provider/model`; an
 * OpenAI-compatible server wants its own name, so a catalogue id such as
 * `openai/gpt-4o-mini` is reduced to `gpt-4o-mini` there unless the server is
 * a router that expects qualified ids (OpenRouter), which callers express by
 * setting `AI_MODEL` or passing an id with a non-openai prefix.
 */
declare function toProviderModelId(model: string, endpoint: Pick<LlmEndpoint, "provider" | "forcedModel">): string;
interface GatewayFetchOptions extends ResolveLlmEndpointOptions {
    /** Injected for tests. Defaults to global `fetch`. */
    fetchImpl?: typeof fetch;
}
/**
 * POST an OpenAI-shaped `/chat/completions` request to the configured
 * provider (Vercel AI Gateway by default, or any OpenAI-compatible server).
 * Returns the raw `Response` so callers keep control of streaming; a missing
 * Gateway credential produces a 401 in the same JSON error shape the Gateway
 * itself uses, so callers need only one error path.
 */
declare function fetchGatewayChatCompletions(body: GatewayChatCompletionsBody, options?: GatewayFetchOptions): Promise<Response>;

/**
 * Model catalogue shared by the admin surfaces of every agent: which models
 * may be selected, and what a token costs. Prices are USD per million tokens,
 * list price from the provider (AI Gateway applies no markup).
 *
 * @see https://vercel.com/ai-gateway/models
 */
type ModelProvider = "OpenAI" | "Anthropic" | "Google";
interface ModelOption {
    /** Gateway id, always `provider/model`. */
    id: string;
    provider: ModelProvider;
    /** Name without the provider prefix, for compact UI. */
    shortName: string;
    inputUsdPerMillion: number;
    outputUsdPerMillion: number;
}
declare const MODEL_CATALOG: readonly ModelOption[];
declare function getModelOption(modelId: string): ModelOption | undefined;
declare function listModelsByProvider(): Record<ModelProvider, string[]>;
/**
 * Cost of a completed turn in USD. Returns `null` for models outside the
 * catalogue so callers can show "unknown" rather than a misleading zero.
 */
declare function estimateTurnCostUsd(modelId: string, usage: {
    inputTokens?: number;
    outputTokens?: number;
}): number | null;

/**
 * Deterministic stable/candidate splitting for models and prompts.
 *
 * Lifted from Roxana, which is the only agent that ever shipped an A/B rollout.
 * The persistence half stayed behind (it is Drizzle-specific); what is shared
 * is the bucketing rule, so that a conversation lands in the same arm in every
 * agent and stays there across restarts without needing a stored assignment.
 */
/**
 * Stable, order-independent string hash (FNV-1a, 32-bit). The same input always
 * lands in the same bucket, which is what makes the split sticky before any pin
 * is persisted.
 */
declare function hashToBucket(value: string, buckets?: number): number;
interface RolloutConfig<T extends string = string> {
    stable: T;
    candidate?: T | null;
    /** 0-100. Values outside the range are clamped. */
    candidatePercent?: number;
}
/**
 * Pick the arm for a subject (conversation id, user id, chat id). Falls back to
 * `stable` whenever there is no candidate or the candidate share is zero.
 */
declare function pickRolloutArm<T extends string>(subjectId: string, config: RolloutConfig<T>): T;

/**
 * Daily per-user message quota, shared across every channel an agent exposes.
 *
 * Storage stays in the app (Turso for Warren, Prisma for Clara and Will), so
 * this is a port plus the day-boundary and verdict arithmetic that all three
 * had reimplemented — including the off-by-one that decides whether the
 * message that hits the limit is served or refused.
 */
interface QuotaUsage {
    /** Messages already counted for the current UTC day, after the increment. */
    count: number;
    limit: number;
}
interface QuotaVerdict extends QuotaUsage {
    /** False once the user has spent their allowance for the day. */
    ok: boolean;
    remaining: number;
    /** ISO-8601 instant when the counter resets (next UTC midnight). */
    resetAtUtc: string;
}
/**
 * The store an app plugs in. `increment` must be atomic and return the count
 * *after* the write, otherwise two concurrent Telegram updates can both slip
 * past the limit.
 */
interface QuotaPort {
    /** Per-user daily allowance. */
    getLimit(userId: string): Promise<number>;
    /** Current count for `day` without mutating it. */
    getCount(userId: string, day: Date): Promise<number>;
    /** Atomically add one to `day` and return the new count. */
    increment(userId: string, day: Date): Promise<number>;
}
/** Midnight UTC for the day containing `now` — the bucket key for all counters. */
declare function getUtcDay(now?: Date): Date;
/** Next UTC midnight, i.e. when the current bucket resets. */
declare function getQuotaResetAtUtc(now?: Date): string;
/** Read-only snapshot for usage badges and `/usage` endpoints. */
declare function peekQuota(port: QuotaPort, userId: string, now?: Date): Promise<QuotaVerdict>;
/**
 * Spend one message. `ok: false` means this call went over the line and the
 * caller must refuse the turn — the counter is still incremented so repeated
 * attempts do not reset the verdict.
 */
declare function consumeQuota(port: QuotaPort, userId: string, now?: Date): Promise<QuotaVerdict>;

export { DEFAULT_GATEWAY_ENV_KEYS, type GatewayChatCompletionsBody, type GatewayFetchOptions, type LlmEndpoint, type LlmProvider, MODEL_CATALOG, type ModelOption, type ModelProvider, type QuotaPort, type QuotaUsage, type QuotaVerdict, type ResolveGatewayKeyOptions, type ResolveLlmEndpointOptions, type RolloutConfig, VERCEL_AI_GATEWAY_BASE, VERCEL_OIDC_REQUEST_HEADER, consumeQuota, estimateTurnCostUsd, fetchGatewayChatCompletions, getModelOption, getQuotaResetAtUtc, getUtcDay, hasGatewayKeyInEnv, hasLlmConfigInEnv, hashToBucket, listModelsByProvider, peekQuota, pickRolloutArm, resolveGatewayApiKey, resolveGatewayApiKeySync, resolveLlmEndpoint, resolveLlmProvider, toGatewayModelId, toProviderModelId };
