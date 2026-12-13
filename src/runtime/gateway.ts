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

export const VERCEL_AI_GATEWAY_BASE = "https://ai-gateway.vercel.sh/v1";

/** Request header where Vercel injects a short-lived OIDC JWT for AI Gateway. */
export const VERCEL_OIDC_REQUEST_HEADER = "x-vercel-oidc-token";

/**
 * Env var names tried in order by every agent. Apps append their own legacy
 * names (Warren still honours `STOCKTRACKER_OPENAI_API_KEY`) rather than
 * redefining the whole chain.
 */
export const DEFAULT_GATEWAY_ENV_KEYS = [
  "AI_GATEWAY_API_KEY",
  "VERCEL_OIDC_TOKEN",
  "OPENAI_API_KEY",
] as const;

export interface ResolveGatewayKeyOptions {
  /** Env var names in priority order. Defaults to {@link DEFAULT_GATEWAY_ENV_KEYS}. */
  envKeys?: readonly string[];
  /** Env bag to read from. Defaults to `process.env`. */
  env?: Record<string, string | undefined>;
  /**
   * Request headers from a Vercel Function. Checked after an explicit
   * `AI_GATEWAY_API_KEY` but before the remaining env vars, matching how the
   * Functions runtime injects a per-request OIDC token.
   */
  headers?: { get(name: string): string | null };
  /**
   * Last-resort async lookup — Warren stores an admin-managed key in the
   * `platform_settings` table. Only called when nothing else matched.
   */
  fallback?: () => Promise<string | null>;
}

function firstNonEmpty(
  env: Record<string, string | undefined>,
  keys: readonly string[],
): string | null {
  for (const key of keys) {
    const value = env[key]?.trim();
    if (value) return value;
  }
  return null;
}

/**
 * Synchronous resolution across env vars and (optionally) request headers.
 * Returns `null` when the agent has no way to reach the Gateway.
 */
export function resolveGatewayApiKeySync(
  options: ResolveGatewayKeyOptions = {},
): string | null {
  const env = options.env ?? (process.env as Record<string, string | undefined>);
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

/** Async resolution: {@link resolveGatewayApiKeySync} plus the optional store-backed fallback. */
export async function resolveGatewayApiKey(
  options: ResolveGatewayKeyOptions = {},
): Promise<string | null> {
  const sync = resolveGatewayApiKeySync(options);
  if (sync) return sync;
  if (!options.fallback) return null;
  const value = (await options.fallback())?.trim();
  return value || null;
}

/** True when a key is reachable without touching the async fallback. */
export function hasGatewayKeyInEnv(options: ResolveGatewayKeyOptions = {}): boolean {
  return resolveGatewayApiKeySync(options) !== null;
}

/**
 * Normalise a bare model id (`gpt-4o-mini`) into the `provider/model` form the
 * Gateway expects. Ids that already carry a provider pass through untouched.
 */
export function toGatewayModelId(model: string, fallback = "openai/gpt-4o-mini"): string {
  const trimmed = model.trim();
  if (!trimmed) return fallback;
  if (trimmed.includes("/")) return trimmed;
  return `openai/${trimmed}`;
}

export type GatewayChatCompletionsBody = {
  model: string;
  stream?: boolean;
  stream_options?: { include_usage?: boolean };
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
export type LlmProvider = "gateway" | "openai-compatible";

export interface LlmEndpoint {
  provider: LlmProvider;
  /** Base URL without trailing slash, ending in the API version (`.../v1`). */
  baseUrl: string;
  /** Bearer credential; `null` for keyless local servers. */
  apiKey: string | null;
  /** When set, replaces every requested model id. */
  forcedModel: string | null;
}

export interface ResolveLlmEndpointOptions extends ResolveGatewayKeyOptions {
  /** Override the Gateway base URL (tests, self-hosted proxies). */
  baseUrl?: string;
}

function envValue(env: Record<string, string | undefined>, key: string): string | null {
  const v = env[key]?.trim();
  return v ? v : null;
}

/**
 * Reads `AI_PROVIDER`, `AI_BASE_URL`, `AI_API_KEY` and `AI_MODEL`.
 * `AI_BASE_URL` on its own selects `openai-compatible`; `AI_PROVIDER=gateway`
 * forces the Gateway even when a base URL is present.
 */
export function resolveLlmProvider(
  env: Record<string, string | undefined> = process.env as Record<string, string | undefined>,
): LlmProvider {
  const explicit = envValue(env, "AI_PROVIDER")?.toLowerCase();
  if (explicit === "gateway" || explicit === "vercel") return "gateway";
  if (explicit === "openai-compatible" || explicit === "openai" || explicit === "custom") {
    return "openai-compatible";
  }
  return envValue(env, "AI_BASE_URL") ? "openai-compatible" : "gateway";
}

/** Resolve where to send a chat completion and with which credential. */
export async function resolveLlmEndpoint(
  options: ResolveLlmEndpointOptions = {},
): Promise<LlmEndpoint> {
  const env = options.env ?? (process.env as Record<string, string | undefined>);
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
    forcedModel,
  };
}

/** True when LLM calls can be attempted without touching an async fallback. */
export function hasLlmConfigInEnv(options: ResolveGatewayKeyOptions = {}): boolean {
  const env = options.env ?? (process.env as Record<string, string | undefined>);
  if (resolveLlmProvider(env) === "openai-compatible") return true;
  return resolveGatewayApiKeySync(options) !== null;
}

/**
 * The model id to put on the wire. The Gateway wants `provider/model`; an
 * OpenAI-compatible server wants its own name, so a catalogue id such as
 * `openai/gpt-4o-mini` is reduced to `gpt-4o-mini` there unless the server is
 * a router that expects qualified ids (OpenRouter), which callers express by
 * setting `AI_MODEL` or passing an id with a non-openai prefix.
 */
export function toProviderModelId(model: string, endpoint: Pick<LlmEndpoint, "provider" | "forcedModel">): string {
  if (endpoint.forcedModel) return endpoint.forcedModel;
  if (endpoint.provider === "gateway") return toGatewayModelId(model);
  const trimmed = model.trim() || "gpt-4o-mini";
  return trimmed.startsWith("openai/") ? trimmed.slice("openai/".length) : trimmed;
}

export interface GatewayFetchOptions extends ResolveLlmEndpointOptions {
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
export async function fetchGatewayChatCompletions(
  body: GatewayChatCompletionsBody,
  options: GatewayFetchOptions = {},
): Promise<Response> {
  const endpoint = await resolveLlmEndpoint(options);
  if (endpoint.provider === "gateway" && !endpoint.apiKey) {
    return new Response(
      JSON.stringify({ error: { message: "AI Gateway not configured" } }),
      { status: 401, headers: { "Content-Type": "application/json" } },
    );
  }

  const doFetch = options.fetchImpl ?? fetch;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (endpoint.apiKey) headers.Authorization = `Bearer ${endpoint.apiKey}`;

  return doFetch(`${endpoint.baseUrl}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify({ ...body, model: toProviderModelId(body.model, endpoint) }),
  });
}
