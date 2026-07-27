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

export interface GatewayFetchOptions extends ResolveGatewayKeyOptions {
  /** Override the Gateway base URL (tests, self-hosted proxies). */
  baseUrl?: string;
  /** Injected for tests. Defaults to global `fetch`. */
  fetchImpl?: typeof fetch;
}

/**
 * POST to the Gateway's OpenAI-compatible `/chat/completions`. Returns the raw
 * `Response` so callers keep control of streaming; a missing credential
 * produces a 401 in the same JSON error shape the Gateway itself uses, so
 * callers need only one error path.
 */
export async function fetchGatewayChatCompletions(
  body: GatewayChatCompletionsBody,
  options: GatewayFetchOptions = {},
): Promise<Response> {
  const apiKey = await resolveGatewayApiKey(options);
  if (!apiKey) {
    return new Response(
      JSON.stringify({ error: { message: "AI Gateway not configured" } }),
      { status: 401, headers: { "Content-Type": "application/json" } },
    );
  }

  const doFetch = options.fetchImpl ?? fetch;
  const base = options.baseUrl ?? VERCEL_AI_GATEWAY_BASE;

  return doFetch(`${base}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({ ...body, model: toGatewayModelId(body.model) }),
  });
}
